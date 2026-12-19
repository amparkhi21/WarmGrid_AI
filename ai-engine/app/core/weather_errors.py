"""Public weather errors contain fixed, non-sensitive messages only."""

from typing import Literal

type WeatherErrorCode = Literal[
    "WEATHER_DISABLED",
    "WEATHER_PROVIDER_UNAVAILABLE",
    "WEATHER_TIMEOUT",
    "WEATHER_RATE_LIMITED",
    "INVALID_WEATHER_RESPONSE",
    "INSUFFICIENT_FORECAST_DATA",
]

WEATHER_ERRORS: dict[WeatherErrorCode, tuple[int, str]] = {
    "WEATHER_DISABLED": (503, "Weather integration is disabled"),
    "WEATHER_PROVIDER_UNAVAILABLE": (503, "Weather provider is unavailable"),
    "WEATHER_TIMEOUT": (504, "Weather provider request timed out"),
    "WEATHER_RATE_LIMITED": (503, "Weather provider rate limit reached"),
    "INVALID_WEATHER_RESPONSE": (502, "Weather provider returned invalid data"),
    "INSUFFICIENT_FORECAST_DATA": (502, "Insufficient weather data for the requested window"),
}


class WeatherError(Exception):
    def __init__(self, code: WeatherErrorCode) -> None:
        self.code = code
        self.status, self.message = WEATHER_ERRORS[code]
        super().__init__(self.message)
