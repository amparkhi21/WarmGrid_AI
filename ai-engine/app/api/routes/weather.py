"""Internal, loopback weather routes; no user-supplied upstream URLs."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from app.core.weather_errors import WeatherError
from app.schemas.common import Failure, Success
from app.schemas.weather import (
    CurrentWeatherQuery,
    ForecastWeatherQuery,
    WeatherBatchData,
    WeatherBatchInput,
    WeatherData,
)
from app.services.weather_service import WeatherService

router = APIRouter(
    prefix="/api/v1/weather",
    tags=["Weather intelligence"],
    responses={code: {"model": Failure} for code in (502, 503, 504)},
)


def get_weather_service(request: Request) -> WeatherService:
    service: WeatherService | None = request.app.state.weather_service
    if service is None:
        raise WeatherError("WEATHER_PROVIDER_UNAVAILABLE")
    return service


@router.get("/current", response_model=Success[WeatherData])
async def current_weather(
    query: Annotated[CurrentWeatherQuery, Query()],
    service: Annotated[WeatherService, Depends(get_weather_service)],
) -> Success[WeatherData]:
    return Success(
        message="Current weather retrieved successfully",
        data=await service.get(query.latitude, query.longitude),
    )


@router.get("/forecast", response_model=Success[WeatherData])
async def weather_forecast(
    query: Annotated[ForecastWeatherQuery, Query()],
    service: Annotated[WeatherService, Depends(get_weather_service)],
) -> Success[WeatherData]:
    return Success(
        message="Weather forecast retrieved successfully",
        data=await service.get(query.latitude, query.longitude, query.hours),
    )


@router.post("/batch", response_model=Success[WeatherBatchData])
async def batch_weather(
    body: WeatherBatchInput,
    service: Annotated[WeatherService, Depends(get_weather_service)],
) -> Success[WeatherBatchData]:
    return Success(message="Weather batch processed", data=await service.batch(body))
