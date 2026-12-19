"""Validated weather inputs, provider wire data and public camelCase output."""

from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.weather_errors import WeatherErrorCode
from app.schemas.common import ContractModel, Identifier, Latitude, Longitude

type ForecastHours = Literal[24, 48]
type Temperature = Annotated[float, Field(strict=True, ge=-150, le=100)]
type Percentage = Annotated[float, Field(strict=True, ge=0, le=100)]
type WindSpeed = Annotated[float, Field(strict=True, ge=0, le=500)]
type Precipitation = Annotated[float, Field(strict=True, ge=0, le=10000)]
type UnixTime = Annotated[int, Field(strict=True, ge=946684800, le=4102444800)]


class CurrentWeatherQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, hide_input_in_errors=True)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class ForecastWeatherQuery(CurrentWeatherQuery):
    hours: ForecastHours = 24

    @field_validator("hours", mode="before")
    @classmethod
    def query_hours(cls, value: object) -> object:
        return int(value) if isinstance(value, str) and value in {"24", "48"} else value


class WeatherLocation(ContractModel):
    shelter_id: Identifier
    latitude: Latitude
    longitude: Longitude


class WeatherBatchInput(ContractModel):
    locations: list[WeatherLocation] = Field(min_length=1, max_length=25)
    hours: ForecastHours = 24

    @model_validator(mode="after")
    def unique_shelters(self) -> Self:
        if len({item.shelter_id for item in self.locations}) != len(self.locations):
            raise ValueError("Duplicate shelter identifiers")
        return self


class ProviderModel(BaseModel):
    model_config = ConfigDict(
        extra="ignore",
        strict=True,
        allow_inf_nan=False,
        hide_input_in_errors=True,
    )


class ProviderCurrent(ProviderModel):
    time: UnixTime
    interval: Annotated[int, Field(strict=True, ge=1, le=3600)]
    temperature_2m: Temperature | None
    apparent_temperature: Temperature | None
    relative_humidity_2m: Percentage | None
    wind_speed_10m: WindSpeed | None
    precipitation: Precipitation | None
    weather_code: Annotated[int, Field(strict=True, ge=0, le=99)] | None


class ProviderHourly(ProviderModel):
    time: list[UnixTime] = Field(max_length=192)
    temperature_2m: list[Temperature | None] = Field(max_length=192)
    apparent_temperature: list[Temperature | None] = Field(max_length=192)
    relative_humidity_2m: list[Percentage | None] = Field(max_length=192)
    wind_speed_10m: list[WindSpeed | None] = Field(max_length=192)
    precipitation: list[Precipitation | None] = Field(max_length=192)
    precipitation_probability: list[Percentage | None] = Field(max_length=192)
    snowfall: list[Precipitation | None] = Field(max_length=192)

    @model_validator(mode="after")
    def aligned_arrays(self) -> Self:
        for name in type(self).model_fields:
            if len(getattr(self, name)) != len(self.time):
                raise ValueError("Hourly arrays have different lengths")
        if any(t % 3600 for t in self.time) or any(
            left >= right for left, right in zip(self.time, self.time[1:], strict=False)
        ):
            raise ValueError("Hourly timestamps must be ordered unique UTC hours")
        return self


class ProviderWeather(ProviderModel):
    latitude: Latitude
    longitude: Longitude
    utc_offset_seconds: Literal[0]
    timezone: Annotated[str, Field(min_length=1, max_length=100)]
    current_units: dict[str, str]
    current: ProviderCurrent
    hourly_units: dict[str, str] | None = None
    hourly: ProviderHourly | None = None


class MetricCoverage(ContractModel):
    expected_count: int
    available_count: int
    missing_count: int
    complete: bool


class ForecastCoverage(ContractModel):
    expected_hours: ForecastHours
    present_hours: int
    missing_timestamps: list[AwareDatetime]
    metrics: dict[str, MetricCoverage]
    complete: bool


class WeatherUnits(ContractModel):
    temperature: Literal["°C"] = "°C"
    wind_speed: Literal["km/h"] = "km/h"
    precipitation: Literal["mm"] = "mm"
    snowfall: Literal["cm"] = "cm"
    humidity: Literal["%"] = "%"
    precipitation_probability: Literal["%"] = "%"
    timestamps: Literal["UTC"] = "UTC"


class WeatherSource(ContractModel):
    name: Literal["Open-Meteo"] = "Open-Meteo"
    attribution_url: Literal["https://open-meteo.com/"] = "https://open-meteo.com/"
    documentation_url: Literal["https://open-meteo.com/en/docs"] = "https://open-meteo.com/en/docs"
    provider_latitude: Latitude
    provider_longitude: Longitude
    timezone: Literal["UTC"] = "UTC"
    current_interval_seconds: int


class WeatherData(ContractModel):
    latitude: Latitude
    longitude: Longitude
    current_temperature: float | None
    apparent_temperature: float | None
    humidity: float | None
    current_wind_speed: float | None
    current_precipitation: float | None
    weather_code: int | None
    observed_at: AwareDatetime
    analyzed_at: AwareDatetime
    fetched_at: AwareDatetime
    expires_at: AwareDatetime
    cache_age_seconds: float
    observation_age_seconds: float
    current_missing_values: list[str]
    source: Literal["OPEN_METEO", "SYNTHETIC_FIXTURE"] = "OPEN_METEO"
    source_metadata: WeatherSource
    units: WeatherUnits = Field(default_factory=WeatherUnits)
    is_synthetic: bool = False
    is_cached: bool = False
    is_stale: bool = False
    fallback_reason: WeatherErrorCode | None = None
    forecast_hours: ForecastHours | None = None
    window_start: AwareDatetime | None = None
    window_end: AwareDatetime | None = None
    minimum_temperature: float | None = None
    maximum_temperature: float | None = None
    average_temperature: float | None = None
    minimum_apparent_temperature: float | None = None
    maximum_wind_speed: float | None = None
    average_humidity: float | None = None
    total_precipitation: float | None = None
    maximum_precipitation_probability: float | None = None
    total_snowfall: float | None = None
    coldest_timestamp: AwareDatetime | None = None
    temperature_drop: float | None = None
    coverage: ForecastCoverage | None = None


class WeatherItemError(ContractModel):
    code: WeatherErrorCode
    message: str


class WeatherBatchItem(ContractModel):
    shelter_id: Identifier
    success: bool
    data: WeatherData | None = None
    error: WeatherItemError | None = None


class WeatherBatchData(ContractModel):
    results: list[WeatherBatchItem]
    successful_count: int
    failed_count: int
    partial: bool
