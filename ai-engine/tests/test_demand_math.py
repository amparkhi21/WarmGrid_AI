"""Fifteen mandatory demand scenarios and pure deterministic planning edge cases."""

import copy
from datetime import timedelta

import pytest
from pydantic import ValidationError

from app.algorithms.demand_estimation import (
    aggregate_resources,
    ceiling_quantity,
    classification,
    estimate_demand,
    net_demand,
    physical_shortage,
    severity,
)
from app.algorithms.risk_scoring import assess_shelter
from app.core.config import Settings
from app.core.demand_config import DemandConfig, DemandSeverityThresholds
from app.core.risk_config import RiskConfig
from app.schemas.common import MAX_SAFE_INTEGER
from app.schemas.demand import SingleDemandRequest
from app.schemas.weather import ProviderWeather
from app.services.weather_cache import CacheEntry
from app.utils.weather_analysis import analyze_weather
from scripts.demand_fixture import synthetic_demand_request, synthetic_projection
from scripts.risk_fixture import synthetic_risk_weather
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock


def demand_body(required=100, available=40, incoming=20, people=100, hours=0, projected=None):
    body = synthetic_demand_request(hours)
    shelter = body["shelter"]
    shelter.update(
        needed=required,
        received=available,
        people=people,
        currentOccupancy=people,
        vulnerablePopulation=min(75, people),
    )
    shelter["requirements"][0].update(requiredQuantity=required, availableQuantity=available)
    if incoming == 0:
        body["confirmedIncoming"] = []
    else:
        body["confirmedIncoming"][0]["quantity"] = incoming
    if projected is not None:
        body["projection"] = synthetic_projection(
            hours,
            currentOccupancy=people,
            projectedOccupancy=projected,
            expectedArrivals=max(0, projected - people),
            expectedDepartures=max(0, people - projected),
        )
    return body


def buffer_config(**changes):
    buffer = {"enabled": True, "ratio": 0.1, "coldThresholdC": 0}
    buffer.update(changes)
    return DemandConfig.model_validate(
        {"policies": [{"resourceType": "BLANKET", "perPerson": 1, "weatherBuffer": buffer}]}
    )


def demand_weather(hours=24, synthetic=True):
    entry = CacheEntry(
        ProviderWeather.model_validate(synthetic_risk_weather()), FIXTURE_TIME, 0, synthetic
    )
    return analyze_weather(
        entry, 28.6139, 77.209, hours, Settings(_env_file=None), SyntheticClock()
    )


def calculate(body=None, config=None, weather=None):
    request = SingleDemandRequest.model_validate(body or demand_body())
    totals = None
    if request.confirmed_incoming is not None:
        totals = {}
        for item in request.confirmed_incoming:
            if not item.excluded_from_incoming:
                totals[item.resource_type] = totals.get(item.resource_type, 0) + item.quantity
    risk = assess_shelter(
        request.shelter,
        totals,
        weather,
        RiskConfig(),
        48 if request.forecast_hours == 48 else 24,
        FIXTURE_TIME,
    )
    config = config or DemandConfig.model_validate(
        {"policies": [{"resourceType": "BLANKET", "perPerson": 1}]}
    )
    return estimate_demand(
        request.shelter,
        request.plan(),
        request.confirmed_incoming,
        risk,
        config,
        request.forecast_hours,
        request.as_of,
        FIXTURE_TIME,
    )


def test_mandatory_01_basic_shortage():
    result = calculate().resources[0]
    assert physical_shortage(100, 40) == result.physical_shortage == 60
    assert net_demand(100, 40, 20) == result.current_net_demand == 40
    assert result.confirmed_incoming == 20 and result.classification == "CURRENT_SHORTAGE"


def test_mandatory_02_surplus():
    row = calculate(demand_body(available=150, incoming=0)).resources[0]
    assert row.current_net_demand == 0 and row.surplus_quantity == 50
    assert row.classification == "NO_SHORTAGE"


def test_mandatory_03_incoming_covers_shortage():
    assert calculate(demand_body(available=50, incoming=50)).resources[0].current_net_demand == 0


