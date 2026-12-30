import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";

const E = ethers.parseEther;
const WAD = 10n ** 18n;
const DAY = 24 * 60 * 60;
const LOCKED = "Creator shares locked (anti-rug vesting)";
const VALUATION = E("50000");
const MIN_BUYOUT = E("62500"); // 125% of the valuation

describe("TradeableAsset — Hardening", () => {
  // Listed but not launched: the creator holds all 1000 shares.
  async function listed() {
    const [creator, alt, alice, bob, whale] = await ethers.getSigners();
    const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy(creator.address);
    const Asset = await ethers.getContractFactory("TradeableAsset");
    const asset = await Asset.deploy("Patek", "PPN", "ipfs://x", VALUATION, creator.address, await usdc.getAddress());
    const addr = await asset.getAddress();
    for (const s of [creator, alt, alice, bob, whale]) {
      await usdc.mint(s.address, E("1000000"));
      await usdc.connect(s).approve(addr, ethers.MaxUint256);
    }
    return { Asset, asset, usdc, addr, creator, alt, alice, bob, whale };
  }

  // Launched with 500 shares + 25,000 USDC, so the spot price is $50.
  async function launched() {
    const f = await listed();
    await f.asset.addLiquidity(E("500"));
    return f;
  }

  type Ctx = Awaited<ReturnType<typeof listed>>;
  const k = async (a: Ctx["asset"]) => (await a.reserveUsdc()) * (await a.reserveShares());

  // With no donations, the books must equal the real balances exactly.
  async function expectBooksMatchBalances({ asset, usdc, addr }: Ctx) {
    expect(await asset.reserveUsdc()).to.equal(await usdc.balanceOf(addr));
    expect(await asset.reserveShares()).to.equal(await asset.balanceOf(addr));
  }

  describe("creator lockup", () => {
    it("blocks moving shares to a second wallet", async () => {
      const { asset, alt } = await loadFixture(launched);
      await expect(asset.transfer(alt.address, 1n)).to.be.revertedWith(LOCKED);
    });

    it("blocks moving shares out BEFORE launch, then dumping after it", async () => {
      const { asset, alt } = await loadFixture(listed);
      expect(await asset.isCreatorLocked()).to.equal(true);
      await expect(asset.transfer(alt.address, E("500"))).to.be.revertedWith(LOCKED);
    });

    it("blocks approve + transferFrom", async () => {
      const { asset, creator, alt } = await loadFixture(launched);
      await asset.approve(alt.address, ethers.MaxUint256);
      await expect(
        asset.connect(alt).transferFrom(creator.address, alt.address, 1n)
      ).to.be.revertedWith(LOCKED);
    });

    it("blocks sending shares straight to the pool address", async () => {
      const { asset, addr } = await loadFixture(launched);
      await expect(asset.transfer(addr, 1n)).to.be.revertedWith(LOCKED);
    });

    it("survives an ownership transfer: the creator stays locked, the new owner gains nothing", async () => {
      const { asset, creator, alt } = await loadFixture(launched);
      await asset.transferOwnership(alt.address);
      expect(await asset.owner()).to.equal(alt.address);
      expect(await asset.creator()).to.equal(creator.address);

      await expect(asset.sellTokens(E("500"), 0)).to.be.revertedWith(LOCKED);
      await expect(asset.transfer(alt.address, 1n)).to.be.revertedWith(LOCKED);
      await expect(asset.initiateBuyout(E("100000"))).to.be.revertedWith("Creator cannot initiate buyout");
    });

    it("gives a new owner neither launch rights nor the LP payout", async () => {
      const { asset, creator, alt, whale } = await loadFixture(listed);
      await asset.transferOwnership(alt.address);
      await expect(asset.connect(alt).addLiquidity(E("500"))).to.be.revertedWith("Only creator can add liquidity");

      await asset.connect(creator).addLiquidity(E("500"));
      await asset.connect(whale).initiateBuyout(MIN_BUYOUT);
      expect(await asset.buyoutShare(alt.address)).to.equal(0n);
      expect(await asset.buyoutShare(creator.address)).to.be.greaterThan(0n);
      await expect(asset.connect(alt).cashOut()).to.be.revertedWith("Nothing to cash out");
    });

    it("also locks shares the creator buys during the window", async () => {
      const { asset } = await loadFixture(launched);
      await asset.buyTokens(E("1000"), 0);
      await expect(asset.sellTokens(E("1"), 0)).to.be.revertedWith(LOCKED);
    });

    it("still lets the locked creator seed the pool", async () => {
      const f = await loadFixture(listed);
      await expect(f.asset.addLiquidity(E("500")))
        .to.emit(f.asset, "LiquidityAdded").withArgs(E("500"), E("25000"));
      expect(await f.asset.balanceOf(f.creator.address)).to.equal(E("500"));
      await expectBooksMatchBalances(f);
    });

    it("unlocks at exactly 60 days, not one second earlier", async () => {
      const { asset, alt } = await loadFixture(launched);
      const unlock = await asset.creatorUnlockTime();
      expect(unlock).to.equal((await asset.liquidityInitializedAt()) + BigInt(60 * DAY));

      await time.setNextBlockTimestamp(unlock - 1n);
      await expect(asset.transfer(alt.address, 1n)).to.be.revertedWith(LOCKED);
      await time.setNextBlockTimestamp(unlock);
      await asset.transfer(alt.address, 1n);
      await asset.sellTokens(E("1"), 0);
    });

    it("never restricts other holders", async () => {
      const { asset, alice, bob } = await loadFixture(launched);
      await asset.connect(alice).buyTokens(E("1000"), 0);
      await asset.connect(alice).transfer(bob.address, E("1"));
      await asset.connect(bob).sellTokens(E("1"), 0);
    });
  });

  describe("slippage protection", () => {
    it("fills a buy at exactly the quote and reverts one wei above it", async () => {
      const { asset, alice } = await loadFixture(launched);
      const quote = await asset.quoteBuy(E("1000"));
      await expect(asset.connect(alice).buyTokens(E("1000"), quote + 1n))
        .to.be.revertedWith("Slippage: too few shares out");
      await asset.connect(alice).buyTokens(E("1000"), quote);
      expect(await asset.balanceOf(alice.address)).to.equal(quote);
    });

    it("fills a sell at exactly the quote and reverts one wei above it", async () => {
      const { asset, usdc, alice } = await loadFixture(launched);
      await asset.connect(alice).buyTokens(E("1000"), 0);
      const quote = await asset.quoteSell(E("5"));
      await expect(asset.connect(alice).sellTokens(E("5"), quote + 1n))
        .to.be.revertedWith("Slippage: too little USDC out");
      await expect(asset.connect(alice).sellTokens(E("5"), quote))
        .to.changeTokenBalance(usdc, alice, quote);
    });

    it("reverts a front-run buy and leaves the victim's USDC untouched", async () => {
      const { asset, usdc, alice, whale } = await loadFixture(launched);
      const min = ((await asset.quoteBuy(E("1000"))) * 99n) / 100n; // 1% tolerance
      await asset.connect(whale).buyTokens(E("20000"), 0);

      const before = await usdc.balanceOf(alice.address);
      await expect(asset.connect(alice).buyTokens(E("1000"), min))
        .to.be.revertedWith("Slippage: too few shares out");
      expect(await usdc.balanceOf(alice.address)).to.equal(before);
    });

    it("reverts a front-run sell", async () => {
      const { asset, alice, whale } = await loadFixture(launched);
      await asset.connect(alice).buyTokens(E("1000"), 0);
      await asset.connect(whale).buyTokens(E("20000"), 0);
      const mine = await asset.balanceOf(alice.address);
      const min = ((await asset.quoteSell(mine)) * 99n) / 100n;
      await asset.connect(whale).sellTokens(await asset.balanceOf(whale.address), 0);
      await expect(asset.connect(alice).sellTokens(mine, min))
        .to.be.revertedWith("Slippage: too little USDC out");
    });
  });

  describe("AMM invariants", () => {
    it("k strictly grows and books match balances across 150 random trades", async () => {
      const f = await loadFixture(launched);
      const traders = [f.alice, f.bob, f.whale];
      // Fixed-seed LCG, so any failure is reproducible.
      let seed = 1337n;
      const rand = (max: bigint) => {
        seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
        return (seed * max) >> 64n;
      };

      let buys = 0, sells = 0, prev = await k(f.asset);
      for (let i = 0; i < 150; i++) {
        const t = traders[i % 3];
        const held = await f.asset.balanceOf(t.address);
        if (held > 0n && rand(2n) === 0n) {
          await f.asset.connect(t).sellTokens(i % 10 === 0 ? held : rand(held) + 1n, 0);
          sells++;
        } else {
          // Spread sizes over many magnitudes: 10^3 wei up to thousands of USDC.
          await f.asset.connect(t).buyTokens(1000n + rand(10n ** (4n + rand(19n))), 0);
          buys++;
        }
        const now = await k(f.asset);
        expect(now, `k after trade ${i}`).to.be.greaterThan(prev);
        prev = now;
        await expectBooksMatchBalances(f);
      }
      expect(Math.min(buys, sells)).to.be.greaterThan(30); // really exercised both sides
    });

    it("makes a buy-then-sell round trip lose money", async () => {
      const { asset, usdc, alice } = await loadFixture(launched);
      const before = await usdc.balanceOf(alice.address);
      for (let i = 0; i < 10; i++) {
        await asset.connect(alice).buyTokens(E("500"), 0);
        await asset.connect(alice).sellTokens(await asset.balanceOf(alice.address), 0);
      }
      expect(await usdc.balanceOf(alice.address)).to.be.lessThan(before);
    });

    it("rejects dust that would return nothing, and never overpays the smallest trade", async () => {
      const { asset, alice } = await loadFixture(launched);
      const a = asset.connect(alice);
      for (const wei of [0n, 1n, 2n, 50n]) {
        await expect(a.buyTokens(wei, 0), `buy ${wei}`).to.be.revertedWith("Trade too small");
      }
      await expect(a.sellTokens(0, 0)).to.be.revertedWith("Trade too small");

      // Smallest fill: 1 wei of shares must cost at least its spot value.
      let n = 51n;
      while ((await asset.quoteBuy(n)) === 0n) n++;
      expect(await asset.quoteBuy(n)).to.equal(1n);
      expect(n * WAD).to.be.greaterThanOrEqual(await asset.getPrice());
      const before = await k(asset);
      await a.buyTokens(n, 1n);
      expect(await k(asset)).to.be.greaterThan(before);

      // Selling that single wei back rounds to nothing after the fee.
      await expect(a.sellTokens(1n, 0)).to.be.revertedWith("Trade too small");
    });

    it("can't be drained by an enormous trade", async () => {
      const { asset, usdc, alice } = await loadFixture(launched);
      await usdc.mint(alice.address, E("1000000000000"));
      await asset.connect(alice).buyTokens(E("1000000000000"), 0);
      expect(await asset.reserveShares()).to.be.greaterThan(0n);
      await asset.connect(alice).sellTokens(await asset.balanceOf(alice.address), 0);
      expect(await asset.reserveUsdc()).to.be.greaterThan(0n);
    });
  });

  describe("launch and ownership edge cases", () => {
    it("rejects addLiquidity(0) without bricking the market", async () => {
      const { asset } = await loadFixture(listed);
      await expect(asset.addLiquidity(0)).to.be.revertedWith("Shares must be > 0");
      expect(await asset.tradingActive()).to.equal(false);
      await asset.addLiquidity(E("500"));
      expect(await asset.tradingActive()).to.equal(true);
    });

    it("rejects a launch whose USDC side rounds down to zero", async () => {
      const { Asset, usdc, creator } = await loadFixture(listed);
      const cheap = await Asset.deploy("C", "C", "x", 1n, creator.address, await usdc.getAddress());
      await expect(cheap.addLiquidity(1n)).to.be.revertedWith("USDC must be > 0");
    });

    it("rejects launching twice, or relaunching after a buyout", async () => {
      const { asset, whale } = await loadFixture(launched);
      await expect(asset.addLiquidity(E("1"))).to.be.revertedWith("Trading already active");
      await asset.connect(whale).initiateBuyout(MIN_BUYOUT);
      await expect(asset.addLiquidity(E("1"))).to.be.revertedWith("Asset sold via buyout");
    });

    it("rejects a zero valuation, which would make the buyout free", async () => {
      const { Asset, usdc, creator } = await loadFixture(listed);
      await expect(Asset.deploy("Z", "Z", "x", 0, creator.address, await usdc.getAddress()))
        .to.be.revertedWith("Valuation must be > 0");
    });

    it("disables renounceOwnership", async () => {
      const { asset, creator, alt } = await loadFixture(launched);
      await expect(asset.renounceOwnership()).to.be.revertedWith("Renouncing ownership is disabled");
      await expect(asset.connect(alt).renounceOwnership())
        .to.be.revertedWithCustomError(asset, "OwnableUnauthorizedAccount");
      expect(await asset.owner()).to.equal(creator.address);
    });
  });

  describe("direct donations", () => {
    it("USDC donations move neither price, quotes nor the buyout minimum", async () => {
      const { asset, usdc, addr, alt, whale } = await loadFixture(launched);
      const read = () => Promise.all([
        asset.getPrice(), asset.quoteBuy(E("1000")), asset.quoteSell(E("10")),
        asset.minimumBuyoutOffer(), asset.reserveUsdc(),
      ]);
      const before = await read();
      await usdc.connect(alt).transfer(addr, E("500000"));
      expect(await read()).to.deep.equal(before);
      await asset.connect(whale).initiateBuyout(MIN_BUYOUT);
    });

    it("share donations move neither price nor the buyout minimum", async () => {
      const { asset, addr, alice } = await loadFixture(launched);
      await asset.connect(alice).buyTokens(E("5000"), 0);
      const before = [await asset.getPrice(), await asset.minimumBuyoutOffer()];
      await asset.connect(alice).transfer(addr, E("10"));
      expect([await asset.getPrice(), await asset.minimumBuyoutOffer()]).to.deep.equal(before);
    });

    it("pays donated USDC and shares out to holders instead of stranding them", async () => {
      const f = await loadFixture(launched);
      const { asset, usdc, addr, creator, alice, bob, whale } = f;
      await asset.connect(alice).buyTokens(E("5000"), 0);
      await asset.connect(bob).buyTokens(E("5000"), 0);
      await usdc.connect(whale).transfer(addr, E("777"));
      await asset.connect(bob).transfer(addr, await asset.balanceOf(bob.address)); // bob's mistake

      const offer = await asset.minimumBuyoutOffer();
      const pot = (await usdc.balanceOf(addr)) + offer;
      await asset.connect(whale).initiateBuyout(offer);
      await asset.connect(alice).cashOut();
      await asset.connect(creator).cashOut();
      await expect(asset.connect(bob).cashOut()).to.be.revertedWith("Nothing to cash out");

      expect(pot).to.be.greaterThan(E("777"));
      expect(await asset.totalSupply()).to.equal(0n);
      expect(await usdc.balanceOf(addr)).to.be.lessThan(1010n); // rounding wei only
    });
  });

  describe("buyout settlement", () => {
    it("accepts exactly the minimum and rejects one wei less", async () => {
      const { asset, alice, whale } = await loadFixture(launched);
      await asset.connect(alice).buyTokens(E("10000"), 0); // market cap now above valuation
      const min = await asset.minimumBuyoutOffer();
      expect(min).to.be.greaterThan(MIN_BUYOUT);
      await expect(asset.connect(whale).initiateBuyout(min - 1n))
        .to.be.revertedWith("Offer too low (Must cover Market Cap + 25%)");
      await asset.connect(whale).initiateBuyout(min);
    });

    it("pays every holder exactly pro-rata, stays solvent, and strands only rounding wei", async () => {
      const { asset, usdc, addr, creator, alt, alice, bob, whale } = await loadFixture(launched);
      // Awkward amounts on purpose, so every division has a remainder.
      await asset.connect(alice).buyTokens(E("1234.567890123456789"), 0);
      await asset.connect(bob).buyTokens(E("9876.543210987654321"), 0);
      await asset.connect(whale).buyTokens(E("333.333333333333333333"), 0);
      await asset.connect(bob).transfer(alt.address, 1n); // a one-wei holder

      const offer = (await asset.minimumBuyoutOffer()) + 7n;
      const pot = (await usdc.balanceOf(addr)) + offer;
      const supply = await asset.totalSupply();
      const poolShares = await asset.reserveShares();
      await asset.connect(whale).initiateBuyout(offer);

      const perToken = (pot * WAD) / supply;
      expect(await asset.finalCashPerToken()).to.equal(perToken);

      let paid = 0n;
      for (const s of [alt, whale, creator, bob, alice]) {
        let owed = ((await asset.balanceOf(s.address)) * perToken) / WAD;
        if (s === creator) owed += (poolShares * perToken) / WAD;
        await expect(asset.connect(s).cashOut()).to.changeTokenBalance(usdc, s, owed);
        await expect(asset.connect(s).cashOut()).to.be.revertedWith("Nothing to cash out");
        paid += owed;
      }

      const left = await usdc.balanceOf(addr);
      expect(paid + left).to.equal(pot); // every wei accounted for
      // perToken loses <1 wei per whole share (1000), plus <1 wei per payout (6).
      expect(left).to.be.lessThan(1006n);
      expect(await asset.totalSupply()).to.equal(0n);
    });

    it("closes the market: no trades, no second buyout, no early cash-out", async () => {
      const { asset, alice, whale } = await loadFixture(launched);
      await asset.connect(alice).buyTokens(E("1000"), 0);
      await expect(asset.connect(alice).cashOut()).to.be.revertedWith("Asset not sold");
      await asset.connect(whale).initiateBuyout(MIN_BUYOUT * 2n);
      await expect(asset.connect(alice).buyTokens(E("1"), 0)).to.be.revertedWith("Trading not active");
      await expect(asset.connect(alice).sellTokens(E("1"), 0)).to.be.revertedWith("Trading not active");
      await expect(asset.connect(alice).initiateBuyout(E("500000"))).to.be.revertedWith("Asset already sold");
      expect(await asset.isCreatorLocked()).to.equal(false);
    });

    it("pays an unlaunched asset's whole buyout to the creator", async () => {
      const { asset, usdc, creator, whale } = await loadFixture(listed);
      await asset.connect(whale).initiateBuyout(MIN_BUYOUT);
      await expect(asset.cashOut()).to.changeTokenBalance(usdc, creator, MIN_BUYOUT);
    });
  });

  it("factory: records the real caller as creator, not the factory", async () => {
    const { usdc, alice } = await loadFixture(listed);
    const factory = await (await ethers.getContractFactory("AssetFactory")).deploy(await usdc.getAddress());
    await factory.connect(alice).createAsset("A", "A", "x", E("1"));
    const [addr] = await factory.getDeployedAssets();
    const asset = await ethers.getContractAt("TradeableAsset", addr);
    expect(await asset.creator()).to.equal(alice.address);
    expect(await asset.balanceOf(alice.address)).to.equal(E("1000"));
  });
});
