"""API/service integration, source weather capture, isolation and validation boundaries."""

import copy
import json
from datetime import timedelta

import boto3
import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, load_settings
from app.main import create_app
from scripts.simulation_fixture import demo_compare, scenario, simulation_baseline
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock, synthetic_payload


def simulation_app(*, transport=None, simulation=None, demand=None, clock=None):
    return create_app(
        Settings(
            _env_file=None,
            weather_enabled=transport is not None,
            weather_max_retries=0,
            simulation_config=simulation or {},
            demand_config=demand or {},
        ),
        weather_transport=transport,
        weather_clock=clock or SyntheticClock(),
    )


def request_body(definition=None, baseline=None):
    return dict(baseline=baseline or simulation_baseline(), scenario=definition or scenario())


def assert_envelope(response, status=200):
    assert response.status_code == status, response.text
    assert response.headers["x-request-id"] and response.headers["cache-control"] == "no-store"
    return response.json()["data"] if status == 200 else response.json()


def test_run_response_donation_math_risk_unchanged_and_input_preserved():
    body = request_body()
    before = copy.deepcopy(body)
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/run", json=body))
        assert result["simulationOnly"] and result["planningOnly"]
        assert result["baseline"]["resourceMetrics"][0]["recommendedAllocation"] == 150
        assert result["scenario"]["resourceMetrics"][0]["recommendedAllocation"] == 240
        assert result["scenario"]["resourceMetrics"][0]["unusedInventory"] == 10
        assert (
            result["baseline"]["snapshotVersion"]
            == result["scenario"]["snapshotVersion"]
            == result["snapshotVersion"]
        )
        assert (
            result["baseline"]["weatherSnapshotVersion"]
            == result["scenario"]["weatherSnapshotVersion"]
        )
        assert len(result["configurationVersion"]) == 64
        assert result["scenario"]["conservationVerified"]
        assert result["scenario"]["weatherSnapshots"][0]["weather"]["isSynthetic"]
        assert client.post("/api/v1/simulation/run", json=body).json()["data"] == result
    assert body == before


def test_all_four_routes_config_readiness_lifecycle_and_no_service():
    app = simulation_app()
    assert app.state.simulation_service is None
    with TestClient(app) as client:
        config = assert_envelope(client.get("/api/v1/simulation/config"))
        assert (
            len(config["supportedScenarioTypes"]) == 8 and config["simulation"]["maxScenarios"] == 5
        )
        assert config["configuredPerPersonResources"] == []
        assert client.get("/api/v1/ready").json()["data"]["capabilities"]["simulation"] == dict(
            configured=True, implemented=True, operational=True
        )
        result = assert_envelope(client.post("/api/v1/simulation/validate", json=request_body()))
        assert result["valid"] and not result["allocationPipelineExecuted"]
        assert_envelope(client.post("/api/v1/simulation/compare", json=demo_compare()))
        app.state.simulation_service = None
        assert_envelope(client.post("/api/v1/simulation/run", json=request_body()), 503)
    assert app.state.simulation_service is None


