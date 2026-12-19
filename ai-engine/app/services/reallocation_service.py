"""Request-local weather capture and advice; no backend or database client."""

import asyncio

from app.algorithms.reallocation import (
    ReallocationEngine,
    ReallocationPolicies,
    freeze_reallocation,
)
from app.core.reallocation_errors import ReallocationInputError
from app.core.weather_errors import WeatherError
from app.schemas.reallocation import (
    ProposedReallocationRequest,
    ReallocationBatchData,
    ReallocationBatchRequest,
    ReallocationPublicConfig,
    ReallocationRecommendation,
    ReallocationRequest,
    ReallocationSnapshot,
    ReallocationValidationData,
)
from app.schemas.simulation import ShelterWeatherSnapshot
from app.services.weather_service import WeatherService
from app.utils.clock import Clock, SystemClock


class ReallocationService:
    def __init__(
        self, weather: WeatherService, policies: ReallocationPolicies, *, clock: Clock | None = None
    ) -> None:
        self.weather = weather
        self.policies = policies
        self.clock = clock or SystemClock()

    async def prepare(
        self, source: ReallocationSnapshot, count: int, *, capture_weather: bool = True
    ) -> tuple[ReallocationEngine, list[str]]:
        config = self.policies.reallocation
        candidates = source.candidate_shelter_ids or [s.id for s in source.shelters]
        if (
            len(source.shelters) > config.max_shelters
            or count > config.max_deliveries
            or len(candidates) * count > config.max_pair_evaluations
            or len(source.allocations) > config.max_work_records
            or len(source.deliveries) > config.max_work_records
        ):
            raise ReallocationInputError
        supplied = {w.shelter_id: w.weather for w in source.weather_snapshots}
        supplied.update({r.shelter_id: r.weather for r in source.risk_snapshots})
        warnings: list[str] = []

        async def one(
            shelter_id: str, lat: float, lng: float, organization: str
        ) -> ShelterWeatherSnapshot:
            if organization != source.organization_id:
                return ShelterWeatherSnapshot(shelter_id=shelter_id, weather=None)
            weather = supplied.get(shelter_id)
            if (
                shelter_id not in supplied
                and source.weather_mode == "FETCH_ONCE"
                and capture_weather
            ):
                try:
                    weather = await self.weather.get(lat, lng, source.forecast_hours)
                except WeatherError as error:
                    warnings.append(f"{shelter_id}: {error.code}; risk review required.")
            return ShelterWeatherSnapshot(shelter_id=shelter_id, weather=weather)

        snapshots = list(
            await asyncio.gather(
                *(one(s.id, s.lat, s.lng, s.organization_id) for s in source.shelters)
            )
        )
        now = self.clock.now()
        frozen = freeze_reallocation(source, snapshots, self.policies, now)
        return ReallocationEngine(frozen, self.policies, now), sorted(warnings)

    async def recommend(self, request: ReallocationRequest) -> ReallocationRecommendation:
        engine, warnings = await self.prepare(request.snapshot, 1)
        result = engine.recommend(request.delivery_id)
        result.warnings.extend(warnings)
        return result

    async def batch(self, request: ReallocationBatchRequest) -> ReallocationBatchData:
        engine, warnings = await self.prepare(request.snapshot, len(request.delivery_ids))
        result = engine.batch(request.delivery_ids)
        result.warnings.extend(warnings)
        return result

    async def validate(
        self, request: ProposedReallocationRequest, *, simulate: bool = False
    ) -> ReallocationValidationData:
        engine, warnings = await self.prepare(request.snapshot, 1, capture_weather=simulate)
        result = engine.validate(
            request.delivery_id, request.proposed_reassignment, simulate=simulate
        )
        result.warnings.extend(warnings)
        return result

    def public_config(self) -> ReallocationPublicConfig:
        return ReallocationPublicConfig(
            config=self.policies.reallocation,
            eligible_delivery_states=["PENDING", "CLAIMED", "PICKED_UP", "IN_TRANSIT"],
            excluded_delivery_states=["DELIVERED", "CANCELLED", "RETURNED", "FAILED"],
            backend_payload_fields=[
                "version",
                "destinationRevision",
                "allocationVersion",
                "shelterId",
                "requirementVersion",
                "reason",
            ],
            backend_reference_commit="71f3eb3fddc3e1029025e7c79f0ce449cfa7751a",
            algorithm_version=self.policies.reallocation.algorithm_version,
        )
