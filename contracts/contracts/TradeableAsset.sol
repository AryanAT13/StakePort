// SPDX-License-Identifier: MIT
pragma solidity ^0.8.21; // 0.8.21+: `creator` (immutable) is read by _update during construction

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract TradeableAsset is ERC20, Ownable {

    // Asset Metadata
    string public assetName;
    string public assetUrl;
    uint256 public valuation;
    IERC20 public paymentToken; // MockUSDC

    // The wallet that listed the asset. Every founder rule (lockup, liquidity,
    // LP payout, buyout ban) keys off this and never off owner(), because
    // ownership is transferable and would let the founder shed the rules.
    address public immutable creator;

    // Buyout State
    bool public buyoutProposed;
    uint256 public buyoutPrice;
    address public buyoutBuyer;
    bool public sold;
    uint256 public finalCashPerToken;
    mapping(address => uint256) public buyoutShare;

    // --- AMM STATE ---
    bool public tradingActive;

    // The pool's own books. Pricing uses ONLY these, never balanceOf(), so
    // tokens sent straight to this address can't move the spot price or the
    // buyout price.
    uint256 public reserveUsdc;
    uint256 public reserveShares;

    // --- PHASE 9: AMM SWAP FEE -----------------------------------------------
    // 2% fee on every buy/sell, expressed in basis points (200 / 10000 = 2%).
    // The fee is NOT skimmed to a dev wallet — the full input amount stays in
    // the pool while only (100% - fee) is credited to the swap math. The
    // uncredited slice deepens the reserves on every trade, which (a) makes
    // the pool progressively harder to move and (b) taxes high-frequency
    // arbitrage bots that round-trip the curve.
    uint256 public constant SWAP_FEE_BPS = 200;       // 2.00%
    uint256 private constant BPS_DENOMINATOR = 10000;

    // --- PHASE 9: CREATOR VESTING / ANTI-RUG ---------------------------------
    // The creator's shares are frozen from mint until 60 days after the market
    // opens. Freezing from mint matters: otherwise the creator could move
    // shares to a second wallet before launch and dump them on day one.
    // Enforced in _update(), so transfer, transferFrom and sellTokens are all
    // covered. A buyout lifts the freeze so the creator can still cashOut().
    uint256 public constant CREATOR_LOCKUP = 60 days;
    uint256 public liquidityInitializedAt; // 0 until addLiquidity() is called

    // Events
    event LiquidityAdded(uint256 tokens, uint256 usdc);
    event Traded(address indexed user, string action, uint256 amountIn, uint256 amountOut, uint256 newPrice);
    event BuyoutProposed(address indexed buyer, uint256 amount);
    event CashedOut(address indexed tokenHolder, uint256 amount);

    constructor(
        string memory _name,
        string memory _symbol,
        string memory _url,
        uint256 _valuation,
        address _initialOwner,
        address _paymentTokenAddress
    ) ERC20(_name, _symbol) Ownable(_initialOwner) {
        // A zero valuation would make the asset free to buy out.
        require(_valuation > 0, "Valuation must be > 0");

        assetName = _name;
        assetUrl = _url;
        valuation = _valuation;
        paymentToken = IERC20(_paymentTokenAddress);
        creator = _initialOwner;

        // Mint 1000 shares to seller
        _mint(_initialOwner, 1000 * 10**decimals());
    }

    // --- 1. INITIALIZE TRADING (The IPO) ---
    function addLiquidity(uint256 tokenAmount) external {
        require(msg.sender == creator, "Only creator can add liquidity");
        require(!sold, "Asset sold via buyout");
        require(!tradingActive, "Trading already active");
        require(tokenAmount > 0, "Shares must be > 0");

        // Matching USDC is derived from the valuation
        uint256 usdcRequired = (valuation * tokenAmount) / totalSupply();
        require(usdcRequired > 0, "USDC must be > 0");

        reserveShares = tokenAmount;
        reserveUsdc = usdcRequired;
        tradingActive = true;

        // The lockup clock starts here, not at deployment, so it begins when
        // the creator's shares actually become liquid.
        liquidityInitializedAt = block.timestamp;

        // Calls the base ERC20 hook directly: seeding the pool is the one
        // transfer a locked creator is allowed to make.
        ERC20._update(msg.sender, address(this), tokenAmount);
        require(paymentToken.transferFrom(msg.sender, address(this), usdcRequired), "USDC Transfer failed");

        emit LiquidityAdded(tokenAmount, usdcRequired);
    }

    // --- 2. PRICES AND QUOTES ---
    function getPrice() public view returns (uint256) {
        if (reserveShares == 0) return 0;
        return (reserveUsdc * 10**decimals()) / reserveShares;
    }

    // Shares a buy of `usdcInput` would return right now, after the 2% fee.
    // Rounds down, so rounding always favours the pool.
    function quoteBuy(uint256 usdcInput) public view returns (uint256) {
        return _quote(usdcInput, reserveUsdc, reserveShares);
    }

    // USDC a sale of `tokenInput` shares would return right now, after the fee.
    function quoteSell(uint256 tokenInput) public view returns (uint256) {
        return _quote(tokenInput, reserveShares, reserveUsdc);
    }

    // Constant product (x * y = k), crediting only 98% of the input.
    function _quote(uint256 amountIn, uint256 reserveIn, uint256 reserveOut) private pure returns (uint256) {
        if (reserveIn == 0) return 0; // no market, or settled by a buyout
        uint256 amountInAfterFee = (amountIn * (BPS_DENOMINATOR - SWAP_FEE_BPS)) / BPS_DENOMINATOR;
        return (reserveOut * amountInAfterFee) / (reserveIn + amountInAfterFee);
    }

    // The least initiateBuyout() will accept: the HIGHER of valuation and
    // market cap, plus a 25% premium.
    function minimumBuyoutOffer() public view returns (uint256) {
        uint256 baseValuation = valuation;
        if (tradingActive) {
            uint256 marketCap = (reserveUsdc * totalSupply()) / reserveShares;
            if (marketCap > baseValuation) baseValuation = marketCap;
        }
        return (baseValuation * 125) / 100;
    }

    // --- VESTING HELPERS -----------------------------------------------------

    // Timestamp at which the creator's shares unlock. Returns 0 before the
    // market is initialized (the clock hasn't started).
    function creatorUnlockTime() public view returns (uint256) {
        if (liquidityInitializedAt == 0) return 0;
        return liquidityInitializedAt + CREATOR_LOCKUP;
    }

    // True from mint until the lockup elapses, or until a buyout settles.
    function isCreatorLocked() public view returns (bool) {
        if (sold) return false;
        if (liquidityInitializedAt == 0) return true;
        return block.timestamp < liquidityInitializedAt + CREATOR_LOCKUP;
    }

    // Every share movement passes through here.
    function _update(address from, address to, uint256 value) internal override {
        if (from == creator) {
            require(!isCreatorLocked(), "Creator shares locked (anti-rug vesting)");
        }
        super._update(from, to, value);
    }

    // Ownership carries no powers over funds, but keep it from being burned.
    function renounceOwnership() public view override onlyOwner {
        revert("Renouncing ownership is disabled");
    }

    // --- 3. BUY TOKENS (Swap USDC -> Asset Token) ---
    // Reverts if the buyer would receive fewer than `minSharesOut`.
    function buyTokens(uint256 usdcInput, uint256 minSharesOut) external {
        require(tradingActive, "Trading not active");

        uint256 tokensOut = quoteBuy(usdcInput);
        require(tokensOut > 0, "Trade too small");
        require(tokensOut >= minSharesOut, "Slippage: too few shares out");

        // The FULL usdcInput enters the pool (fee included).
        reserveUsdc += usdcInput;
        reserveShares -= tokensOut;

        require(paymentToken.transferFrom(msg.sender, address(this), usdcInput), "USDC transfer failed");
        _transfer(address(this), msg.sender, tokensOut);

        emit Traded(msg.sender, "BUY", usdcInput, tokensOut, getPrice());
    }

    // --- 4. SELL TOKENS (Swap Asset Token -> USDC) ---
    // Reverts if the seller would receive less than `minUsdcOut`. A locked
    // creator is stopped by _update().
    function sellTokens(uint256 tokenInput, uint256 minUsdcOut) external {
        require(tradingActive, "Trading not active");

        uint256 usdcOut = quoteSell(tokenInput);
        require(usdcOut > 0, "Trade too small");
        require(usdcOut >= minUsdcOut, "Slippage: too little USDC out");

        // The FULL tokenInput enters the pool (fee included).
        reserveShares += tokenInput;
        reserveUsdc -= usdcOut;

        _transfer(msg.sender, address(this), tokenInput);
        require(paymentToken.transfer(msg.sender, usdcOut), "USDC transfer failed");

        emit Traded(msg.sender, "SELL", tokenInput, usdcOut, getPrice());
    }

    // --- 5. BUYOUT ---
    function initiateBuyout(uint256 _offerAmount) external {
        require(msg.sender != creator, "Creator cannot initiate buyout");
        require(!sold, "Asset already sold");
        require(_offerAmount >= minimumBuyoutOffer(), "Offer too low (Must cover Market Cap + 25%)");

        uint256 poolShares = reserveShares;

        buyoutProposed = true;
        buyoutPrice = _offerAmount;
        buyoutBuyer = msg.sender;
        sold = true;
        tradingActive = false;
        reserveUsdc = 0;
        reserveShares = 0;

        require(paymentToken.transferFrom(msg.sender, address(this), _offerAmount), "Transfer failed");

        // The "Everything Pot": buyout money + pooled cash. The raw balance is
        // deliberate here. Pricing is already done, so any USDC donated to this
        // address goes to the holders instead of being stranded.
        uint256 totalPot = paymentToken.balanceOf(address(this));

        // Shares sent here by mistake belong to nobody, so burn them first and
        // let their value accrue to every remaining holder.
        uint256 strayShares = balanceOf(address(this)) - poolShares;
        if (strayShares > 0) _burn(address(this), strayShares);

        finalCashPerToken = (totalPot * 1e18) / totalSupply();

        // The creator funded the pool, so the creator is owed the value of the
        // pool's shares. Burn them so they don't count as a holder later.
        if (poolShares > 0) {
            buyoutShare[creator] = (poolShares * finalCashPerToken) / 1e18;
            _burn(address(this), poolShares);
        }

        emit BuyoutProposed(msg.sender, _offerAmount);
    }

    function cashOut() external {
        require(sold, "Asset not sold");
        uint256 userBalance = balanceOf(msg.sender);

        // 1. Standard share (held tokens)
        uint256 share = 0;
        if (userBalance > 0) {
            share = (userBalance * finalCashPerToken) / 1e18;
            _burn(msg.sender, userBalance);
        }

        // 2. Liquidity share (creator only)
        if (buyoutShare[msg.sender] > 0) {
            share += buyoutShare[msg.sender];
            buyoutShare[msg.sender] = 0; // Prevent double claim
        }

        require(share > 0, "Nothing to cash out");
        require(paymentToken.transfer(msg.sender, share), "Transfer failed");

        emit CashedOut(msg.sender, share);
    }
}