def test_validation_does_not_fetch_weather_or_execute_the_calculation_pipeline(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("Validation must not allocate, assess risk, estimate demand or fetch")

    monkeypatch.setattr("app.services.simulation_service.freeze_baseline", forbidden)
    monkeypatch.setattr("app.algorithms.simulation.assess_shelter", forbidden)
    monkeypatch.setattr("app.algorithms.simulation.estimate_demand", forbidden)
    monkeypatch.setattr("app.algorithms.simulation.allocate", forbidden)
    with TestClient(simulation_app(transport=httpx.MockTransport(forbidden))) as client:
        body = request_body()
        body["baseline"].update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
        result = assert_envelope(client.post("/api/v1/simulation/validate", json=body))
    assert result["valid"]


def test_comparison_computes_baseline_once_and_uses_one_provider_capture(monkeypatch):
    calls, frozen_count = [], []
    from app.services import simulation_service as module

    original = module.freeze_baseline

    def tracked(*args, **kwargs):
        frozen_count.append(True)
        return original(*args, **kwargs)

    monkeypatch.setattr(module, "freeze_baseline", tracked)

    def transport(request):
        calls.append(request)
        return httpx.Response(200, json=synthetic_payload())

    body = demo_compare()
    body["baseline"].update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    before = copy.deepcopy(body)
    with TestClient(simulation_app(transport=httpx.MockTransport(transport))) as client:
        result = assert_envelope(client.post("/api/v1/simulation/compare", json=body))
    assert len(frozen_count) == 1 and len(calls) == 1
    assert len(result["scenarios"]) == 5
    assert {r["result"]["weatherSnapshotVersion"] for r in result["scenarios"]} == {
        result["weatherSnapshotVersion"]
    }
    assert body == before


@pytest.mark.parametrize(
    "objective",
    [
        "MINIMIZE_UNMET_DEMAND",
        "IMPROVE_CRITICAL_SHELTER_COVERAGE",
        "IMPROVE_MINIMUM_SHELTER_COVERAGE",
    ],
)
def test_objective_specific_preferences_and_id_ties(objective):
    body = dict(
        baseline=simulation_baseline(),
        scenarios=[scenario(scenario_id="B"), scenario(scenario_id="A")],
        objective=objective,
        objectiveResource="BLANKET",
    )
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/compare", json=body))
    assert result["preference"]["preferredScenarioId"] == "A"
    assert (
        result["preference"]["objective"] == objective and result["preference"]["conditionalOnly"]
    )
    assert [r["definition"]["id"] for r in result["scenarios"]] == ["A", "B"]


def test_invalid_comparison_scenario_retains_valid_results_and_baseline():
    body = dict(
        baseline=simulation_baseline(),
        scenarios=[
            scenario(scenario_id="GOOD"),
            scenario("INVENTORY_REDUCTION", scenario_id="BAD", quantity=151),
        ],
    )
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/compare", json=body))
        invalid = next(r for r in result["scenarios"] if r["definition"]["id"] == "BAD")
        assert invalid["status"] == "INVALID" and invalid["result"] is None
        assert invalid["issues"][0]["code"] == "REDUCTION_EXCEEDS_AVAILABLE"
        assert (
            next(r for r in result["scenarios"] if r["definition"]["id"] == "GOOD")["status"]
            == "COMPLETED"
        )
        assert result["partial"] and result["preference"] is None
        assert_envelope(
            client.post("/api/v1/simulation/run", json=request_body(body["scenarios"][1])), 422
        )


def test_missing_weather_partial_results_do_not_invent_risk_or_zero_requirements():
    body = demo_compare()
    body["baseline"]["weatherSnapshots"] = []
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/compare", json=body))
    assert result["partial"] and result["preference"]["preferredScenarioId"] is None
    assert result["baseline"]["resourceMetrics"][0]["netUnmetDemand"] == 220
    assert result["baseline"]["resourceMetrics"][0]["maximumShelterRiskScore"] is None
    assert result["baseline"]["resourceMetrics"][0]["recommendedAllocation"] == 0


def test_partial_provider_failure_is_preserved_per_shelter():
    def transport(request):
        return (
            httpx.Response(503)
            if float(request.url.params["latitude"]) == 1.0
            else httpx.Response(200, json=synthetic_payload())
        )

    baseline = simulation_baseline((100, 100), (100,))
    baseline["shelters"][1]["lat"] = 1.0
    baseline.update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    with TestClient(simulation_app(transport=httpx.MockTransport(transport))) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/run", json=request_body(baseline=baseline))
        )
    assert any("SH-001" in warning for warning in result["warnings"])
    assert result["scenario"]["resourceMetrics"][0]["recommendedAllocation"] == 100
    assert result["scenario"]["weatherSnapshots"][1]["weather"] is None


def test_fetch_once_with_provider_disabled_is_an_explicit_partial_result():
    body = request_body()
    body["baseline"].update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/run", json=body))
    assert any("WEATHER_DISABLED" in warning for warning in result["warnings"])
    assert result["scenario"]["resourceMetrics"][0]["recommendedAllocation"] == 0


