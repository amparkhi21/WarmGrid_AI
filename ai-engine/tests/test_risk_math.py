"""All twelve mandatory mathematical scenarios and data-quality edge cases.

Fixture values are fictional. Pure-unit fixtures can represent a validated real
provider boundary; only separate live smoke constitutes actual live verification.
"""

from datetime import timedelta
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.algorithms.risk_scoring import (
    assess_shelter,
    clamp_score,
    classify_score,
    displayed,
    occupancy_percentage,
    occupancy_score,
    rank_assessments,
    resource_shortages,
    temperature_score,
    vulnerability_score,
    weighted_risk_score,
)
from app.core.config import Settings
from app.core.risk_config import RiskConfig, RiskThresholds, RiskWeights, TemperatureBoundaries
from app.schemas.resources import ResourceType, RiskLevel, Shelter
from app.schemas.risk import DataQualityState
from app.schemas.weather import ProviderWeather
from app.services.weather_cache import CacheEntry
from app.utils.weather_analysis import analyze_weather
from scripts.risk_fixture import synthetic_risk_weather, synthetic_shelter
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock


def weather_for_math(hours=24, *, synthetic=False):
    snapshot = ProviderWeather.model_validate(synthetic_risk_weather())
    entry = CacheEntry(snapshot, FIXTURE_TIME, 0, synthetic)
    return analyze_weather(
        entry, 28.6139, 77.209, hours, Settings(_env_file=None), SyntheticClock()
    )


def assessment(shelter=None, weather="fixture", config=None, **changes):
    shelter = Shelter.model_validate(shelter or synthetic_shelter())
    weather = weather_for_math() if weather == "fixture" else weather
    return assess_shelter(
        shelter,
        changes.get("incoming", {}),
        weather,
        config or RiskConfig(),
        24,
        changes.get("calculated_at", FIXTURE_TIME),
    )


def test_mandatory_01_weighted_score_8350_critical():
    scores = {"temperature": 90, "shortage": 80, "vulnerability": 75, "occupancy": 90}
    result = weighted_risk_score(scores, RiskWeights())
    assert result == Decimal("83.50")
    assert classify_score(result, RiskThresholds()) == RiskLevel.CRITICAL
    calculated = assessment()
    assert calculated.risk_score == 83.50 and calculated.classification == "CRITICAL"
    assert calculated.manual_review_required and not calculated.provisional
    assert (
        calculated.risk_level == RiskLevel.CRITICAL
        and calculated.recommended_action == "Immediate NGO review"
    )


@pytest.mark.parametrize("number,expected", [(0, RiskLevel.LOW), (100, RiskLevel.CRITICAL)])
def test_mandatory_02_03_extreme_components(number, expected):
    scores = dict.fromkeys(("temperature", "shortage", "vulnerability", "occupancy"), number)
    result = weighted_risk_score(scores, RiskWeights())
    assert result == number and classify_score(result, RiskThresholds()) == expected


@pytest.mark.parametrize(
    "number,expected",
    [
        (29.99, "LOW"),
        (30, "MODERATE"),
        (59.99, "MODERATE"),
        (60, "HIGH"),
        (79.99, "HIGH"),
        (80, "CRITICAL"),
        (100, "CRITICAL"),
    ],
)
def test_mandatory_04_exact_classification_boundaries(number, expected):
    assert classify_score(number, RiskThresholds()).name == expected


def test_mandatory_05_shortage_100_20_30():
    score, rows, issues = resource_shortages(
        Shelter.model_validate(synthetic_shelter()),
        {ResourceType.BLANKET: 30},
        RiskConfig(),
    )
    assert score == 50 and not issues
    assert rows[0].physical_shortage == 80 and rows[0].net_unmet_demand == 50
    assert rows[0].shortage_ratio == 0.5 and rows[0].shortage_score == 50


