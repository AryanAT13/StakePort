/**
 * Fill a StakePort deployment with demonstration listings and real testnet trades.
 *
 *   npm run seed -- --dry-run        read-only report
 *   npm run seed -- --live           do it, or resume after a stop
 *     --rounds N      at most N trades per asset this run, to spread activity over days
 *     --max-gwei X    stop if gas costs more than this (default 0.25)
 *
 * It uses the app the way a browser does: each wallet signs in, uploads through
 * /api/upload and reports trades by hash to /api/trades, where the server reads the
 * amounts from the chain. So it needs only an RPC URL and a funded key (from
 * contracts/.env), and cannot write anything the app would not accept from a user.
 *
 * Progress is saved after every step in .seed-state.<network>.json. That file also
 * holds the traders' seed phrase: git ignores it, and it must stay private.
 */
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  createPublicClient, encodeFunctionData, formatEther, formatGwei, http, keccak256, parseAbi, parseEventLogs, parseGwei,
  type Address, type Hash, type Hex, type TransactionReceipt,
} from 'viem';
import { english, generateMnemonic, mnemonicToAccount, privateKeyToAccount, type LocalAccount } from 'viem/accounts';
import { hardhat, sepolia } from 'viem/chains';
import { createSiweMessage } from 'viem/siwe';
import { ASSETS, SECOND_ISSUER, TRADERS, type SeedAsset } from './catalog.ts';
import { buyAmount, forecast, inspectImage, minOut, openingUsdc, POOL_SHARES, sellAmount, UNIT } from './plan.ts';

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean' },
    live: { type: 'boolean' },
    rounds: { type: 'string', default: '99' },
    'max-gwei': { type: 'string', default: '0.25' },
  },
});
if (!args['dry-run'] === !args.live) {
  console.error('Pass either --dry-run or --live.');
  process.exit(2);
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// Values already in the environment win, which is how the local rehearsal redirects everything.
if (existsSync(here('../../contracts/.env'))) process.loadEnvFile(here('../../contracts/.env'));
const need = (name: string) => process.env[name] || die(`${name} is not set (contracts/.env).`);

const abi = parseAbi([
  'function createAsset(string name, string symbol, string url, uint256 valuation)',
  'function getDeployedAssets() view returns (address[])',
  'function assetName() view returns (string)',
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function addLiquidity(uint256 tokenAmount)',
  'function quoteBuy(uint256 usdcInput) view returns (uint256)',
  'function quoteSell(uint256 tokenInput) view returns (uint256)',
  'function buyTokens(uint256 usdcInput, uint256 minSharesOut)',
  'function sellTokens(uint256 tokenInput, uint256 minUsdcOut)',
  'function minimumBuyoutOffer() view returns (uint256)',
  'function initiateBuyout(uint256 offerAmount)',
  'function cashOut()',
  'function getPrice() view returns (uint256)',
  'event AssetCreated(address indexed assetAddress, string name, address indexed owner)',
]);

/** Gas used per kind of transaction, measured on a local chain and rounded up. */
const GAS = {
  fund: 21_000, mint: 55_000, create: 2_050_000, approve: 47_000, liquidity: 185_000, trade: 95_000, buyout: 160_000, cashout: 75_000,
};

const NETWORKS = {
  [sepolia.id]: {
    chain: sepolia,
    label: 'sepolia',
    app: 'https://stake-port.vercel.app',
    factory: '0x7A5eA25a954124D74D802059EED74Aee4C3686ED',
    usdc: '0xBf7E239E1D61b8eEC2886192c4Fc91ED032B2de1',
  },
  [hardhat.id]: {
    chain: hardhat,
    label: 'local',
    app: 'http://localhost:3000',
    factory: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
    usdc: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  },
} as const;

type Done = { hash: Hash; value?: string };
type State = {
  chainId: number;
  mnemonic: string;
  /** Mined transactions, by step id. */
  done: Record<string, Done>;
  /** Signed but not yet seen mined. Sending the same signed bytes twice is harmless. */
  pending: Record<string, { hash: Hash; raw: Hex; from: Address; nonce: number }>;
  /** Finished calls to the app: IPFS hashes, or "ok". */
  calls: Record<string, string>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const usd = (n: number) => '$' + n.toLocaleString('en-US', { maximumFractionDigits: n < 1000 ? 2 : 0 });
const log = (text = '') => console.log(text);
/** Error text without the RPC URL, which contains an API key. */
const explain = (e: unknown) => {
  const { shortMessage, message } = e as { shortMessage?: string; message?: string };
  return (shortMessage ?? message ?? String(e)).split('\n')[0]!.replace(/https?:\/\/\S+/g, '<url>');
};
function die(message: string): never {
  throw new Error(message);
}

// --- setup -------------------------------------------------------------------

const rpc = http(need('SEPOLIA_RPC_URL'), { retryCount: 5, retryDelay: 500, timeout: 30_000 });
const chainId = await createPublicClient({ transport: rpc }).getChainId().catch((e) => fail(e));
const net = NETWORKS[chainId as keyof typeof NETWORKS] ?? fail(new Error(`Chain ${chainId} is not Sepolia or a local Hardhat node.`));
const client = createPublicClient({ chain: net.chain, transport: rpc, pollingInterval: chainId === hardhat.id ? 100 : 3000 });
const appUrl = chainId === hardhat.id ? (process.env.SEED_APP_URL ?? net.app) : net.app;
const statePath = here(`.seed-state.${net.label}.json`);
const maxGwei = Number(args['max-gwei']);
const rounds = Number(args.rounds);
if (!(maxGwei > 0) || !Number.isInteger(rounds) || rounds < 0) fail(new Error('--max-gwei and --rounds must be positive numbers.'));

const key = need('DEPLOYER_PRIVATE_KEY');
const deployer = privateKeyToAccount((key.startsWith('0x') ? key : `0x${key}`) as Hex);
const state: State = existsSync(statePath)
  ? (JSON.parse(readFileSync(statePath, 'utf8')) as State)
  : { chainId, mnemonic: generateMnemonic(english), done: {}, pending: {}, calls: {} };
if (state.chainId !== chainId) fail(new Error(`${statePath} belongs to chain ${state.chainId}.`));

function save() {
  // Written aside and renamed, so a crash can't leave half a file.
  writeFileSync(`${statePath}.tmp`, JSON.stringify(state, null, 1), { mode: 0o600 });
  renameSync(`${statePath}.tmp`, statePath);
}

const derived = (addressIndex: number) => mnemonicToAccount(state.mnemonic, { addressIndex });
const issuers: LocalAccount[] = [deployer, derived(0)];
const traders: LocalAccount[] = TRADERS.map((_, i) => derived(i + 1));
const nameOf = new Map<Address, string>([
  [deployer.address, 'deployer'], [issuers[1]!.address, 'issuer 2'],
  ...traders.map((t, i) => [t.address, TRADERS[i]!.displayName] as [Address, string]),
]);
const assetAddress = (a: SeedAsset) => state.done[`create:${a.key}`]?.value as Address | undefined;

/** Every transaction a complete run makes. Used for budgets and to fund wallets. */
function allSteps(): { id: string; from: LocalAccount; kind: keyof typeof GAS }[] {
  const steps: ReturnType<typeof allSteps> = [];
  const minted = new Set<Address>();
  for (const a of ASSETS) {
    const issuer = issuers[a.issuer]!;
    steps.push({ id: `create:${a.key}`, from: issuer, kind: 'create' });
    steps.push({ id: `approve:${a.key}:issuer`, from: issuer, kind: 'approve' });
    steps.push({ id: `liquidity:${a.key}`, from: issuer, kind: 'liquidity' });
    minted.add(issuer.address);
    const buyers = new Set(a.trades.filter(([, p]) => p > 0).map(([t]) => t));
    if (a.buyout) buyers.add(a.buyout.buyer);
    for (const t of buyers) {
      steps.push({ id: `approve:${a.key}:${t}`, from: traders[t]!, kind: 'approve' });
      minted.add(traders[t]!.address);
    }
    a.trades.forEach(([t], i) => steps.push({ id: `trade:${a.key}:${i}`, from: traders[t]!, kind: 'trade' }));
    if (a.buyout) {
      steps.push({ id: `buyout:${a.key}`, from: traders[a.buyout.buyer]!, kind: 'buyout' });
      for (const who of a.buyout.cashOut) {
        steps.push({ id: `cashout:${a.key}:${who}`, from: who === 'issuer' ? issuer : traders[who]!, kind: 'cashout' });
      }
    }
  }
  for (const address of minted) steps.push({ id: `mint:${address}`, from: deployer, kind: 'mint' });
  return steps;
}

const gasLeft = (from?: LocalAccount) =>
  allSteps().filter((s) => !state.done[s.id] && (!from || s.from.address === from.address)).reduce((sum, s) => sum + GAS[s.kind], 0);

async function fees() {
  const { maxFeePerGas, maxPriorityFeePerGas } = await client.estimateFeesPerGas();
  // Sepolia's fee jumps around and is nearly free, so leave generous room above it.
  const floor = parseGwei('0.01');
  const maxFee = maxFeePerGas * 2n > floor ? maxFeePerGas * 2n : floor;
  const cap = parseGwei(String(maxGwei));
  if (maxFeePerGas > cap) die(`Gas is at ${formatGwei(maxFeePerGas)} gwei, above --max-gwei ${maxGwei}. Run again later.`);
  const capped = maxFee > cap ? cap : maxFee;
  return { maxFeePerGas: capped, maxPriorityFeePerGas: maxPriorityFeePerGas > capped ? capped : maxPriorityFeePerGas };
}

// --- transactions ------------------------------------------------------------

type Job = { id: string; from: LocalAccount; to: Address; data?: Hex; value?: bigint; read?: (r: TransactionReceipt) => string };

/**
 * Send several transactions, then wait for all of them. Each is saved, already
 * signed, BEFORE it is sent. If the script dies at any point, the next run sends the
 * same bytes again: same nonce, same hash, so it can never happen twice.
 */
async function send(jobs: Job[]) {
  const todo = jobs.filter((j) => !state.done[j.id]);
  const fresh = todo.filter((j) => !state.pending[j.id]);
  // Left over from an earlier run. They go first, because their nonces are already taken.
  for (const j of todo) if (state.pending[j.id]) await settle(j.id, j.read);
  if (fresh.length) {
    const fee = await fees();
    const nonces = new Map<Address, number>();
    for (const j of fresh) {
      const from = j.from.address;
      const nonce = nonces.get(from) ?? (await client.getTransactionCount({ address: from, blockTag: 'pending' }));
      const gas = await client.estimateGas({ account: from, to: j.to, data: j.data, value: j.value });
      const raw = await j.from.signTransaction!({
        type: 'eip1559', chainId, nonce, to: j.to, data: j.data, value: j.value, gas: j.data ? (gas * 13n) / 10n : gas, ...fee,
      });
      nonces.set(from, nonce + 1);
      state.pending[j.id] = { hash: keccak256(raw), raw, from, nonce };
      save();
      await client.sendRawTransaction({ serializedTransaction: raw });
    }
  }
  for (const j of fresh) await settle(j.id, j.read);
}

async function settle(id: string, read?: Job['read']) {
  const { hash, raw, from, nonce } = state.pending[id]!;
  let receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
  if (!receipt) {
    // Already waiting in the node, or lost before it was sent. Resending covers both.
    await client.sendRawTransaction({ serializedTransaction: raw }).catch(() => {});
    receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 }).catch(() => null);
  }
  if (!receipt && (await client.getTransactionCount({ address: from })) > nonce) {
    // The nonce went to another transaction, so this one can never be mined.
    receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (!receipt) {
      delete state.pending[id];
      save();
      die(`${id} was replaced by another transaction from ${from}. Run the same command again to redo it.`);
    }
  }
  if (!receipt) die(`${id} is not mined yet (${hash}). Run the same command again to pick it up.`);
  delete state.pending[id];
  if (receipt.status !== 'success') {
    save();
    die(`${id} reverted (${hash}). Nothing was recorded for it; run again to retry.`);
  }
  state.done[id] = { hash, ...(read ? { value: read(receipt) } : {}) };
  save();
  log(`  ${id}  ${hash}`);
}

