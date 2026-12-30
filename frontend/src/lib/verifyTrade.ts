import "server-only";
import { decodeEventLog, formatEther, isAddressEqual, zeroAddress, type Hash } from "viem";
import { ASSET_FACTORY_ABI, ASSET_FACTORY_ADDRESS, REAL_WORLD_ASSET_ABI } from "@/constants/contracts";
import { getPublicClient } from "./viemClient";

/**
 * Turns a transaction hash into trades, using nothing but the chain.
 *
 * The browser only tells us WHICH transaction to look at. Trader, side, amounts,
 * price and time all come from the receipt our own RPC client reads.
 */

export type TradeRow = {
  txHash: string;
  logIndex: number;
  walletAddress: string;
  contractAddress: string;
  action: "BUY" | "SELL" | "CASHOUT";
  tokenAmount: string;
  usdcAmount: string;
  priceAfter: string;
  blockNumber: number;
  timestamp: Date;
};

export type VerifyResult =
  | { ok: true; trades: TradeRow[] }
  // pending: our RPC node hasn't seen it yet, so asking again later may work.
  | { ok: false; reason: "pending" | "reverted" | "no_trade" | "wrong_wallet" };

export function parseTxHash(raw: unknown): Hash | null {
  return typeof raw === "string" && /^0x[0-9a-fA-F]{64}$/.test(raw) ? (raw.toLowerCase() as Hash) : null;
}

let knownAssets = new Set<string>();

/**
 * Did our factory deploy this contract? Anyone can deploy a contract that emits
 * an identical `Traded` event with invented numbers, so this check is what makes
 * the event trustworthy. Assets are never removed, so a hit can be cached.
 */
async function isOurAsset(address: string): Promise<boolean> {
  if (!knownAssets.has(address)) {
    const assets = await getPublicClient().readContract({
      address: ASSET_FACTORY_ADDRESS,
      abi: ASSET_FACTORY_ABI,
      functionName: "getDeployedAssets",
    });
    knownAssets = new Set(assets.map((a) => a.toLowerCase()));
  }
  return knownAssets.has(address);
}

/** Throws only when the RPC itself fails. */
export async function verifyTrade(txHash: Hash, wallet: string): Promise<VerifyResult> {
  const client = getPublicClient();

  const receipt = await client.getTransactionReceipt({ hash: txHash }).catch((e) => {
    if (e?.name === "TransactionReceiptNotFoundError") return null;
    throw e;
  });
  if (!receipt) return { ok: false, reason: "pending" };
  if (receipt.status !== "success") return { ok: false, reason: "reverted" };

  const found: Omit<TradeRow, "timestamp">[] = [];
  // cashOut() burns the holder's shares just before it emits CashedOut, which
  // itself doesn't say how many there were.
  const burned = new Map<string, bigint>();
  let othersTrade = false;

  for (const log of receipt.logs) {
    let event;
    try {
      event = decodeEventLog({ abi: REAL_WORLD_ASSET_ABI, data: log.data, topics: log.topics });
    } catch {
      continue; // some other contract's event
    }
    const contractAddress = log.address.toLowerCase();
    if (event.eventName === "Transfer" && isAddressEqual(event.args.to, zeroAddress)) {
      burned.set(`${contractAddress}:${event.args.from.toLowerCase()}`, event.args.value);
    }
    if (event.eventName !== "Traded" && event.eventName !== "CashedOut") continue;
    if (!(await isOurAsset(contractAddress))) continue;

    const trader = event.eventName === "Traded" ? event.args.user : event.args.tokenHolder;
    if (!isAddressEqual(trader, wallet as `0x${string}`)) {
      othersTrade = true;
      continue;
    }

    const base = {
      txHash,
      logIndex: log.logIndex,
      walletAddress: trader.toLowerCase(),
      contractAddress,
      blockNumber: Number(receipt.blockNumber),
    };
    if (event.eventName === "CashedOut") {
      const payoutPerShare = await client.readContract({
        address: log.address,
        abi: REAL_WORLD_ASSET_ABI,
        functionName: "finalCashPerToken",
      });
      found.push({
        ...base,
        action: "CASHOUT",
        tokenAmount: formatEther(burned.get(`${contractAddress}:${base.walletAddress}`) ?? 0n),
        usdcAmount: formatEther(event.args.amount),
        priceAfter: formatEther(payoutPerShare),
      });
    } else {
      const { action, amountIn, amountOut, newPrice } = event.args;
      if (action !== "BUY" && action !== "SELL") continue;
      const [tokens, usdc] = action === "BUY" ? [amountOut, amountIn] : [amountIn, amountOut];
      found.push({
        ...base,
        action,
        tokenAmount: formatEther(tokens),
        usdcAmount: formatEther(usdc),
        priceAfter: formatEther(newPrice),
      });
    }
  }

  if (found.length === 0) return { ok: false, reason: othersTrade ? "wrong_wallet" : "no_trade" };

  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  const timestamp = new Date(Number(block.timestamp) * 1000);
  return { ok: true, trades: found.map((t) => ({ ...t, timestamp })) };
}