def test_mandatory_06_overcapacity_120_percent():
    result = assessment(
        synthetic_shelter(
            people=120, currentOccupancy=120, vulnerablePopulation=90, maxCapacity=100
        )
    )
    assert occupancy_percentage(120, 100) == 120 and occupancy_score(120, 100) == 100
    assert result.occupancy.occupancy_percentage == 120 and result.occupancy.is_over_capacity
    assert result.occupancy.excess_population == 20 and result.components.occupancy.score == 100


def test_mandatory_07_empty_shelter_is_safe_and_excluded():
    assert vulnerability_score(0, 0) == 0 and occupancy_score(0, 100) == 0
    result = assessment(synthetic_shelter(people=0, currentOccupancy=0, vulnerablePopulation=0))
    assert result.is_empty and not result.eligible_for_ranking and result.manual_review_required
    ranked = rank_assessments([result], RiskConfig())
    assert not ranked.ranked and ranked.excluded[0].reason == "EMPTY_SHELTER"
    assert "confirm occupancy" in result.explanation


def test_mandatory_08_missing_weather_is_incomplete_manual_review():
    result = assessment(weather=None)
    assert result.risk_score is None and result.classification is None and result.risk_level is None
    assert result.manual_review_required and not result.eligible_for_ranking
    assert result.components.temperature.score is None
    assert result.data_quality.state == DataQualityState.PARTIAL
    rank = rank_assessments([result], RiskConfig())
    assert not rank.ranked and len(rank.manual_review) == 1


def test_mandatory_09_decreasing_temperature_never_decreases_severity():
    results = [temperature_score(t, TemperatureBoundaries()) for t in range(40, -41, -1)]
    assert results == sorted(results) and all(0 <= value <= 100 for value in results)


def test_mandatory_10_increasing_inventory_never_increases_shortage():
    scores = []
    for available in range(151):
        shelter = synthetic_shelter(received=available)
        shelter["requirements"][0]["availableQuantity"] = available
        score, _, _ = resource_shortages(
            Shelter.model_validate(shelter), {ResourceType.BLANKET: 30}, RiskConfig()
        )
        scores.append(score)
    assert scores == sorted(scores, reverse=True) and scores[-1] == 0


def test_mandatory_11_increasing_vulnerability_never_reduces_score():
    scores = [vulnerability_score(100, population) for population in range(101)]
    assert scores == sorted(scores) and scores[0] == 0 and scores[-1] == 100


def test_mandatory_12_deterministic_scores_explanations_and_ranking():
    first = assessment()
    second = assessment(calculated_at=FIXTURE_TIME + timedelta(seconds=1))
    assert first.model_dump(exclude={"calculated_at"}) == second.model_dump(
        exclude={"calculated_at"}
    )
    rank_a = rank_assessments([first], RiskConfig())
    rank_b = rank_assessments([second], RiskConfig())
    assert rank_a.ranked[0].ranking_explanation == rank_b.ranked[0].ranking_explanation


@pytest.mark.parametrize(
    "temperature,expected", [(20, 0), (-5, 100), (7.5, 50), (-20, 100), (30, 0)]
)
def test_temperature_linear_interpolation(temperature, expected):
    assert temperature_score(temperature, TemperatureBoundaries()) == expected


@pytest.mark.parametrize(
    "value,display,level",
    [
        (29.995, 30, "MODERATE"),
        (59.995, 60, "HIGH"),
        (79.995, 80, "CRITICAL"),
        (29.994, 29.99, "LOW"),
        (-1, -1, "LOW"),
        (101, 101, "CRITICAL"),
    ],
)
def test_half_up_display_classification_and_clamping(value, display, level):
    assert displayed(value) == display
    assert classify_score(value, RiskThresholds()).name == level
    assert 0 <= clamp_score(value) <= 100


@pytest.mark.parametrize("invalid", [float("nan"), float("inf"), -float("inf"), True])
def test_nonfinite_or_boolean_math_rejected(invalid):
    with pytest.raises(ValueError):
        temperature_score(invalid, TemperatureBoundaries())