@pytest.mark.parametrize(
    "change,code",
    [
        (scenario(centreId="UNKNOWN"), "UNKNOWN_CENTRE"),
        (scenario(resourceType="JACKET"), "RESOURCE_NOT_SELECTED"),
        (scenario("OCCUPANCY_CHANGE", shelterId="UNKNOWN"), "UNKNOWN_SHELTER"),
        (
            scenario("OCCUPANCY_CHANGE", occupancyChangePercent=-100.0, newVulnerablePopulation=1),
            "INVALID_PROJECTED_POPULATION",
        ),
        (scenario("REQUIREMENT_CHANGE", shelterId="UNKNOWN"), "UNKNOWN_SHELTER"),
        (scenario("REQUIREMENT_CHANGE", resourceType="JACKET"), "RESOURCE_NOT_SELECTED"),
        (scenario("COLLECTION_CENTRE_UNAVAILABLE", centreId="UNKNOWN"), "UNKNOWN_CENTRE"),
        (scenario("DELIVERY_DELAY"), "UNKNOWN_SHIPMENT"),
        (scenario("INVENTORY_REDUCTION", quantity=151), "REDUCTION_EXCEEDS_AVAILABLE"),
    ],
)
def test_semantic_validation_rejects_bad_modifications_without_running_pipeline(change, code):
    body = request_body(change)
    before = copy.deepcopy(body)
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/validate", json=body))
        assert not result["valid"] and code in {r["code"] for r in result["issues"]}
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)
    assert body == before


@pytest.mark.parametrize(
    "changes",
    [
        [scenario()["modifications"][0]] * 2,
        [scenario()["modifications"][0], scenario("INVENTORY_REDUCTION")["modifications"][0]],
        [
            scenario("TEMPERATURE_CHANGE")["modifications"][0],
            scenario("TEMPERATURE_CHANGE", shelterIds=["SH-000"])["modifications"][0],
        ],
        [scenario("OCCUPANCY_CHANGE")["modifications"][0]] * 2,
        [scenario("REQUIREMENT_CHANGE")["modifications"][0]] * 2,
    ],
)
def test_combined_conflicting_changes_are_rejected(changes):
    definition = dict(
        id="CONFLICT",
        name="Conflicting synthetic changes",
        type="COMBINED_SCENARIO",
        modifications=changes,
    )
    with TestClient(simulation_app()) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/validate", json=request_body(definition))
        )
    assert not result["valid"]


@pytest.mark.parametrize(
    "field,value",
    [
        ("quantity", -1),
        ("quantity", 1.5),
        ("quantity", True),
        ("quantity", "100"),
        ("quantity", 2**53),
        ("resourceType", "FOOD"),
        ("centreId", "bad id"),
        ("expression", "__import__('os').system('anything')"),
    ],
)
def test_strict_quantities_resources_and_unknown_expression_fields_are_rejected(field, value):
    body = request_body()
    body["scenario"]["modifications"][0][field] = value
    with TestClient(simulation_app()) as client:
        response = client.post("/api/v1/simulation/run", json=body)
    assert_envelope(response, 422)
    assert "__import__" not in response.text


@pytest.mark.parametrize(
    "target,field,value",
    [
        ("shelters", "organizationId", "OTHER"),
        ("collectionCentres", "organizationId", "OTHER"),
        ("inventory", "organizationId", "OTHER"),
        ("shelters", "lat", None),
        ("collectionCentres", "lng", 181.0),
    ],
)
def test_baseline_scope_and_coordinates(target, field, value):
    body = request_body()
    body["baseline"][target][0][field] = value
    with TestClient(simulation_app()) as client:
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)


@pytest.mark.parametrize(
    "target", ["shelters", "collectionCentres", "inventory", "weatherSnapshots", "resourceTypes"]
)
def test_duplicate_baseline_records(target):
    body = request_body()
    body["baseline"][target].append(copy.deepcopy(body["baseline"][target][0]))
    with TestClient(simulation_app()) as client:
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)


@pytest.mark.parametrize(
    "kind",
    [
        "duplicate_id",
        "six_scenarios",
        "bad_objective",
        "no_objective_resource",
        "unselected_objective",
    ],
)
def test_comparison_structure_and_objective_validation(kind):
    body = demo_compare()
    if kind == "duplicate_id":
        body["scenarios"][1]["id"] = body["scenarios"][0]["id"]
    elif kind == "six_scenarios":
        body["scenarios"].append(scenario(scenario_id="SIXTH"))
    elif kind == "bad_objective":
        body["objective"] = "UNIVERSALLY_BEST"
    elif kind == "no_objective_resource":
        body.pop("objectiveResource")
    else:
        body["objectiveResource"] = "OTHER"
    with TestClient(simulation_app()) as client:
        assert_envelope(client.post("/api/v1/simulation/compare", json=body), 422)