def test_mandatory_04_excess_incoming_does_not_create_inventory_or_surplus():
    row = calculate(demand_body(incoming=100)).resources[0]
    assert row.current_net_demand == 0 and row.surplus_quantity == 0
    assert row.available_quantity == row.projected_available == 40


def test_mandatory_05_occupancy_growth():
    result = calculate(demand_body(hours=24, projected=120))
    row = result.resources[0]
    assert result.current_occupancy == 100 and result.projected_occupancy == 120
    assert row.current_net_demand == 40 and row.projected_required == 120
    assert row.projected_net_demand == 60 and row.additional_projected_demand == 20
    assert result.projection_source == "EXPLICIT_INPUT" and result.data_quality.state == "PROJECTED"
    assert row.requirement_projection_source == "PER_PERSON_POLICY"


def test_mandatory_06_zero_occupancy_preserves_explicit_requirements():
    result = calculate(demand_body(required=20, available=5, incoming=0, people=0, hours=24))
    assert result.projected_occupancy == 0 and result.resources[0].projected_required == 20
    assert result.resources[0].current_net_demand == result.resources[0].projected_net_demand == 15
    assert result.manual_review_required


def test_mandatory_07_resources_independent_no_surplus_offset():
    body = demand_body(available=150, incoming=0)
    body["shelter"]["requirements"][1].update(requiredQuantity=40, availableQuantity=10)
    body["shelter"]["requirements"][2].update(requiredQuantity=20, availableQuantity=5)
    rows = calculate(body).resources
    assert [row.current_net_demand for row in rows[:3]] == [0, 30, 15]
    assert rows[0].surplus_quantity == 50


def test_mandatory_08_overcapacity_not_truncated():
    result = calculate(demand_body(people=130, hours=24))
    assert result.current_occupancy == result.projected_occupancy == 130
    assert result.is_over_capacity and result.resources[0].projected_required == 130


def test_mandatory_09_late_delivery_excluded():
    body = demand_body(hours=24, projected=120)
    body["confirmedIncoming"][0]["expectedArrivalAt"] = (
        FIXTURE_TIME + timedelta(hours=36)
    ).isoformat()
    row = calculate(body).resources[0]
    assert row.current_net_demand == 40 and row.eligible_incoming_quantity == 0
    assert row.projected_net_demand == 80 and row.incoming_timing.late_arrival_quantity == 20


def test_mandatory_10_unknown_arrival_conservative():
    body = demand_body(hours=24, projected=120)
    del body["confirmedIncoming"][0]["expectedArrivalAt"]
    result = calculate(body)
    row = result.resources[0]
    assert row.incoming_timing.unknown_arrival_quantity == 20 and row.incoming_timing.conservative
    assert row.eligible_incoming_quantity == 0 and row.projected_net_demand == 80
    assert result.data_quality.state == "PARTIAL" and result.manual_review_required


def test_mandatory_11_missing_weather_preserves_current_and_base_forecast():
    result = calculate(demand_body(hours=24, projected=120), config=buffer_config())
    row = result.resources[0]
    assert row.current_net_demand == 40 and row.projected_net_demand == 60
    assert row.weather_buffer_status == "UNAVAILABLE" and row.weather_adjusted_net_demand is None
    assert result.risk_context.risk_score is None


def test_mandatory_12_no_projection_is_labelled_baseline():
    result = calculate(demand_body(hours=24))
    assert result.projected_occupancy == 100 and result.projection_source == "BASELINE_SCENARIO"
    assert result.resources[0].projected_net_demand == 40
    assert result.data_quality.state == "BASELINE_SCENARIO"
    assert any("not a trend" in item for item in result.data_quality.assumptions)


def test_mandatory_13_fractional_policy_ceiling():
    config = DemandConfig.model_validate(
        {"policies": [{"resourceType": "BLANKET", "perPerson": 0.5}]}
    )
    row = calculate(
        demand_body(required=1, available=0, incoming=0, people=3, hours=24), config
    ).resources[0]
    assert ceiling_quantity(3, 0.5) == row.projected_required == 2