@pytest.mark.parametrize(
    "occupancy,vulnerable", [(-1, 0), (1, 2), (1.5, 0), (True, 0), (0, -1), (1, True), (2**53, 0)]
)
def test_invalid_population_math_rejected(occupancy, vulnerable):
    with pytest.raises(ValueError):
        vulnerability_score(occupancy, vulnerable)


@pytest.mark.parametrize("capacity", [0, -1, 1.5, True])
def test_invalid_capacity_math_rejected(capacity):
    with pytest.raises(ValueError):
        occupancy_score(10, capacity)


def test_surplus_one_resource_never_cancels_another_resource_shortage():
    shelter = synthetic_shelter(received=150)
    shelter["requirements"][0]["availableQuantity"] = 150
    shelter["requirements"][1]["requiredQuantity"] = 100
    model = Shelter.model_validate(shelter)
    score, rows, _ = resource_shortages(model, {}, RiskConfig())
    assert score == 50 and rows[0].shortage_score == 0 and rows[1].shortage_score == 100
    assert rows[0].normalized_weight == rows[1].normalized_weight == 0.5
    custom = RiskConfig(resource_weights={"BLANKET": 3, "JACKET": 1})
    assert resource_shortages(model, {}, custom)[0] == 25


def test_zero_requirements_are_different_from_missing_requirements():
    complete = synthetic_shelter(needed=0, received=0)
    complete["requirements"][0]["requiredQuantity"] = 0
    complete["requirements"][0]["availableQuantity"] = 0
    score, rows, _ = resource_shortages(Shelter.model_validate(complete), None, RiskConfig())
    assert score == 0 and all(row.net_unmet_demand == 0 for row in rows)
    assert all(row.confirmed_incoming_quantity is None for row in rows)
    del complete["requirements"]
    incomplete = assessment(complete)
    assert incomplete.components.shortage.score is None and incomplete.risk_score is None
    assert incomplete.resource_shortages[0].requirement_source == "LEGACY_BLANKET_ALIASES"
    assert sum(row.requirement_source == "MISSING" for row in incomplete.resource_shortages) == 5


def test_missing_incoming_is_not_silently_zero_but_explicit_summary_can_be_used():
    shelter = synthetic_shelter()
    result = assessment(shelter, incoming=None)
    assert result.risk_score is None
    shelter["requirements"][0]["confirmedIncomingQuantity"] = 30
    result = assessment(shelter, incoming=None)
    assert result.resource_shortages[0].net_unmet_demand == 50
    assert result.resource_shortages[0].incoming_source == "BACKEND_SUMMARY"


@pytest.mark.parametrize(
    "field,value,code",
    [
        ("confirmedIncomingQuantity", 10, "INCOMING_SUMMARY_MISMATCH"),
        ("physicalShortage", 1, "PHYSICAL_SHORTAGE_MISMATCH"),
        ("netUnmetDemand", 1, "NET_DEMAND_MISMATCH"),
    ],
)
def test_inconsistent_backend_summaries_require_review(field, value, code):
    shelter = synthetic_shelter()
    shelter["requirements"][0][field] = value
    result = assessment(shelter)
    assert result.risk_score is None
    assert code in {issue.code for issue in result.data_quality.issues}


def test_overflowing_incoming_totals_are_not_serialized_as_unsafe_integers():
    result = assessment(incoming={ResourceType.BLANKET: 2**53})
    assert (
        result.risk_score is None
        and result.resource_shortages[0].confirmed_incoming_quantity is None
    )
    assert "INCOMING_TOTAL_OVERFLOW" in result.resource_shortages[0].issues


def test_no_applicable_resource_weight_is_incomplete():
    config = RiskConfig(resource_weights={"BLANKET": 0, "JACKET": 1})
    result = assessment(config=config)
    assert result.risk_score is None
    assert "NO_APPLICABLE_RESOURCE_WEIGHT" in {issue.code for issue in result.data_quality.issues}


