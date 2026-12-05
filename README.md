<div align="center">

![StakePort](assets/logo.png)

### StakePort is the decentralized liquidity layer for trading real world physical scarcity.

Fractionalize, trade, and acquire highvalue physical assets: Art, Real Estate, Commodities, Equity, Deeds & much more.<br>
Turning illiquid Real World Assets into continuously tradeable markets.
</div>

---

## The Problem

Wealth has always traded on a different clock. A Patek Philippe that doubles in three years sits in a safe for a decade. A Manhattan penthouse takes eighteen months to clear escrow. The world's most valuable physical things **appreciate quietly and change hands rarely** priced by closed circles of auction houses and private brokers, with thin buyer pools, opaque discovery, and theatrical liquidity.

At the same time, tokenizing these assets on-chain hits a fundamental wall: **the blockchain is blind to the real world.** An Automated Market Maker only knows the ratio of tokens in its pool: it has no idea what a Rolex or a plot of land is actually worth. Without a reliable anchor, a tokenized asset is wide open to manipulation, and buyers have no baseline to judge fair value.

**Scarcity was the moat. StakePort is filling it in.**

---

## RWAs on Blockchain

Tokenized real world assets (RWAs) are blockchainbased digital tokens that represent physical and traditional financial assets, such as cash, commodities, equities, bonds, credit, artwork, and intellectual property. The tokenization of RWAs marks a significant shift in how these assets can be accessed, exchanged, and managed, unlocking an era of new opportunities for both blockchain powered financial services and a wide variety of nonfinancial use cases underpinned by cryptography and decentralized consensus. RWAs can be tokenized on blockchain networks, allowing for fractional ownership, increased liquidity, and enhanced accessibility to traditionally illiquid assets.



![StakePort](assets/rwa.png)

Real World Assets (RWAs) encompass a wide range of tangible and intangible assets with intrinsic value. These are just a few examples of the diverse range of assets that can be tokenized on the blockchain.

1. **Real Estate**: Residential, commercial, and industrial properties. Real estate tokenization allows investors to own fractional shares of properties, providing liquidity and diversification. 

2. **Commodities**: Physical commodities such as precious metals (gold, silver), agricultural products (grains, coffee), energy resources (oil, natural gas), and others can be tokenized to facilitate trading and investment.

3. **Art and Collectibles**: Tokenization of art, rare collectibles, and memorabilia enables fractional ownership and investment opportunities in traditionally illiquid markets.

4. **Intellectual Property (IP)**: Patents, copyrights, trademarks, and other IP rights. Tokenization allows creators to monetize their IP assets and investors to participate in revenue-sharing agreements.

5. **Equity and Securities**: Shares of private companies, stocks, bonds, and other financial instruments can be tokenized to increase liquidity, streamline transactions, and enable global access to capital markets.

6. **Revenue-Generating Contracts**: Contracts with predictable revenue streams, such as leases, royalties, and licensing agreements.

7. **Deeds and Titles**: Tokenization of deeds, titles, and ownership certificates for real estate, vehicles, and other assets can streamline transfer processes and enhance transparency in ownership records.

8. **Carbon Credits and Renewable Energy Assets**: Environmental assets such as carbon credits, renewable energy certificates (RECs), and carbon offsets.

9. **Luxury Assets**: High-value items such as yachts, private jets, luxury watches and much more.


---

## The Mechanism: Three Rails

![Mechanism](assets/mechanism.svg)

We don't bolt AI onto a DEX. The smart contract, the language model, and the statistical oracle each solve a problem the other two can't — and together they make a market that is **open, transparent, and anchored to reality.**

---

## Arbitrage-Enforced Valuation (The Hostile Buyout)

The headline economic primitive. Because the chain can't know an asset's real value, StakePort relies on **trader greed** to peg it.

![Buyout economics](assets/buyout-economics.svg)

Any whale (not the creator) can acquire **100% of an asset** by paying a **25% premium over the higher of the initial valuation or the current market cap.** Trading halts permanently, the asset is flagged sold, and the entire pot — the buyout money *plus* the AMM's pooled cash — is distributed pro-rata to every token holder. If the token is trading below the asset's real-world worth, this is a profitable arbitrage: buy it all, take the physical object, flip it. That looming threat is what forces the token to trade at fair value.