@pytest.mark.parametrize(
    "config",
    [
        dict(maxCollectionCentres=1),
        dict(maxShelters=1),
        dict(maxScenarios=1),
        dict(maxComputePairs=1),
    ],
)
def test_configured_computational_limits(config):
    with TestClient(simulation_app(simulation=config)) as client:
        assert_envelope(client.post("/api/v1/simulation/compare", json=demo_compare()), 422)


def test_explicit_occupancy_and_weather_policies_are_reported_and_applied():
    policy = dict(
        policies=[
            dict(
                resourceType="BLANKET",
                perPerson=1.0,
                weatherBuffer=dict(enabled=True, ratio=0.1, coldThresholdC=0.0),
            )
        ]
    )
    body = request_body(scenario("OCCUPANCY_CHANGE"), simulation_baseline((100,), (200,)))
    with TestClient(simulation_app(demand=policy)) as client:
        config = assert_envelope(client.get("/api/v1/simulation/config"))
        assert (
            config["configuredPerPersonResources"]
            == config["configuredWeatherBufferResources"]
            == ["BLANKET"]
        )
        result = assert_envelope(client.post("/api/v1/simulation/run", json=body))
    assert result["scenario"]["shelterMetrics"][0]["projectedRequired"] == 143
    assert result["scenario"]["shelterMetrics"][0]["verifiedCurrentRequired"] == 100


def test_temperature_buffer_recalculation_is_opt_in_and_uses_frozen_weather():
    policy = dict(
        policies=[
            dict(
                resourceType="BLANKET",
                weatherBuffer=dict(enabled=True, ratio=0.1, coldThresholdC=0.0),
            )
        ]
    )
    baseline = simulation_baseline((100,), (200,))
    baseline["weatherSnapshots"][0]["weather"]["minimumApparentTemperature"] = 2.5
    with TestClient(simulation_app(demand=policy)) as client:
        result = assert_envelope(
            client.post(
                "/api/v1/simulation/run",
                json=request_body(scenario("TEMPERATURE_CHANGE"), baseline),
            )
        )
    assert result["baseline"]["resourceMetrics"][0]["totalRequiredResources"] == 100
    assert result["scenario"]["resourceMetrics"][0]["totalRequiredResources"] == 110


def test_old_source_and_weather_remain_marked_historical_without_redating():
    clock = SyntheticClock()
    clock.advance(7200)
    with TestClient(simulation_app(clock=clock)) as client:
        result = assert_envelope(client.post("/api/v1/simulation/run", json=request_body()))
    assert result["baseline"]["sourceSnapshotStaleAtExecution"]
    assert result["scenario"]["weatherStaleAtExecutionShelterIds"] == ["SH-000", "SH-001", "SH-002"]
    assert result["scenario"]["sourceSnapshot"][
        "snapshotGeneratedAt"
    ] == FIXTURE_TIME.isoformat().replace("+00:00", "Z")
    assert result["scenario"]["manualReviewRequired"]


def test_explicit_stale_or_incomplete_weather_remains_partial():
    for field, value in [("isStale", True), ("coverage", None)]:
        body = request_body()
        body["baseline"]["weatherSnapshots"][0]["weather"][field] = value
        with TestClient(simulation_app()) as client:
            result = assert_envelope(client.post("/api/v1/simulation/run", json=body))
        assert result["scenario"]["allocation"]["manualReview"]
        if field == "coverage":
            assert result["scenario"]["resourceMetrics"][0]["maximumShelterRiskScore"] is None