const call = (functionName: string, callArgs: readonly unknown[] = []) =>
  encodeFunctionData({ abi, functionName, args: callArgs } as Parameters<typeof encodeFunctionData>[0]);

// --- the app -----------------------------------------------------------------

/** One wallet signed in to the app, exactly as its owner's browser would be. */
class AppUser {
  private cookie = '';
  private account: LocalAccount;
  constructor(account: LocalAccount) {
    this.account = account;
  }

  private async signIn() {
    const nonceRes = await fetch(`${appUrl}/api/auth/nonce`, { signal: AbortSignal.timeout(30_000) });
    if (!nonceRes.ok) die(`Could not start sign-in: HTTP ${nonceRes.status}`);
    const { nonce } = (await nonceRes.json()) as { nonce: string };
    const message = createSiweMessage({
      domain: new URL(appUrl).host, address: this.account.address, uri: appUrl, version: '1', chainId, nonce,
      statement: 'Sign in to StakePort.',
    });
    const res = await fetch(`${appUrl}/api/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature: await this.account.signMessage!({ message }) }),
      signal: AbortSignal.timeout(30_000),
    });
    this.cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    if (!res.ok || !this.cookie) die(`Sign-in failed for ${nameOf.get(this.account.address)}: HTTP ${res.status}`);
  }

  /** Retries what a wait can fix (busy, rate-limited, starting up), and nothing else. */
  async request<T>(method: string, path: string, body: object): Promise<T> {
    let last = '';
    for (const wait of [5, 15, 30, 60, 0]) {
      if (!this.cookie) await this.signIn();
      const isForm = body instanceof FormData;
      let status = 0;
      try {
        const res = await fetch(appUrl + path, {
          method,
          headers: { cookie: this.cookie, 'x-wallet-address': this.account.address, ...(isForm ? {} : { 'content-type': 'application/json' }) },
          body: isForm ? body : JSON.stringify(body),
          signal: AbortSignal.timeout(120_000),
        });
        status = res.status;
        const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
        if (res.ok && status !== 202) return data;
        last = `HTTP ${status} ${data.error ?? ''}`;
        // Our own hourly or daily limit: no short wait helps.
        if (data.code === 'rate_limited') break;
      } catch (e) {
        last = explain(e);
      }
      if (status === 401) this.cookie = '';
      else if (status >= 400 && status < 500 && status !== 429) break;
      if (wait) await sleep(wait * (chainId === hardhat.id ? 20 : 1000));
    }
    throw new Error(`${path}: ${last}`);
  }

  post = <T = unknown>(path: string, body: object) => this.request<T>('POST', path, body);

  async upload(file: File): Promise<string> {
    const form = new FormData();
    form.append('file', file);
    return (await this.post<{ ipfsHash: string }>('/api/upload', form)).ipfsHash;
  }
}

/** Do an app call once, remembering its result across runs. */
async function once(id: string, run: () => Promise<string | void>): Promise<string> {
  if (!state.calls[id]) {
    state.calls[id] = (await run()) || 'ok';
    save();
    log(`  ${id}`);
  }
  return state.calls[id]!;
}

const gatewayUrl = (hash: string) => `https://gateway.pinata.cloud/ipfs/${hash}`;

function readImage(a: SeedAsset) {
  const path = here(`seed-images/${a.image.file}`);
  if (!existsSync(path)) return { error: 'file missing' };
  const bytes = readFileSync(path);
  const info = inspectImage(bytes);
  if (!info) return { error: 'not a JPEG or PNG' };
  // 4 MB is the app's upload limit. The AI engine allows 10 MB.
  if (info.bytes > 4 * 1024 * 1024) return { error: 'over 4 MB' };
  if (Math.min(info.width, info.height) < 700) return { error: `only ${info.width}x${info.height}` };
  if (!a.image.source || !a.image.credit) return { error: 'no source or credit recorded' };
  return { bytes, info };
}

/** Listings on this factory that carry our titles but are not in the state file. */
async function strays(): Promise<string[]> {
  const deployed = await client.readContract({ address: net.factory, abi, functionName: 'getDeployedAssets' });
  const names = await Promise.all(deployed.map((address) => client.readContract({ address, abi, functionName: 'assetName' })));
  const ours = new Set(ASSETS.map((a) => assetAddress(a)?.toLowerCase()));
  const unfinished = new Set(ASSETS.filter((a) => state.pending[`create:${a.key}`]).map((a) => a.name));
  const titles = new Set(ASSETS.map((a) => a.name));
  log(`Listings already on the factory: ${deployed.length}`);
  return names.filter((name, i) => titles.has(name) && !ours.has(deployed[i]!.toLowerCase()) && !unfinished.has(name));
}

// --- dry run -----------------------------------------------------------------

async function dryRun() {
  log(`StakePort seed: DRY RUN on ${net.label} (chain ${chainId}). Nothing is sent or saved.\n`);
  log(`App: ${appUrl}   Factory: ${net.factory}`);
  const duplicates = await strays();
  const problems = duplicates.map((name) => `Already listed, but not in the state file: ${name}`);
  const site = await fetch(`${appUrl}/api/markets`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
  log(`App API: ${site ? `HTTP ${site.status}` : 'unreachable'}`);
  if (!site?.ok) problems.push('The app API did not answer.');

  log(`\nLISTINGS (${ASSETS.length})`);
  for (const [i, a] of ASSETS.entries()) {
    const image = readImage(a);
    const { prices } = forecast(a);
    const [open, last, high, low] = [prices[0]!, prices.at(-1)!, Math.max(...prices), Math.min(...prices)];
    const pct = (to: number, from: number) => `${to >= from ? '+' : ''}${((to / from - 1) * 100).toFixed(1)}%`;
    log(`\n${String(i + 1).padStart(2)}. ${a.name}`);
    log(`    ${a.category} · ${usd(a.valuation)} · ${a.symbol} · issuer ${a.issuer + 1} · 500 shares + ${usd(a.valuation / 2)} test USDC`);
    log(`    ${a.trades.length} trades: opens ${usd(open)}, high ${usd(high)}, low ${usd(low)}, ends ${usd(last)} (${pct(last, open)} on listing, ${pct(last, high)} from high)${a.buyout ? ', then buyout and cash-outs' : ''}`);
    if ('error' in image) {
      log(`    IMAGE PROBLEM: ${image.error}`);
      problems.push(`${a.key}: image ${image.error}`);
    } else {
      log(`    image OK: ${image.info.type} ${image.info.width}x${image.info.height}, ${Math.round(image.info.bytes / 1024)} KB · ${a.image.credit}`);
      log(`    ${a.image.source}`);
    }
  }

  const steps = allSteps().filter((s) => !state.done[s.id]);
  const gas = gasLeft() + GAS.fund * 5;
  const balance = await client.getBalance({ address: deployer.address });
  const { maxFeePerGas } = await client.estimateFeesPerGas();
  const cost = (gwei: bigint) => formatEther(BigInt(gas) * gwei);
  const worst = BigInt(gas) * parseGwei(String(maxGwei));
  log(`\nGAS\n  ${steps.length + 5} transactions, about ${(gas / 1e6).toFixed(1)}M gas`);
  log(`  at today's ${formatGwei(maxFeePerGas)} gwei: ${cost(maxFeePerGas)} ETH`);
  log(`  at the --max-gwei limit of ${maxGwei}: ${formatEther(worst)} ETH`);
  log(`  deployer ${deployer.address} holds ${formatEther(balance)} ETH: ${balance < BigInt(gas) * maxFeePerGas ? 'NOT ENOUGH' : balance < worst ? 'enough today, not at the limit' : 'enough even at the limit'}`);
  if (balance < BigInt(gas) * maxFeePerGas) problems.push('The deployer needs more ETH.');

  const left = (kind: string) => ASSETS.filter((a) => !state.calls[`${kind}:${a.key}`]);
  const fair = left('fair-value');
  const searched = fair.filter((a) => !['EQUITY', 'REVENUE_CONTRACT', 'INTELLECTUAL_PROPERTY', 'CARBON_ENERGY'].includes(a.category));
  const gemini = 1 + fair.length + searched.length + left('prospectus').length + left('risk').length;
  log(`\nAPI CALLS\n  Pinata pins: ${left('image').length + left('metadata').length}`);
  log(`  SerpAPI searches: ${searched.length}`);
  log(`  Gemini calls: about ${gemini} (1 check, ${fair.length} categorise, ${searched.length} judge listings, ${left('prospectus').length} prospectus, ${left('risk').length} risk)`);

  log(problems.length ? `\nPROBLEMS\n${problems.map((p) => `  - ${p}`).join('\n')}` : '\nNo problems found.');
  if (problems.length) process.exitCode = 1;
}

// --- live run ----------------------------------------------------------------

async function live() {
  for (const a of ASSETS) {
    const image = readImage(a);
    if ('error' in image) die(`${a.key}: image ${image.error}`);
  }
  const duplicates = await strays();
  if (duplicates.length) die(`These titles are already listed but are not in ${statePath}: ${duplicates.join('; ')}. Restore that file, or remove them from catalog.ts.`);
  save();
  const user = new Map([...issuers, ...traders].map((a) => [a.address, new AppUser(a)]));
  const issuerOf = (a: SeedAsset) => user.get(issuers[a.issuer]!.address)!;

  log('\nChecking that the deployed AI engine knows the new categories');
  await once('canary', async () => {
    const { category } = await user.get(deployer.address)!.post<{ category: string }>('/api/ai/preview-fair-value', { name: 'US Utility Patent Portfolio' });
    if (category !== 'INTELLECTUAL_PROPERTY') die(`The live AI engine filed a patent portfolio under ${category}. Deploy the new version first.`);
  });

  log('\nPinning images and metadata');
  for (const a of ASSETS) {
    const image = readImage(a);
    if ('error' in image) continue;
    const cid = await once(`image:${a.key}`, () => issuerOf(a).upload(new File([new Uint8Array(image.bytes)], a.image.file)));
    await once(`metadata:${a.key}`, () =>
      issuerOf(a).upload(new File([JSON.stringify({
        name: a.name, description: a.description, images: [gatewayUrl(cid)], imageCredit: `${a.image.credit}, ${a.image.source}`,
      })], 'metadata.json')));
  }

  log('\nFunding wallets');
  const { maxFeePerGas } = await fees();
  const budget = BigInt(gasLeft()) * maxFeePerGas;
  if ((await client.getBalance({ address: deployer.address })) < budget) die(`The deployer needs about ${formatEther(budget)} ETH to finish.`);
  const topUps: Job[] = [];
  for (const wallet of [issuers[1]!, ...traders]) {
    // Nodes require the full gas limit up front, so leave half again as much.
    const required = (BigInt(gasLeft(wallet)) * maxFeePerGas * 15n) / 10n;
    const has = await client.getBalance({ address: wallet.address });
    const earlier = Object.keys(state.done).filter((id) => id.startsWith(`fund:${wallet.address}:`)).length;
    const id = `fund:${wallet.address}:${earlier}`;
    if (has < required || state.pending[id]) topUps.push({ id, from: deployer, to: wallet.address, value: required - has > 0n ? required - has : 0n });
  }
  await send(topUps);

  const wanted = new Map<Address, bigint>();
  const want = (address: Address, amount: bigint) => wanted.set(address, (wanted.get(address) ?? 0n) + amount);
  for (const a of ASSETS) {
    want(issuers[a.issuer]!.address, openingUsdc(a));
    const { spend, buyoutCost } = forecast(a);
    for (const [t, amount] of spend) want(traders[t]!.address, amount);
    // A little extra, in case someone else's trade moves the price first.
    if (a.buyout) want(traders[a.buyout.buyer]!.address, buyoutCost * 2n);
  }
  await send([...wanted].map(([to, amount]) => ({ id: `mint:${to}`, from: deployer, to: net.usdc, data: call('mint', [to, amount]) })));

  log('\nCreating trader profiles');
  for (const [wallet, profile] of [[issuers[1]!, SECOND_ISSUER], ...traders.map((t, i) => [t, TRADERS[i]!] as const)] as const) {
    await once(`profile:${wallet.address}`, async () => {
      await user.get(wallet.address)!.request('PATCH', '/api/auth/profile', { ...profile, ageConfirmed: true });
    });
  }

  log('\nCreating listings');
  await send(ASSETS.map((a) => ({
    id: `create:${a.key}`,
    from: issuers[a.issuer]!,
    to: net.factory,
    data: call('createAsset', [a.name, a.symbol, gatewayUrl(state.calls[`metadata:${a.key}`]!), BigInt(a.valuation) * UNIT]),
    read: (r) => parseEventLogs({ abi, eventName: 'AssetCreated', logs: r.logs })[0]!.args.assetAddress,
  })));

  log('\nApproving test USDC');
  await send(allSteps().filter((s) => s.kind === 'approve').map((s) => {
    const a = ASSETS.find((x) => x.key === s.id.split(':')[1])!;
    // Only what this asset's plan can use, not an unlimited approval.
    const { spend, buyoutCost } = forecast(a);
    const who = s.id.split(':')[2]!;
    const amount = who === 'issuer' ? openingUsdc(a) : (spend.get(Number(who)) ?? 0n) + (a.buyout?.buyer === Number(who) ? buyoutCost * 2n : 0n);
    return { id: s.id, from: s.from, to: net.usdc, data: call('approve', [assetAddress(a)!, amount]) };
  }));

  log('\nOpening markets');
  await send(ASSETS.map((a) => ({
    id: `liquidity:${a.key}`, from: issuers[a.issuer]!, to: assetAddress(a)!, data: call('addLiquidity', [POOL_SHARES]),
  })));

  // One trade per asset at a time, so each quote is still exact when its trade lands.
  const most = Math.max(...ASSETS.map((a) => a.trades.length));
  let played = 0;
  for (let i = 0; i < most && played < rounds; i++) {
    const open = ASSETS.filter((a) => a.trades[i] && !state.done[`trade:${a.key}:${i}`]);
    if (open.length) {
      log(`\nTrades, round ${i + 1}`);
      played++;
      const jobs = await Promise.all(open.map(async (a): Promise<Job> => {
        const [t, percent] = a.trades[i]!;
        const id = `trade:${a.key}:${i}`;
        const from = traders[t]!;
        const to = assetAddress(a)!;
        const read = <N extends 'quoteBuy' | 'quoteSell' | 'balanceOf'>(functionName: N, arg: bigint | Address) =>
          client.readContract({ address: to, abi, functionName, args: [arg] } as never) as Promise<bigint>;
        if (percent > 0) {
          const amount = buyAmount(a, percent);
          return { id, from, to, data: call('buyTokens', [amount, minOut(await read('quoteBuy', amount))]) };
        }
        const amount = sellAmount(await read('balanceOf', from.address), percent);
        return { id, from, to, data: call('sellTokens', [amount, minOut(await read('quoteSell', amount))]) };
      }));
      await send(jobs);
    }
    // Also catches trades that were mined just before an earlier run stopped.
    await report(ASSETS.filter((a) => a.trades[i]).map((a) => ({ id: `trade:${a.key}:${i}`, from: traders[a.trades[i]![0]]! })));
  }

  const allTraded = ASSETS.every((a) => a.trades.every((_, i) => state.done[`trade:${a.key}:${i}`]));
  for (const a of allTraded ? ASSETS : []) {
    if (!a.buyout) continue;
    log('\nBuyout');
    const to = assetAddress(a)!;
    const offer = state.done[`buyout:${a.key}`] || state.pending[`buyout:${a.key}`]
      ? 0n : await client.readContract({ address: to, abi, functionName: 'minimumBuyoutOffer' });
    await send([{ id: `buyout:${a.key}`, from: traders[a.buyout.buyer]!, to, data: call('initiateBuyout', [offer]) }]);
    const claims = a.buyout.cashOut.map((who) => ({
      id: `cashout:${a.key}:${who}`, from: who === 'issuer' ? issuers[a.issuer]! : traders[who]!, to, data: call('cashOut'),
    }));
    await send(claims);
    await report(claims);
  }

  /** Hand mined hashes to the app, which reads the amounts from the chain itself. */
  async function report(trades: { id: string; from: LocalAccount }[]) {
    for (const { id, from } of trades) {
      const mined = state.done[id];
      if (mined) await once(`record:${id}`, async () => void (await user.get(from.address)!.post('/api/trades', { txHash: mined.hash })));
    }
  }

  log('\nGenerating fair values, prospectuses and risk scores');
  let paused = '';
  for (const a of ASSETS) {
    if (paused) break;
    const address = assetAddress(a)!;
    const before = Object.keys(state.calls).length;
    const attempt = async (kind: string, run: () => Promise<void>) => {
      if (paused) return;
      try {
        await once(`${kind}:${a.key}`, run);
      } catch (e) {
        // Still failing after every retry, most likely a spent daily quota. Trying the
        // other assets would only fail the same way.
        paused = `${kind}:${a.key}: ${explain(e)}`;
      }
    };
    await attempt('fair-value', async () => {
      const e = await issuerOf(a).post<{ fairValue: number; status: string; comparableCount: number | null }>('/api/ai/fair-value', { address });
      log(`    fair value ${e.fairValue ? usd(e.fairValue) : 'none'}, ${e.status}, ${e.comparableCount ?? 0} comparables`);
    });
    await attempt('prospectus', async () => void (await issuerOf(a).post('/api/ai/prospectus', { address })));
    await attempt('risk', async () => {
      const r = await issuerOf(a).post<{ riskScore: number; riskTier: string }>('/api/ai/risk-alignment', { address, profile: 'moderate' });
      log(`    risk ${r.riskScore}/100 ${r.riskTier}`);
    });
    if (Object.keys(state.calls).length > before) await sleep(chainId === hardhat.id ? 50 : 7000);
  }

  await summary();
  if (!allTraded) log('\nMore trade rounds are left. Run the same command again to continue.');
  if (paused) {
    log(`\nPAUSED: the AI step stopped at ${paused}\nStill to do:`);
    for (const a of ASSETS) {
      const left = ['fair-value', 'prospectus', 'risk'].filter((kind) => !state.calls[`${kind}:${a.key}`]);
      if (left.length) log(`  ${a.name}: ${left.join(', ')}`);
    }
    die('All transactions so far are saved. Run the same command again later to finish the AI calls above.');
  }
}

async function summary() {
  const res = await fetch(`${appUrl}/api/markets`, { signal: AbortSignal.timeout(30_000) });
  const { items } = (await res.json()) as { items: { contractAddress: string; fairValue: number | null; fairValueCategory: string | null }[] };
  const meta = new Map(items.map((m) => [m.contractAddress, m]));
  log('\nRESULT');
  for (const a of ASSETS) {
    const address = assetAddress(a)!;
    const price = Number(formatEther(await client.readContract({ address, abi, functionName: 'getPrice' })));
    const m = meta.get(address.toLowerCase());
    const filed = m?.fairValueCategory ?? 'not categorised';
    log(`  ${address}  ${usd(price).padStart(10)}  ${filed}${filed === a.category ? '' : ` (expected ${a.category})`}  fair value ${m?.fairValue ? usd(m.fairValue) : 'none'}  ${a.name}`);
  }
  const balances = await Promise.all([...nameOf].map(async ([address, name]) => `${name} ${Number(formatEther(await client.getBalance({ address }))).toFixed(5)}`));
  log(`  ETH left: ${balances.join(', ')}`);
}

// --- run ---------------------------------------------------------------------

function fail(e: unknown): never {
  console.error(`\nStopped: ${explain(e)}`);
  process.exit(1);
}

if (args['dry-run']) {
  await dryRun().catch(fail);
} else {
  // Two runs at once would both send the same steps.
  const lock = `${statePath}.lock`;
  try {
    closeSync(openSync(lock, 'wx'));
  } catch {
    fail(new Error(`Another run seems to be active. If not, delete ${lock}.`));
  }
  const unlock = () => existsSync(lock) && unlinkSync(lock);
  process.on('exit', unlock);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(130));
  await live().catch(fail);
}