def test_weather_apparent_preferred_and_complete_air_temperature_fallback():
    result = assessment()
    assert result.temperature_used == -2.5 and result.components.temperature.score == 90
    assert result.temperature_measurement_type == "MINIMUM_FORECAST_APPARENT"
    weather = weather_for_math()
    weather.minimum_apparent_temperature = None
    weather.coverage.metrics["apparentTemperature"].complete = False
    weather.coverage.complete = False
    result = assessment(weather=weather)
    assert (
        result.temperature_used == 0
        and result.temperature_measurement_type == "MINIMUM_FORECAST_AIR"
    )
    assert (
        result.components.temperature.score == 80
        and result.manual_review_required
        and result.provisional
    )
    assert "APPARENT_TEMPERATURE_FALLBACK" in {issue.code for issue in result.data_quality.issues}


@pytest.mark.parametrize(
    "case", ["both_missing", "missing_coverage", "wrong_hours", "wrong_end", "incomplete_metrics"]
)
def test_missing_or_mismatched_forecast_never_uses_current_or_shelter_temperature(case):
    weather = weather_for_math()
    if case == "both_missing":
        weather.minimum_apparent_temperature = weather.minimum_temperature = None
    elif case == "missing_coverage":
        weather.coverage = None
    elif case == "wrong_hours":
        weather.forecast_hours = 48
    elif case == "wrong_end":
        weather.window_end += timedelta(hours=1)
    elif case == "incomplete_metrics":
        weather.coverage.metrics["apparentTemperature"].complete = False
        weather.coverage.metrics["temperature"].complete = False
    result = assessment(weather=weather)
    assert result.temperature_used is None and result.risk_score is None
    assert result.components.temperature.score is None and result.manual_review_required


def test_stale_weather_remains_provisional_with_age_and_review():
    weather = weather_for_math()
    weather.is_stale, weather.is_cached = True, True
    weather.cache_age_seconds, weather.observation_age_seconds = 1900, 2000
    weather.fallback_reason = "WEATHER_TIMEOUT"
    result = assessment(weather=weather)
    assert result.risk_score == 83.5 and result.data_quality.state == DataQualityState.STALE
    assert (
        result.provisional
        and result.manual_review_required
        and result.weather.observation_age_seconds == 2000
    )
    rank = rank_assessments([result], RiskConfig())
    assert len(rank.ranked) == 1 and "Provisional" in rank.ranked[0].ranking_explanation


def test_synthetic_results_are_labelled_and_never_operationally_ranked():
    result = assessment(weather=weather_for_math(synthetic=True))
    assert result.risk_score == 83.5 and result.data_quality.state == DataQualityState.PARTIAL
    assert result.manual_review_required and result.provisional and not result.eligible_for_ranking
    assert "Synthetic demonstration" in result.explanation
    rank = rank_assessments([result], RiskConfig())
    assert not rank.ranked and rank.manual_review[0].shelter_id == result.shelter_id


def test_missing_all_required_components_is_insufficient_not_low():
    shelter = synthetic_shelter(maxCapacity=None, vulnerablePopulation=None)
    del shelter["requirements"]
    result = assessment(shelter, weather=None, incoming=None)
    assert result.data_quality.state == DataQualityState.INSUFFICIENT_DATA
    assert result.risk_score is None and result.classification is None


def test_zero_component_weight_does_not_hide_missing_required_input():
    config = RiskConfig(
        weights={"temperature": 0, "shortage": 0.7, "vulnerability": 0.2, "occupancy": 0.1}
    )
    result = assessment(weather=None, config=config)
    assert result.risk_score is None and result.components.temperature.weight == 0


def test_primary_factors_and_explanation_use_calculated_contributions():
    result = assessment()
    assert [factor.component for factor in result.primary_risk_factors] == [
        "temperature",
        "shortage",
        "vulnerability",
        "occupancy",
    ]
    assert [factor.weighted_contribution for factor in result.primary_risk_factors] == [
        31.5,
        28,
        15,
        9,
    ]
    assert "83.50/100" in result.explanation and "31.50 points" in result.explanation
    assert result.components.shortage.explanation.startswith("BLANKET net unmet 80/100")


