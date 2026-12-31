"""
Quant risk engine: a transparent, deterministic factor model
============================================================

Scores a tokenised real-world asset from 0 (calm) to 100 (speculative) and maps
the score to a tier: conservative / moderate / aggressive.

Why this is not a trained model
-------------------------------
Nobody has labelled StakePort assets with their "true" risk tier, so there is
nothing to train on. An earlier version trained a gradient-boosted classifier on
synthetic rows labelled by a weighted formula. That only relearned the formula,
with extra noise and a confidence number that meant nothing. This version states
the formula openly instead. Once real outcomes exist (for example realised
drawdown 90 days after listing), a trained model can be judged against this one.

How the score is built
----------------------
Each factor is a risk value in [0, 1]. The score is their weighted sum x 100:

    asset_class    0.30   structural risk of the asset class
    volatility     0.25   std-dev of per-trade log returns
    drawdown       0.15   worst peak-to-trough fall
    illiquidity    0.15   how little of the valuation the pool holds in USDC
    valuation_gap  0.10   distance from the oracle's fair value
    track_record   0.05   how little trading history there is

Cold start: a new market has no volatility or drawdown to measure. Treating
"not measured" as "low" is what made new collectibles look safe. Here an
unmeasured factor starts at the asset-class level and shifts to the observed
value as trades arrive: weight on observed data = n / (n + 20) after n returns.

Where the numbers come from
---------------------------
The ORDER of the asset classes follows published long-run data. National housing
returns had a standard deviation of about 10% a year against 22% for equities
(Jorda et al., "The Rate of Return on Everything, 1870-2015"). Collectibles are
riskier than their price indexes suggest, and also carry fashion and forgery risk
(Dimson & Spaenjers, "Investing in Emotional Assets", 2014).
The exact levels, weights and cut-offs are design judgements, not fitted values.
"""

from __future__ import annotations

import numpy as np

TIERS = ("conservative", "moderate", "aggressive")
MODERATE_FROM = 40.0
AGGRESSIVE_FROM = 65.0

WEIGHTS = {
    "asset_class": 0.30,
    "volatility": 0.25,
    "drawdown": 0.15,
    "illiquidity": 0.15,
    "valuation_gap": 0.10,
    "track_record": 0.05,
}

# Structural risk per class, and the cold-start value for volatility/drawdown.
# An unrecognised asset gets the highest level: unknown is not the same as safe.
CLASS_RISK = {
    "REAL_ESTATE": 0.25,
    "DEED": 0.30,                   # same property, plus reliance on the paperwork
    "COMMODITY": 0.40,              # liquid and standardised, but the price swings
    "REVENUE_CONTRACT": 0.50,       # steady income that fades and rests on one payer
    "VEHICLE": 0.55,
    "EQUITY": 0.65,                 # a single company, not a diversified index
    "INTELLECTUAL_PROPERTY": 0.80,  # can be invalidated, hard to value or resell
    "CARBON_ENERGY": 0.80,          # thin market, exposed to policy and quality reviews
    "ART": 0.80,
    "LUXURY_GOODS": 0.80,
    "GENERAL": 0.80,
}

SHRINKAGE_TRADES = 20     # returns needed before observed data gets half the weight
VOLATILITY_AT_MAX = 0.15  # 15% per-trade std-dev counts as maximum risk
DRAWDOWN_AT_MAX = 0.60    # a 60% fall counts as maximum risk
UNKNOWN_GAP = 0.50        # no trustworthy oracle price
UNKNOWN_ILLIQUIDITY = 0.75
TOTAL_SUPPLY = 1000.0     # fixed in TradeableAsset.sol


def _unit(x: float) -> float:
    return float(min(max(x, 0.0), 1.0))


def tier_for(score: float) -> str:
    if score >= AGGRESSIVE_FROM:
        return "aggressive"
    return "moderate" if score >= MODERATE_FROM else "conservative"


def score_asset(
    price_history: list[float],
    category: str,
    valuation: float,
    fair_value: float | None = None,
    liquidity_usdc: float | None = None,
) -> dict:
    """Score one asset.

    `price_history` is chronological and starts with the launch price, followed
    by the pool price after each trade.
    """
    category = (category or "GENERAL").strip().upper()
    if category not in CLASS_RISK:
        category = "GENERAL"
    class_risk = CLASS_RISK[category]

    prices = np.array([p for p in price_history if p > 0], dtype=float)
    n_returns = max(prices.size - 1, 0)
    observed = n_returns / (n_returns + SHRINKAGE_TRADES)

    volatility = drawdown = 0.0
    if n_returns:
        # RMS around zero, not np.std: with one return np.std is always 0, and a
        # steady one-way slide should still count as movement.
        volatility = float(np.sqrt(np.mean(np.diff(np.log(prices)) ** 2)))
        peaks = np.maximum.accumulate(prices)
        drawdown = float(np.max((peaks - prices) / peaks))

    def blend(measured: float) -> float:
        return observed * _unit(measured) + (1 - observed) * class_risk

    if liquidity_usdc is None:
        illiquidity = UNKNOWN_ILLIQUIDITY
    else:
        illiquidity = 1 - _unit(liquidity_usdc / valuation)

    # Before the first trade the market cap is the listed valuation, so an
    # overpriced listing is caught at launch.
    market_cap = float(prices[-1]) * TOTAL_SUPPLY if prices.size else valuation
    gap = (market_cap - fair_value) / fair_value if fair_value else None
    if gap is None:
        gap_risk = UNKNOWN_GAP
    else:
        # Paying above fair value is a direct loss risk; below it is only a sign
        # that the price is unsettled, so it counts half.
        gap_risk = _unit(gap if gap >= 0 else -gap / 2)

    values = {
        "asset_class": class_risk,
        "volatility": blend(volatility / VOLATILITY_AT_MAX),
        "drawdown": blend(drawdown / DRAWDOWN_AT_MAX),
        "illiquidity": illiquidity,
        "valuation_gap": gap_risk,
        "track_record": 1 - observed,
    }
    # Share of each factor that is backed by data rather than an assumption.
    coverage = {
        "asset_class": 0.0 if category == "GENERAL" else 1.0,
        "volatility": observed,
        "drawdown": observed,
        "illiquidity": 0.0 if liquidity_usdc is None else 1.0,
        "valuation_gap": 0.0 if gap is None else 1.0,
        "track_record": 1.0,
    }

    score = 100 * sum(WEIGHTS[k] * values[k] for k in WEIGHTS)
    # One physical car or collectible is never a conservative holding, however
    # calm its pool looks. A quiet AMM can't reveal forgery, damage or a fad ending.
    if class_risk > 0.5:
        score = max(score, MODERATE_FROM)
    score = round(score, 1)

    return {
        "risk_score": score,
        "risk_tier": tier_for(score),
        # How much of the score rests on data. NOT a probability of being right.
        "confidence": round(sum(WEIGHTS[k] * coverage[k] for k in WEIGHTS), 3),
        "evidence": (
            "cold_start" if n_returns < 10
            else "developing" if n_returns < 40
            else "established"
        ),
        "factors": {
            k: {
                "value": round(values[k], 4),
                "weight": WEIGHTS[k],
                "points": round(100 * WEIGHTS[k] * values[k], 1),
            }
            for k in WEIGHTS
        },
        "features": {
            "trades": n_returns,
            "volatility": round(volatility, 4),
            "max_drawdown": round(drawdown, 4),
            "fair_value_gap": None if gap is None else round(gap, 4),
        },
    }