> The buyout math (`initiateBuyout`) was meticulously balanced to fix a critical economic exploit (the "Robin Hood Bug," where the creator's own liquidity was accidentally paid out to retail as a free dividend).

---

## The Asset Lifecycle

![Lifecycle](assets/lifecycle.svg)

Every asset travels the same path — predictable for sellers, transparent for traders, mathematically fair for everyone holding at exit.

**Testnet:**
* [Sepolia ETH Faucet (Alchemy)](https://www.alchemy.com/faucets/ethereum-sepolia)
* [Asset Factory](https://sepolia.etherscan.io/address/0xf4076D326B4dc2D20e325fCc7cB77814e8790CA4)
* [Mock USDC](https://sepolia.etherscan.io/address/0xaa6146F54562D9B27b2aFbEB1A23CaEBeaEa2DCE)

---

## Feature Highlights

| | Feature | What it does |
|:---:|---|---|
| 1 | **AMM Trading** | Constant-product (`x·y=k`) pool prices every fraction continuously. A **2% swap fee stays in the pool**, deepening liquidity and taxing arbitrage bots. |
| 2 | **AI Appraiser** | Multimodal LLM reads imagery + notes → a standardized Christie's-grade prospectus, cached per asset. |
| 3 | **ML Quant Oracle** | Isolation Forest over live SerpAPI retail comps → a denoised fair-value floor. |
| 4 | **Risk Alignment** | A gradient-boosted classifier scores each asset's risk tier and matches it to *your* onboarding-declared appetite, in plain language. |
| 5 | **Creator Vesting** | Founder shares are locked from selling for 60 days (anti-rug) — but a hostile buyout still liquidates them in full. |
| 6 | **The Vault** | Post-buyout, settled assets get a home: "100% Acquired · Physical Ownership" for buyers, "Sold / Liquidated" + realized profit for creators. |
| 7 | **Portfolio P&L** | Real cost-basis tracking (incl. founder baseline), an unrealized-P&L sparkline, top/bottom movers, and an allocation breakdown. |
| 8 | **SIWE Auth** | Sign-In With Ethereum + JWT session — gasless signature, no passwords. |

---

## The AI / ML Stack

Three distinct models, each the right tool for its job.

![Risk pipeline](assets/risk-pipeline.svg)

### 1 · The Appraiser — Multimodal LLM

On listing, LLM scans the raw imagery and the seller's notes and produces a professional 2-paragraph investment prospectus. This removes the copywriting burden from sellers and standardizes listing quality across the platform.

### 2 · The Oracle — Isolation Forest

Raw web data is noisy — counterfeits, spare parts, spam. We route scraped retail prices through an **Isolation Forest** anomaly detector that mathematically isolates the legitimate price cluster, drops the outliers, and outputs the **median as the fair-value floor.**

```python
# ai-engine/main.py  —  the ML oracle in a nutshell
clf = IsolationForest(contamination=0.2, random_state=42)
predictions = clf.fit_predict(np.array(raw_prices).reshape(-1, 1))
valid_prices = [p for p, keep in zip(raw_prices, predictions) if keep == 1]
predicted_fair_value = float(np.median(valid_prices))
```

### 3 · The Risk Classifier — Gradient-Boosted Trees

Risk classification is a *tabular* problem (volatility, drawdown, liquidity…), so we use scikit-learn's `GradientBoostingClassifier` — the XGBoost/LightGBM family. Because a fresh exchange has no labelled history, we **cold-start** it on synthetically-generated, domain-labelled examples, then let the model generalize. It emits a 0–100 score and a tier; the LLM only writes the friendly one-liner.

```python
# ai-engine/risk_engine.py  —  7 quant features → tier + score
features = extract_features(price_history, category, valuation, fair_value, liquidity_usdc)
proba = model.predict_proba(features.reshape(1, -1))[0]
score = float(np.dot(proba, TIER_CENTROIDS))        # smooth 0–100
tier  = TIERS[int(np.argmax(proba))]                # conservative | moderate | aggressive
```

---

## Smart Contract Internals

Three contracts: `MockUSDC` (testnet faucet currency), `AssetFactory` (deploys markets), and `TradeableAsset` (the ERC-20 + AMM + buyout engine). A few pieces worth highlighting:

**The 2% swap fee that deepens the pool** — the full input enters the pool, but only 98% drives the curve, so the fee becomes permanent reserve depth:

```solidity
// buyTokens() — the fee stays in the pool, it does NOT go to a dev wallet
uint256 usdcInputAfterFee = (usdcInput * (BPS_DENOMINATOR - SWAP_FEE_BPS)) / BPS_DENOMINATOR;
uint256 k = tokenReserve * usdcReserve;
uint256 tokensOut = tokenReserve - (k / (usdcReserve + usdcInputAfterFee));
require(paymentToken.transferFrom(msg.sender, address(this), usdcInput), "USDC transfer failed"); // FULL input in
```

**Creator vesting with a buyout exception** — the founder can't dump, but a whale can still liquidate them:

```solidity
// sellTokens() gates only the creator; cashOut() (used by buyouts) never checks the lock
if (msg.sender == owner()) {
    require(!isCreatorLocked(), "Creator shares locked (anti-rug vesting)");
}
```

**The "Everything Pot" buyout payout** — the exact sequence that fixed the economic exploit:

```solidity
uint256 totalPot = paymentToken.balanceOf(address(this));     // buyout $ + pooled $
finalCashPerToken = (totalPot * 1e18) / totalSupply();        // fair per-token snapshot
uint256 contractTokenBalance = balanceOf(address(this));      // the pool's own tokens
buyoutShare[owner()] = (contractTokenBalance * finalCashPerToken) / 1e18; // credit the LP
_burn(address(this), contractTokenBalance);                   // so they don't dilute holders
```

All five economic-hardening invariants are covered by tests:

```
TradeableAsset — Phase 9
  ✔ retains the 2% swap fee inside the pool (k grows on a buy)
  ✔ blocks the creator from selling during the lockup
  ✔ lets the creator sell once the lockup elapses
  ✔ lets a non-creator sell freely during the creator lockup
  ✔ EXCEPTION: a hostile buyout still liquidates the locked creator
```

---

## Architecture

![Architecture](assets/architecture.svg)

The Next.js app is the orchestrator. The browser talks to the chain directly (wagmi/viem) for trades; server API routes talk **server-to-server** to Postgres (cache), the Python engine (AI/ML), and external services (LLM, SerpAPI, Pinata). All expensive AI/ML results are cached in Postgres so page loads don't re-burn credits.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, Framer Motion, React-Three-Fiber (WebGL), Recharts, `lightweight-charts` |
| **Web3** | wagmi 2, viem 2, RainbowKit, SIWE + `jose` (JWT) |
| **Contracts** | Solidity 0.8.28, Hardhat, OpenZeppelin 5, TypeChain |
| **Backend / DB** | Next API routes, Prisma 6, PostgreSQL (Neon) |
| **AI / ML** | Python, FastAPI, Google LLM, SerpAPI, scikit-learn (Isolation Forest + Gradient Boosting), NumPy, Pillow |
| **Infra** | Vercel (frontend), Render (AI engine), Neon (DB), Sepolia (chain), Pinata (IPFS), Alchemy (RPC) |

---


## Getting Started (Local)

```bash
git clone https://github.com/AryanAT13/StakePort.git
cd StakePort
```

**1 · Contracts (local Hardhat node)**
```bash
cd contracts
npm install
npx hardhat node                       # terminal 1: local chain
npm run deploy:local                   # terminal 2: deploy + copy the printed addresses
```

**2 · AI engine**
```bash
cd ../ai-engine
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env                   # add LLM_API_KEY + SERPAPI_KEY
uvicorn main:app --port 8000
```

**3 · Frontend**
```bash
cd ../frontend
npm install
cp .env.example .env.local             # fill in the values below
npm run db:push                        # create Postgres tables
npm run dev                            # → http://localhost:3000
```

### Environment Variables (frontend)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` / `DIRECT_URL` | Neon Postgres (pooled / direct) |
| `NEXT_PUBLIC_CHAIN_ID` | `31337` local · `11155111` Sepolia |
| `NEXT_PUBLIC_RPC_URL` | Local node or Alchemy Sepolia endpoint |
| `NEXT_PUBLIC_MOCK_USDC_ADDRESS` / `NEXT_PUBLIC_ASSET_FACTORY_ADDRESS` | From the deploy step |
| `JWT_SECRET` | `openssl rand -hex 32` |
| `PINATA_JWT` | IPFS pinning |
| `AI_ENGINE_URL` | The FastAPI service URL |

> Full list + production values are documented in [`frontend/.env.example`](frontend/.env.example).

---

## Disclaimer

StakePort is a **testnet demonstration** running on Sepolia with mock USDC. It is not audited, not deployed to mainnet, and **not financial advice.** The "assets" are illustrative; no real physical goods are escrowed. Do not use with real funds.

<div align="center">
<br/>
<sub>Real wealth deserves real markets.</sub>
</div>
