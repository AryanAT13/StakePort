import numpy as np
import pytest

from main import _alignment
from risk_engine import CLASS_RISK, WEIGHTS, score_asset, tier_for

V = 50_000.0
LAUNCH = [V / 1000]


def score(category="LUXURY_GOODS", prices=LAUNCH, fair=V, pool=V / 2, valuation=V):
    return score_asset(prices, category, valuation, fair, pool)


def walk(n, sigma, seed=1):
    steps = np.random.default_rng(seed).normal(0, sigma, n)
    return list(LAUNCH[0] * np.exp(np.concatenate([[0], np.cumsum(steps)])))


def test_weights_sum_to_one():
    assert sum(WEIGHTS.values()) == pytest.approx(1)


def test_new_collectible_is_no_longer_conservative():
    """Regression: the old classifier gave a brand-new collectible 19/100."""
    result = score()
    assert result["risk_tier"] == "aggressive"
    assert result["evidence"] == "cold_start"


def test_all_three_tiers_are_reachable_by_realistic_assets():
    assert score("REAL_ESTATE")["risk_tier"] == "conservative"
    assert score("VEHICLE")["risk_tier"] == "moderate"
    assert score("LUXURY_GOODS")["risk_tier"] == "aggressive"


def test_classes_are_ordered_and_unknown_is_not_safe():
    s = {c: score(c)["risk_score"] for c in CLASS_RISK}
    assert s["REAL_ESTATE"] < s["VEHICLE"] < s["LUXURY_GOODS"] == s["GENERAL"]
    assert score("SOMETHING_NEW")["risk_score"] == s["GENERAL"]


@pytest.mark.parametrize("category", ["VEHICLE", "LUXURY_GOODS", "GENERAL"])
def test_single_items_are_never_conservative_even_when_perfectly_calm(category):
    result = score(category, prices=LAUNCH * 2000, pool=V)
    assert result["risk_tier"] == "moderate"


def test_calm_history_earns_a_collectible_a_lower_score():
    calm = score(prices=walk(100, 0.01))
    assert calm["risk_tier"] == "moderate"
    assert calm["risk_score"] < score()["risk_score"]
    assert calm["evidence"] == "established"


def test_real_estate_climbs_tiers_as_its_market_gets_worse():
    prices = walk(200, 0.25)
    wild = score("REAL_ESTATE", prices=prices, pool=2_000, fair=prices[-1] * 1000)
    assert wild["risk_tier"] == "moderate"
    overpriced = score("REAL_ESTATE", prices=prices, pool=2_000, fair=prices[-1] * 400)
    assert overpriced["risk_tier"] == "aggressive"


@pytest.mark.parametrize(
    "safer, riskier",
    [
        (dict(prices=walk(60, 0.02)), dict(prices=walk(60, 0.12))),    # volatility
        (dict(pool=V), dict(pool=1_000)),                              # thin pool
        (dict(pool=V / 2), dict(pool=0.0)),                            # empty is not unknown
        (dict(fair=V), dict(fair=V / 2)),                              # overpriced
        (dict(fair=V * 2), dict(fair=V / 2)),                          # over worse than under
        (dict(fair=V), dict(fair=None)),                               # unknown fair value
    ],
)
def test_more_risk_never_scores_lower(safer, riskier):
    assert score("REAL_ESTATE", **safer)["risk_score"] < score("REAL_ESTATE", **riskier)["risk_score"]


def test_a_single_crash_registers():
    assert score(prices=[50, 20])["features"]["max_drawdown"] == pytest.approx(0.6)
    assert score(prices=[50, 20])["features"]["volatility"] > 0.5


def test_factor_points_add_up_to_the_score():
    result = score(prices=walk(30, 0.05))
    assert sum(f["points"] for f in result["factors"].values()) == pytest.approx(
        result["risk_score"], abs=0.35
    )


def test_confidence_rises_with_evidence():
    assert score(fair=None)["confidence"] < score()["confidence"] < score(prices=walk(80, 0.03))["confidence"]


def test_random_inputs_stay_in_range_and_tiers_are_balanced():
    rng = np.random.default_rng(0)
    seen = {"conservative": 0, "moderate": 0, "aggressive": 0}
    for i in range(3000):
        r = score_asset(
            walk(int(rng.integers(0, 80)), rng.uniform(0.005, 0.2), i),
            list(CLASS_RISK)[i % len(CLASS_RISK)], V, V * rng.uniform(0.4, 2.5), V * rng.uniform(0, 1),
        )
        assert 0 <= r["risk_score"] <= 100 and 0 <= r["confidence"] <= 1
        assert r["risk_tier"] == tier_for(r["risk_score"])
        seen[r["risk_tier"]] += 1
    # The old training set had 43 aggressive rows in 2,500 (1.7%).
    assert min(seen.values()) / 3000 > 0.10, seen


# --- alignment: all 9 pairs -------------------------------------------------

MATRIX = {
    ("conservative", "conservative"): ("high", "match"),
    ("conservative", "moderate"): ("medium", "riskier"),
    ("conservative", "aggressive"): ("low", "riskier"),
    ("moderate", "conservative"): ("high", "safer"),
    ("moderate", "moderate"): ("high", "match"),
    ("moderate", "aggressive"): ("medium", "riskier"),
    ("aggressive", "conservative"): ("medium", "safer"),
    ("aggressive", "moderate"): ("high", "safer"),
    ("aggressive", "aggressive"): ("high", "match"),
}


@pytest.mark.parametrize("pair, expected", MATRIX.items())
def test_alignment_pair(pair, expected):
    assert _alignment(*pair) == expected


@pytest.mark.parametrize("a, b", [p for p in MATRIX if p[0] < p[1]])
def test_every_mirrored_pair_is_asymmetric(a, b):
    rank = {"low": 0, "medium": 1, "high": 2}
    order = {"conservative": 0, "moderate": 1, "aggressive": 2}
    cautious, bold = sorted((a, b), key=order.get)
    assert rank[_alignment(cautious, bold)[0]] < rank[_alignment(bold, cautious)[0]]


# --- endpoints --------------------------------------------------------------

BODY = {"name": "Rolex", "category": "LUXURY_GOODS", "valuation": V, "liquidity_usdc": V / 2,
        "fair_value": V, "price_history": LAUNCH}


@pytest.mark.parametrize("profile, level, words", [
    ("conservative", "low", "Far riskier"),
    ("moderate", "medium", "step riskier"),
    ("aggressive", "high", "comfort zone"),
])
def test_risk_alignment_survives_gemini_outage(client, profile, level, words):
    j = client.post("/api/risk-alignment", json={**BODY, "user_profile": profile}).json()
    assert (j["risk_tier"], j["alignment"], j["profile"]) == ("aggressive", level, profile)
    assert words in j["explanation"]


def test_every_alignment_outcome_has_fallback_copy():
    from main import _FALLBACK_LINE
    assert set(MATRIX.values()) == set(_FALLBACK_LINE)


@pytest.mark.parametrize("bad", [
    {"valuation": 0}, {"valuation": -1}, {"user_profile": "yolo"}, {"price_history": [1] * 5001},
])
def test_invalid_risk_input_is_rejected(client, bad):
    assert client.post("/api/risk-score", json={**BODY, **bad}).status_code == 422