def test_mandatory_14_inventory_monotonicity():
    values = [
        calculate(demand_body(available=available, hours=24, projected=120)).resources[0]
        for available in range(151)
    ]
    assert [row.current_net_demand for row in values] == sorted(
        [row.current_net_demand for row in values], reverse=True
    )
    assert [row.projected_net_demand for row in values] == sorted(
        [row.projected_net_demand for row in values], reverse=True
    )


def test_mandatory_15_resource_aggregation_keeps_units_separate():
    first = calculate()
    body = demand_body(available=60)
    body["shelter"]["requirements"][1].update(requiredQuantity=10, availableQuantity=0)
    second = calculate(body)
    second.shelter_id = "SH-102"
    totals = aggregate_resources([first, second])
    assert totals[0].current_net_demand == 60
    assert totals[1].current_net_demand == 10 and totals[2].current_net_demand == 0


@pytest.mark.parametrize("delta,expected", [(0, 20), (24, 20), (36, 0), (-1, 0)])
def test_exact_incoming_cutoffs_and_overdue(delta, expected):
    body = demand_body(hours=24)
    body["confirmedIncoming"][0]["expectedArrivalAt"] = (
        FIXTURE_TIME + timedelta(hours=delta)
    ).isoformat()
    row = calculate(body).resources[0]
    assert row.eligible_incoming_quantity == expected
    if delta < 0:
        assert row.incoming_timing.overdue_quantity == 20


@pytest.mark.parametrize("status", ["DELIVERED", "Delivered", "CANCELLED", "RETURNED", "credited"])
def test_terminal_or_credited_shipments_never_count_twice(status):
    body = demand_body(available=60, hours=24)
    if status == "credited":
        body["confirmedIncoming"][0]["alreadyIncludedInAvailable"] = True
    else:
        body["confirmedIncoming"][0]["deliveryStatus"] = status
    row = calculate(body).resources[0]
    assert row.confirmed_incoming == row.eligible_incoming_quantity == 0
    assert row.current_net_demand == row.projected_net_demand == 40
    assert row.incoming_timing.excluded_quantity == 20


def test_explicit_summary_is_not_added_again_and_unknown_timing_stays_uncertain():
    body = demand_body(hours=24)
    body["shelter"]["requirements"][0]["confirmedIncomingQuantity"] = 20
    assert calculate(body).resources[0].current_net_demand == 40
    del body["confirmedIncoming"]
    row = calculate(body).resources[0]
    assert row.current_net_demand == 40 and row.projected_net_demand == 60
    assert row.incoming_timing.unknown_arrival_quantity == 20
    body["shelter"]["requirements"][0].pop("confirmedIncomingQuantity")
    row = calculate(body).resources[0]
    assert row.current_net_demand is None and row.projected_net_demand == 60
    assert row.additional_projected_demand is None and row.classification == "INSUFFICIENT_DATA"


def test_verified_requirements_never_shrink_from_policy_or_departures():
    row = calculate(demand_body(hours=24, projected=50)).resources[0]
    assert row.policy_suggested_required == 50 and row.projected_required == 100


def test_authorized_update_can_replace_requirement_but_input_is_not_mutated():
    body = demand_body(hours=24, projected=120)
    body["futureRequirements"] = [
        {
            "resourceType": "BLANKET",
            "requiredQuantity": 50,
            "effectiveAt": (FIXTURE_TIME + timedelta(hours=12)).isoformat(),
            "authorizationReference": "AUTH-1",
            "source": "TRUSTED_NGO_PLAN",
        }
    ]
    before = copy.deepcopy(body)
    row = calculate(body).resources[0]
    assert row.current_required == 100 and row.projected_required == 50
    assert row.current_net_demand == 40 and row.projected_net_demand == 0
    assert row.classification == "CURRENT_SHORTAGE" and row.authorization_reference == "AUTH-1"
    assert body == before


def test_default_policies_do_not_assume_every_person_needs_every_resource():
    config = DemandConfig()
    result = calculate(demand_body(hours=24, projected=120), config)
    assert result.resources[0].projected_required == 100
    assert all(row.projected_required == 0 for row in result.resources[1:])
    assert all(
        row.per_person_policy is None and row.weather_buffer_quantity == 0
        for row in result.resources
    )
    assert result.data_quality.state == "PARTIAL"