def test_simulations_do_not_open_database_clients_or_change_allocation_api_eligibility(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("No database or AWS access")

    monkeypatch.setattr(boto3, "client", forbidden)
    monkeypatch.setattr(boto3, "resource", forbidden)
    monkeypatch.setattr(boto3.session.Session, "client", forbidden)
    body = request_body()
    baseline = copy.deepcopy(body["baseline"])
    baseline.pop("weatherSnapshots")
    baseline.pop("weatherMode")
    with TestClient(simulation_app()) as client:
        assert_envelope(client.post("/api/v1/simulation/run", json=body))
        result = assert_envelope(client.post("/api/v1/allocation/batch", json=baseline))
    assert not result["recommendations"]


def test_server_configuration_env_is_validated(monkeypatch):
    monkeypatch.setenv("SIMULATION_CONFIG", '{"maxScenarios":2,"maxCollectionCentres":10}')
    assert load_settings().simulation_config.max_scenarios == 2
    monkeypatch.setenv("SIMULATION_CONFIG", '{"maxScenarios":6}')
    with pytest.raises(RuntimeError, match="simulation_config"):
        load_settings()


@pytest.mark.parametrize("value", [float("nan"), float("inf"), -31.0, 31.0, True, "-5"])
def test_finite_strict_temperature_adjustments(value):
    body = request_body(scenario("TEMPERATURE_CHANGE", temperatureDeltaCelsius=value))
    with TestClient(simulation_app()) as client:
        response = client.post(
            "/api/v1/simulation/run",
            content=json.dumps(body),
            headers={"Content-Type": "application/json"},
        )
    assert_envelope(response, 422)


@pytest.mark.parametrize("condition", ["already_delivered", "no_eta", "earlier"])
def test_delay_requires_active_shipment_and_a_later_known_eta(condition):
    baseline = demo_compare()["baseline"]
    if condition == "already_delivered":
        baseline["confirmedIncoming"][0]["deliveryStatus"] = "DELIVERED"
    elif condition == "no_eta":
        baseline["confirmedIncoming"][0].pop("expectedArrivalAt")
    definition = scenario("DELIVERY_DELAY")
    if condition == "earlier":
        definition["modifications"][0]["newExpectedArrivalAt"] = FIXTURE_TIME.isoformat()
    with TestClient(simulation_app()) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/validate", json=request_body(definition, baseline))
        )
    assert not result["valid"]


@pytest.mark.parametrize(
    "condition",
    [
        "horizon",
        "future_snapshot",
        "reserved_id",
        "wrong_type",
        "too_many_modifications",
        "combined_single",
    ],
)
def test_request_shape_horizon_and_size_limits(condition):
    body = request_body()
    if condition == "horizon":
        body["baseline"]["forecastHours"] = 12
    elif condition == "future_snapshot":
        body["baseline"]["snapshotGeneratedAt"] = (FIXTURE_TIME + timedelta(seconds=31)).isoformat()
    elif condition == "reserved_id":
        body["scenario"]["id"] = "BASELINE"
    elif condition == "wrong_type":
        body["scenario"]["type"] = "OCCUPANCY_CHANGE"
    elif condition == "too_many_modifications":
        body["scenario"].update(
            type="COMBINED_SCENARIO", modifications=body["scenario"]["modifications"] * 21
        )
    else:
        body["scenario"]["type"] = "COMBINED_SCENARIO"
    with TestClient(simulation_app()) as client:
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)


def test_reduction_cannot_fund_donation_or_hide_aggregate_overflow():
    baseline = simulation_baseline((100,), (0, 0))
    changes = [
        scenario(centreId=cid, quantity=2**53 - 1)["modifications"][0]
        for cid in ("CC-000", "CC-001")
    ]
    definition = dict(
        id="OVERFLOW", name="Unsafe aggregate", type="COMBINED_SCENARIO", modifications=changes
    )
    with TestClient(simulation_app()) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/validate", json=request_body(definition, baseline))
        )
    assert not result["valid"] and result["issues"][0]["code"] == "INVALID_COMBINED_RESULT"


def test_missing_bucket_and_single_donation_overflow_are_explicit():
    with TestClient(simulation_app()) as client:
        baseline = simulation_baseline()
        baseline["inventory"] = []
        result = assert_envelope(
            client.post("/api/v1/simulation/validate", json=request_body(baseline=baseline))
        )
        assert result["issues"][0]["code"] == "MISSING_INVENTORY_BUCKET"
        result = assert_envelope(
            client.post(
                "/api/v1/simulation/validate", json=request_body(scenario(quantity=2**53 - 1))
            )
        )
        assert result["issues"][0]["code"] == "INVENTORY_OVERFLOW"


