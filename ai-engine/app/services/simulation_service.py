"""Request-local weather capture, immutable baseline orchestration and comparison."""

import asyncio
from datetime import datetime

from app.algorithms.scenario_modifications import apply_scenario
from app.algorithms.simulation import (
    FrozenSimulationBaseline,
    SimulationPolicies,
    canonical_json,
    fingerprint,
    freeze_baseline,
    simulate,
)
from app.core.simulation_errors import ScenarioRejected, SimulationInputError
from app.core.weather_errors import WeatherError
from app.schemas.simulation import (
    ComparisonObjective,
    ScenarioDefinition,
    ScenarioOutcome,
    ScenarioType,
    ShelterWeatherSnapshot,
    SimulationBaselineInput,
    SimulationCompareData,
    SimulationCompareRequest,
    SimulationPoint,
    SimulationPublicConfig,
    SimulationRunData,
    SimulationRunRequest,
    SimulationValidationData,
)
from app.services.weather_service import WeatherService
from app.utils.clock import Clock, SystemClock
from app.utils.scenario_comparison import compare_points, objective_preference


class SimulationService:
    def __init__(
        self, weather: WeatherService, policies: SimulationPolicies, *, clock: Clock | None = None
    ) -> None:
        self.weather_service = weather
        self.policies = policies
        self.clock = clock or SystemClock()

    def check_limits(self, baseline: SimulationBaselineInput, count: int) -> None:
        config, allocation = self.policies.simulation, self.policies.allocation
        pairs = (
            len(baseline.shelters)
            * len(baseline.collection_centres)
            * len(baseline.resource_types)
            * (count + 1)
        )
        if (
            len(baseline.shelters) > min(config.max_shelters, allocation.max_shelters)
            or len(baseline.collection_centres)
            > min(config.max_collection_centres, allocation.max_centres)
            or len(baseline.inventory) > allocation.max_inventory_buckets
            or count > config.max_scenarios
            or pairs > config.max_compute_pairs
            or (baseline.snapshot_generated_at - self.clock.now()).total_seconds()
            > allocation.max_clock_skew_seconds
        ):
            raise SimulationInputError

    def supplied_weather(self, baseline: SimulationBaselineInput) -> list[ShelterWeatherSnapshot]:
        provided = {entry.shelter_id: entry.weather for entry in baseline.weather_snapshots}
        provided.update({risk.shelter_id: risk.weather for risk in baseline.risk_snapshots})
        return [
            ShelterWeatherSnapshot(shelter_id=s.id, weather=provided.get(s.id))
            for s in sorted(baseline.shelters, key=lambda s: s.id)
        ]

    async def prepare(
        self, baseline: SimulationBaselineInput, count: int
    ) -> tuple[FrozenSimulationBaseline, list[str]]:
        self.check_limits(baseline, count)
        supplied = {entry.shelter_id: entry.weather for entry in self.supplied_weather(baseline)}
        explicitly_supplied = {w.shelter_id for w in baseline.weather_snapshots} | {
            r.shelter_id for r in baseline.risk_snapshots
        }
        warnings = []

        async def one(shelter_id: str, lat: float, lng: float) -> ShelterWeatherSnapshot:
            weather = supplied[shelter_id]
            if shelter_id not in explicitly_supplied and baseline.weather_mode == "FETCH_ONCE":
                try:
                    weather = await self.weather_service.get(lat, lng, baseline.forecast_hours)
                except WeatherError as error:
                    warnings.append(f"{shelter_id}: {error.code}; partial calculations retained.")
            return ShelterWeatherSnapshot(shelter_id=shelter_id, weather=weather)

        weather = list(await asyncio.gather(*(one(s.id, s.lat, s.lng) for s in baseline.shelters)))
        frozen = freeze_baseline(
            baseline.allocation_input(), weather, self.policies, self.clock.now()
        )
        return frozen, sorted(warnings)

    def validate(self, request: SimulationRunRequest) -> SimulationValidationData:
        self.check_limits(request.baseline, 1)
        issues = []
        try:
            apply_scenario(
                request.baseline.allocation_input(),
                self.supplied_weather(request.baseline),
                request.scenario,
                self.policies.simulation,
            )
        except ScenarioRejected as error:
            issues = error.issues
        return SimulationValidationData(
            valid=not issues,
            scenario_id=request.scenario.id,
            issues=issues,
            warnings=[
                "Validation performs no weather fetch, risk calculation or allocation; "
                "unavailable weather measurements cannot be checked until capture."
            ],
            assumptions=list(self.policies.simulation.assumptions),
            algorithm_version=self.policies.simulation.algorithm_version,
        )

    def response_metadata(
        self,
        frozen: FrozenSimulationBaseline,
        scenarios: list[ScenarioDefinition],
        warnings: list[str],
        now: datetime,
    ) -> dict[str, object]:
        identifier = fingerprint(
            frozen.snapshot_version.encode()
            + canonical_json(
                [s.model_dump(mode="json") for s in sorted(scenarios, key=lambda s: s.id)]
            )
        )[:24]
        return dict(
            simulation_id=f"SIM-{identifier}",
            baseline=frozen.result(),
            warnings=warnings,
            assumptions=list(self.policies.simulation.assumptions),
            snapshot_version=frozen.snapshot_version,
            weather_snapshot_version=frozen.weather_snapshot_version,
            configuration_version=frozen.configuration_version,
            algorithm_version=self.policies.simulation.algorithm_version,
            generated_at=now,
        )

    async def run(self, request: SimulationRunRequest) -> SimulationRunData:
        if not self.validate(request).valid:
            raise SimulationInputError
        frozen, warnings = await self.prepare(request.baseline, 1)
        now = self.clock.now()
        try:
            result = simulate(frozen, request.scenario, self.policies, now)
        except ScenarioRejected:
            raise SimulationInputError from None
        return SimulationRunData.model_validate(
            dict(
                self.response_metadata(frozen, [request.scenario], warnings, now),
                definition=request.scenario,
                scenario=result,
                comparison=compare_points(frozen.result(), result),
            )
        )

    async def compare(self, request: SimulationCompareRequest) -> SimulationCompareData:
        frozen, warnings = await self.prepare(request.baseline, len(request.scenarios))
        now = self.clock.now()
        outcomes = []
        baseline = frozen.result()
        for scenario in sorted(request.scenarios, key=lambda s: s.id):
            try:
                result = simulate(frozen, scenario, self.policies, now)
                outcomes.append(
                    ScenarioOutcome(
                        definition=scenario,
                        status="COMPLETED" if complete(result) else "PARTIAL",
                        result=result,
                        comparison=compare_points(baseline, result),
                        issues=[],
                    )
                )
            except ScenarioRejected as error:
                outcomes.append(
                    ScenarioOutcome(
                        definition=scenario,
                        status="INVALID",
                        result=None,
                        comparison=None,
                        issues=error.issues,
                    )
                )
        preference = None
        if request.objective is not None and request.objective_resource is not None:
            preference = objective_preference(
                baseline, outcomes, request.objective, request.objective_resource
            )
        return SimulationCompareData.model_validate(
            dict(
                self.response_metadata(frozen, request.scenarios, warnings, now),
                scenarios=outcomes,
                preference=preference,
                partial=any(o.status != "COMPLETED" for o in outcomes),
            )
        )

    def public_config(self) -> SimulationPublicConfig:
        demand = self.policies.demand
        return SimulationPublicConfig(
            simulation=self.policies.simulation,
            supported_scenario_types=list(ScenarioType),
            comparison_objectives=list(ComparisonObjective),
            configuration_version=fingerprint(self.policies.frozen_configuration()),
            risk_algorithm_version=self.policies.risk.algorithm_version,
            demand_algorithm_version=demand.algorithm_version,
            allocation_algorithm_version=self.policies.allocation.algorithm_version,
            configured_per_person_resources=[
                p.resource_type for p in demand.policies if p.per_person is not None
            ],
            configured_weather_buffer_resources=[
                p.resource_type
                for p in demand.policies
                if p.weather_buffer.enabled and p.weather_buffer.ratio
            ],
        )


def complete(result: SimulationPoint) -> bool:
    known_exclusions = {"INACTIVE_SHELTER", "EMPTY_SHELTER", "INACTIVE_CENTRE", "FROZEN_INVENTORY"}
    if any(set(review.reasons) - known_exclusions for review in result.allocation.manual_review):
        return False
    return all(
        row.total_available_inventory is not None and row.net_unmet_demand is not None
        for row in result.resource_metrics
    ) and all(
        estimate.risk_context.risk_score is not None
        and {issue.code for issue in estimate.risk_context.data_quality.issues}
        <= {"SYNTHETIC_WEATHER"}
        for estimate in result.allocation.demand_context
    )