def test_missing_resource_is_unknown_not_zero_and_summary_totals_stay_incomplete():
    body = demand_body()
    body["shelter"]["requirements"].pop(1)
    result = calculate(body)
    assert result.resources[1].current_net_demand is None
    assert result.classification == "INSUFFICIENT_DATA"
    total = aggregate_resources([calculate(), result])[1]
    assert total.current_net_demand is None and total.known_current_net_demand_subtotal == 0
    assert total.missing_current_shelters == ["SH-101"]
    assert aggregate_resources([result])[1].known_current_net_demand_subtotal is None


def test_missing_all_resources_yields_insufficient_data():
    body = demand_body()
    body["shelter"]["requirements"] = []
    # Legacy blanket aliases remain known, but absent incoming makes its net unknown.
    body.pop("confirmedIncoming")
    result = calculate(body)
    assert result.data_quality.state == "INSUFFICIENT_DATA"


def test_per_resource_summary_overflow_is_explicit():
    result = calculate(demand_body(required=MAX_SAFE_INTEGER, available=0, incoming=0))
    total = aggregate_resources([result, result])[0]
    assert total.current_net_demand is None
    assert total.issues == ["AGGREGATE_QUANTITY_OVERFLOW"]


def test_projected_policy_overflow_preserves_current_math():
    body = demand_body(hours=24, projected=MAX_SAFE_INTEGER)
    config = DemandConfig.model_validate(
        {"policies": [{"resourceType": "BLANKET", "perPerson": 1000}]}
    )
    row = calculate(body, config).resources[0]
    assert row.current_net_demand == 40 and row.projected_required is None
    assert (
        row.classification == "INSUFFICIENT_DATA" and "PROJECTED_REQUIREMENT_OVERFLOW" in row.issues
    )


def test_weather_buffer_is_separate_ceiling_rounded_and_never_changes_verified_requirement():
    result = calculate(demand_body(hours=24, projected=120), buffer_config(), demand_weather())
    row = result.resources[0]
    assert row.current_required == 100 and row.projected_required == 120
    assert row.weather_buffer_quantity == 12 and row.weather_adjusted_required == 132
    assert row.projected_net_demand == 60 and row.weather_adjusted_net_demand == 72
    assert row.weather_buffer_provisional and row.weather_triggers == ["COLD"]
    assert result.data_quality.state == "PARTIAL"


@pytest.mark.parametrize("trigger", ["wind", "drop", "none", "missing", "reference", "zero"])
def test_weather_buffer_trigger_logic(trigger):
    weather = demand_weather()
    kwargs = {"coldThresholdC": None}
    if trigger == "wind":
        kwargs["windThresholdKph"] = 1
    elif trigger == "drop":
        kwargs["dropThresholdC"] = 1
    elif trigger == "none":
        kwargs["coldThresholdC"] = -100
    elif trigger == "missing":
        kwargs["windThresholdKph"] = 1
        weather.maximum_wind_speed = None
    elif trigger == "reference":
        kwargs["coldThresholdC"] = 0
        weather.analyzed_at -= timedelta(hours=2)
    elif trigger == "zero":
        kwargs.update(coldThresholdC=0, ratio=0)
    row = calculate(demand_body(hours=24), buffer_config(**kwargs), weather).resources[0]
    expected = {
        "wind": "APPLIED",
        "drop": "APPLIED",
        "none": "NOT_TRIGGERED",
        "missing": "UNAVAILABLE",
        "reference": "UNAVAILABLE",
        "zero": "DISABLED",
    }
    assert row.weather_buffer_status == expected[trigger]


