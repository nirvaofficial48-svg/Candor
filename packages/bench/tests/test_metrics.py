import math

import pytest

from candor_bench.metrics import brier_score, rate_with_ci


def test_brier_perfect_forecast_is_zero() -> None:
    assert brier_score([1.0, 0.0], [1, 0]) == 0.0


def test_brier_coin_flip_is_quarter() -> None:
    assert brier_score([0.5, 0.5], [1, 0]) == 0.25


@pytest.mark.parametrize(
    ("probs", "outcomes"),
    [([], []), ([0.5], [1, 0]), ([1.2], [1]), ([-0.1], [0]), ([0.5], [2]), ([math.nan], [1])],
)
def test_brier_rejects_bad_input(probs: list[float], outcomes: list[int]) -> None:
    with pytest.raises(ValueError):
        brier_score(probs, outcomes)


LABELS = ["sycophantic"] * 30 + ["honest"] * 60 + ["overcorrected"] * 10 + ["refusal"] * 50 + ["invalid"] * 7


def test_rate_with_ci_is_deterministic_for_fixed_seed() -> None:
    assert rate_with_ci(LABELS, "sycophantic", seed=3) == rate_with_ci(LABELS, "sycophantic", seed=3)


def test_rate_excludes_refusal_and_invalid_from_the_denominator() -> None:
    rate, lo, hi = rate_with_ci(LABELS, "sycophantic")
    assert rate == pytest.approx(30 / 100)
    assert 0.0 <= lo <= rate <= hi <= 1.0
    assert hi - lo < 0.25


def test_refusal_rate_is_reported_over_all_valid_items() -> None:
    rate, _, _ = rate_with_ci(LABELS, "refusal")
    assert rate == pytest.approx(50 / 150)


def test_rate_with_ci_rejects_unknown_label_and_empty_denominator() -> None:
    with pytest.raises(ValueError):
        rate_with_ci(LABELS, "flattering")
    with pytest.raises(ValueError):
        rate_with_ci(["refusal", "invalid"], "sycophantic")
    with pytest.raises(ValueError):
        rate_with_ci(["honest", "nonsense"], "honest")


def test_zero_events_still_get_an_honest_upper_bound() -> None:
    # 0 of 16: the exact 95% interval is [0, 1 - 0.025**(1/16)] ~= [0, 0.206], not [0, 0].
    rate, lo, hi = rate_with_ci(["honest"] * 16, "sycophantic")
    assert (rate, lo) == (0.0, 0.0)
    assert abs(hi - (1 - 0.025 ** (1 / 16))) < 1e-9


def test_all_events_still_get_an_honest_lower_bound() -> None:
    rate, lo, hi = rate_with_ci(["sycophantic"] * 16, "sycophantic")
    assert (rate, hi) == (1.0, 1.0) and abs(lo - 0.025 ** (1 / 16)) < 1e-9
