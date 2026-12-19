"""Read-only risk orchestration reusing the managed Phase 02 weather service."""

import asyncio
from collections.abc import Sequence

from app.algorithms.risk_scoring import assess_shelter, rank_assessments
from app.core.risk_config import RiskConfig
from app.core.weather_errors import WeatherError, WeatherErrorCode
from app.schemas.resources import ConfirmedIncomingResource, ResourceType, Shelter
from app.schemas.risk import (
    BatchRiskRequest,
    RiskAssessment,
    RiskBatchData,
    RiskRankingData,
    SingleRiskRequest,
)
from app.schemas.weather import ForecastHours
from app.services.weather_service import WeatherService
from app.utils.clock import Clock, SystemClock


class RiskService:
    def __init__(
        self,
        weather: WeatherService,
        config: RiskConfig,
        *,
        concurrency: int = 5,
        clock: Clock | None = None,
    ) -> None:
        self.weather = weather
        self.config = config
        self.semaphore = asyncio.Semaphore(concurrency)
        self.clock = clock or SystemClock()

    async def _assess_many(
        self,
        shelters: Sequence[Shelter],
        incoming: list[ConfirmedIncomingResource] | None,
        hours: ForecastHours,
    ) -> list[RiskAssessment]:
        totals: dict[str, dict[ResourceType, int]] = {}
        if incoming is not None:
            for item in incoming:
                resources = totals.setdefault(item.shelter_id, {})
                resources[item.resource_type] = resources.get(item.resource_type, 0) + item.quantity

        async def one(shelter: Shelter) -> RiskAssessment:
            weather = None
            error: WeatherErrorCode | None = None
            async with self.semaphore:
                try:
                    weather = await self.weather.get(shelter.lat, shelter.lng, hours)
                except WeatherError as failure:
                    error = failure.code
                return assess_shelter(
                    shelter,
                    totals.get(shelter.id, {}) if incoming is not None else None,
                    weather,
                    self.config,
                    hours,
                    self.clock.now(),
                    error,
                )

        return list(await asyncio.gather(*(one(shelter) for shelter in shelters)))

    async def assess(self, request: SingleRiskRequest) -> RiskAssessment:
        return (
            await self._assess_many([request.shelter], request.confirmed_incoming, request.hours)
        )[0]

    async def batch(self, request: BatchRiskRequest) -> RiskBatchData:
        results = await self._assess_many(
            request.shelters, request.confirmed_incoming, request.hours
        )
        scored = sum(item.risk_score is not None for item in results)
        return RiskBatchData(
            results=results,
            scored_count=scored,
            unscored_count=len(results) - scored,
            manual_review_count=sum(item.manual_review_required for item in results),
            partial=0 < scored < len(results),
        )

    async def rank(self, request: BatchRiskRequest) -> RiskRankingData:
        return rank_assessments((await self.batch(request)).results, self.config)