def test_ranking_score_shortage_vulnerability_and_identifier_ties():
    base = assessment()

    def item(identifier, score, shortage, vulnerable):
        result = base.model_copy(deep=True)
        result.shelter_id, result.risk_score = identifier, score
        result.components.shortage.score, result.components.vulnerability.score = (
            shortage,
            vulnerable,
        )
        return result

    inputs = [
        item("SH-Z", 80, 80, 70),
        item("SH-A", 80, 80, 70),
        item("SH-V", 80, 80, 60),
        item("SH-S", 80, 70, 90),
        item("SH-H", 90, 0, 0),
    ]
    rank = rank_assessments(inputs, RiskConfig())
    assert [entry.assessment.shelter_id for entry in rank.ranked] == [
        "SH-H",
        "SH-A",
        "SH-Z",
        "SH-V",
        "SH-S",
    ]
    assert [entry.position for entry in rank.ranked] == [1, 2, 3, 4, 5]
    assert all("shelter ID ascending" in entry.ranking_explanation for entry in rank.ranked)


def test_inactive_shelters_are_scored_but_excluded():
    result = assessment(synthetic_shelter(status="INACTIVE"))
    assert result.risk_score == 83.5 and not result.eligible_for_ranking
    ranking = rank_assessments([result], RiskConfig())
    assert not ranking.ranked and ranking.excluded[0].reason == "INACTIVE_SHELTER"


@pytest.mark.parametrize(
    "level,action",
    [
        (RiskLevel.LOW, "Normal monitoring"),
        (RiskLevel.MODERATE, "Prepare resources"),
        (RiskLevel.HIGH, "Prioritized NGO review"),
        (RiskLevel.CRITICAL, "Immediate NGO review"),
    ],
)
def test_recommended_actions(level, action):
    from app.utils.risk_explanations import ACTIONS

    assert ACTIONS[level] == action


@pytest.mark.parametrize(
    "changes",
    [
        {"weights": {"temperature": -0.1}},
        {"weights": {"temperature": 0.5}},
        {"weights": {"temperature": float("nan")}},
        {"weights": {"temperature": float("inf")}},
        {"weights": {"temperature": True}},
        {"temperature": {"warmBoundary": -5, "coldBoundary": -5}},
        {"temperature": {"warmBoundary": -10, "coldBoundary": -5}},
        {"thresholds": {"moderate": 60, "high": 60}},
        {"thresholds": {"moderate": 0}},
        {"thresholds": {"critical": 101}},
        {"thresholds": {"high": float("nan")}},
        {"resourceWeights": dict.fromkeys([r.value for r in ResourceType], 0)},
        {"resourceWeights": {"BLANKET": -1}},
        {"resourceWeights": {"OTHER": float("inf")}},
        {"algorithmVersion": "caller-version"},
        {"unknown": "SECRET"},
    ],
)
def test_invalid_risk_configuration(changes):
    with pytest.raises(ValidationError):
        RiskConfig.model_validate(changes)


def test_weight_tolerance_clamp_and_immutable_config():
    weights = RiskWeights(occupancy=0.1000000005)
    assert weighted_risk_score(dict.fromkeys(weights.as_mapping(), 100), weights) == 100
    with pytest.raises(ValidationError):
        RiskWeights(occupancy=0.100000002)
    config = RiskConfig()
    with pytest.raises(ValidationError):
        config.weights.temperature = 0.5
    with pytest.raises(ValidationError):
        config.thresholds.high = 10
    assert config.weights.temperature == 0.35


def test_custom_boundaries_thresholds_weights_and_zero_factor_explanation():
    config = RiskConfig(
        weights={"temperature": 0, "shortage": 0.7, "vulnerability": 0.2, "occupancy": 0.1},
        temperature={"warmBoundary": 10, "coldBoundary": -10},
        thresholds={"moderate": 20, "high": 40, "critical": 70},
    )
    result = assessment(config=config)
    assert result.risk_score == 80 and result.classification == "CRITICAL"
    assert all(factor.component != "temperature" for factor in result.primary_risk_factors)