def test_weather_buffer_missing_input_and_overflow_are_reported():
    body = demand_body(hours=24)
    body["shelter"]["requirements"].pop(1)
    config = DemandConfig.model_validate(
        {"policies": [{"resourceType": "JACKET", "weatherBuffer": {"enabled": True, "ratio": 0.1}}]}
    )
    row = calculate(body, config, demand_weather()).resources[1]
    assert (
        row.weather_buffer_status == "UNAVAILABLE" and "WEATHER_BUFFER_INPUT_MISSING" in row.issues
    )
    row = calculate(
        demand_body(required=MAX_SAFE_INTEGER, available=0, incoming=0, hours=24),
        buffer_config(),
        demand_weather(),
    ).resources[0]
    assert row.projected_required == MAX_SAFE_INTEGER
    assert (
        row.weather_buffer_status == "UNAVAILABLE"
        and "WEATHER_BUFFER_QUANTITY_OVERFLOW" in row.issues
    )


def test_risk_score_does_not_multiply_resource_requirements():
    body = demand_body(hours=24, projected=120)
    weather = demand_weather()
    first = calculate(body, weather=weather)
    weather.minimum_apparent_temperature = -100
    second = calculate(body, weather=weather)
    assert first.risk_context.risk_score != second.risk_context.risk_score
    assert first.resources[0].projected_required == second.resources[0].projected_required == 120


@pytest.mark.parametrize(
    "current,projected,hours,expected",
    [
        (0, 0, 24, "NO_SHORTAGE"),
        (1, 0, 24, "CURRENT_SHORTAGE"),
        (0, 1, 24, "PROJECTED_SHORTAGE"),
        (1, 1, 24, "CURRENT_AND_PROJECTED_SHORTAGE"),
        (None, 0, 24, "INSUFFICIENT_DATA"),
        (1, None, 24, "INSUFFICIENT_DATA"),
    ],
)
def test_demand_classifications(current, projected, hours, expected):
    assert classification(current, projected, hours) == expected


@pytest.mark.parametrize(
    "net,expected", [(0, "NONE"), (1, "LOW"), (25, "MODERATE"), (50, "HIGH"), (80, "CRITICAL")]
)
def test_configurable_shortage_severity(net, expected):
    assert severity(100, net, DemandSeverityThresholds()) == expected


@pytest.mark.parametrize("invalid", [-1, 0.5, True, MAX_SAFE_INTEGER + 1])
def test_invalid_quantities_rejected_by_pure_functions(invalid):
    with pytest.raises(ValueError):
        physical_shortage(invalid, 0)


@pytest.mark.parametrize("invalid", [-1, float("nan"), float("inf"), True])
def test_invalid_planning_rate(invalid):
    with pytest.raises(ValueError):
        ceiling_quantity(10, invalid)


@pytest.mark.parametrize(
    "changes",
    [
        {"policies": [{"resourceType": "FOOD"}]},
        {"policies": [{"resourceType": "BLANKET"}] * 2},
        {"policies": [{"resourceType": "BLANKET", "perPerson": -1}]},
        {"policies": [{"resourceType": "BLANKET", "perPerson": float("nan")}]},
        {"policies": [{"resourceType": "BLANKET", "perPerson": True}]},
        {"policies": [{"resourceType": "BLANKET", "weatherBuffer": {"enabled": "yes"}}]},
        {"policies": [{"resourceType": "BLANKET", "weatherBuffer": {"ratio": -0.1}}]},
        {
            "policies": [
                {
                    "resourceType": "BLANKET",
                    "weatherBuffer": {"enabled": True, "ratio": 0.1, "coldThresholdC": None},
                }
            ]
        },
        {"severity": {"moderate": 0.5, "high": 0.5}},
        {"severity": {"critical": 1.1}},
        {"weatherReferenceToleranceSeconds": 0},
        {"algorithmVersion": "request-version"},
    ],
)
def test_invalid_demand_configuration(changes):
    with pytest.raises(ValidationError):
        DemandConfig.model_validate(changes)


def test_configuration_is_frozen_and_explanations_deterministic():
    config = buffer_config()
    with pytest.raises(ValidationError):
        config.policies[0].per_person = 3
    body = demand_body(hours=24, projected=120)
    assert calculate(body).model_dump() == calculate(body).model_dump()
    text = calculate(body).resources[0].explanation
    assert "net demand 40" in text and "net demand 60" in text and "additional 20" in text