def test_temperature_out_of_measurement_range_and_configured_delta_limit():
    baseline = simulation_baseline()
    baseline["weatherSnapshots"][0]["weather"]["minimumTemperature"] = -149.0
    with TestClient(simulation_app()) as client:
        result = assert_envelope(
            client.post(
                "/api/v1/simulation/validate",
                json=request_body(scenario("TEMPERATURE_CHANGE"), baseline),
            )
        )
        assert result["issues"][0]["code"] == "TEMPERATURE_OUT_OF_RANGE"
    with TestClient(simulation_app(simulation=dict(maxTemperatureDeltaCelsius=1.0))) as client:
        result = assert_envelope(
            client.post(
                "/api/v1/simulation/validate", json=request_body(scenario("TEMPERATURE_CHANGE"))
            )
        )
        assert result["issues"][0]["code"] == "TEMPERATURE_DELTA_LIMIT"


def test_weather_scope_conflicts_and_duplicate_temperature_targets():
    with TestClient(simulation_app()) as client:
        body = request_body()
        body["baseline"]["weatherSnapshots"][0]["shelterId"] = "UNKNOWN"
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)
        body = request_body()
        body["baseline"]["weatherSnapshots"][0]["weather"]["latitude"] = 0.0
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)
        body = request_body(scenario("TEMPERATURE_CHANGE", shelterIds=["SH-000", "SH-000"]))
        assert_envelope(client.post("/api/v1/simulation/run", json=body), 422)


def test_cached_risk_scores_are_not_trusted_as_simulation_math():
    from scripts.allocation_fixture import fixture_request

    baseline = simulation_baseline()
    risk = fixture_request()["riskSnapshots"][0]
    risk["riskScore"] = 0.0
    baseline["riskSnapshots"] = [risk]
    baseline["weatherSnapshots"] = baseline["weatherSnapshots"][1:]
    with TestClient(simulation_app()) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/run", json=request_body(baseline=baseline))
        )
    assert result["baseline"]["allocation"]["demandContext"][0]["riskContext"]["riskScore"] > 0


def test_configured_modification_limit_and_missing_population_policy_warning():
    changes = [scenario()["modifications"][0], scenario("OCCUPANCY_CHANGE")["modifications"][0]]
    definition = dict(id="TWO", name="Two changes", type="COMBINED_SCENARIO", modifications=changes)
    with TestClient(simulation_app(simulation=dict(maxModifications=1))) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/validate", json=request_body(definition))
        )
        assert result["issues"][0]["code"] == "MODIFICATION_LIMIT"
    with TestClient(simulation_app()) as client:
        result = assert_envelope(
            client.post("/api/v1/simulation/run", json=request_body(scenario("OCCUPANCY_CHANGE")))
        )
    assert any(
        "without a per-person policy" in warning for warning in result["scenario"]["warnings"]
    )


def test_invalid_weather_time_cannot_be_ranked_as_a_complete_comparison():
    body = demo_compare()
    for entry in body["baseline"]["weatherSnapshots"]:
        entry["weather"]["analyzedAt"] = (FIXTURE_TIME + timedelta(seconds=31)).isoformat()
    with TestClient(simulation_app()) as client:
        result = assert_envelope(client.post("/api/v1/simulation/compare", json=body))
    assert result["partial"] and result["preference"]["preferredScenarioId"] is None
    assert all(outcome["status"] == "PARTIAL" for outcome in result["scenarios"])


def test_fetch_once_accepts_clock_advancing_during_capture_without_redating_source():
    clock = SyntheticClock()
    calls = []

    def transport(request):
        calls.append(request)
        clock.advance(1.0)
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    body = demo_compare()
    body["baseline"].update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    with TestClient(
        simulation_app(transport=httpx.MockTransport(transport), clock=clock)
    ) as client:
        result = assert_envelope(client.post("/api/v1/simulation/compare", json=body))
    assert len(calls) == 1 and not result["partial"]
    assert result["baseline"]["resourceMetrics"][0]["recommendedAllocation"] == 150
    assert result["baseline"]["sourceSnapshot"]["snapshotGeneratedAt"] == "2026-12-18T10:30:00Z"
    assert (
        result["baseline"]["weatherSnapshots"][0]["weather"]["analyzedAt"] == "2026-12-18T10:30:01Z"
    )
