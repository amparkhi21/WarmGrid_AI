"""Offline-safe settings. Configuration never performs external I/O."""

import ipaddress
import json
import re
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from app.core.allocation_config import AllocationConfig
from app.core.bedrock_config import Language
from app.core.demand_config import DemandConfig
from app.core.reallocation_config import ReallocationConfig
from app.core.risk_config import RiskConfig
from app.core.simulation_config import SimulationConfig

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def exact_http_origin(value: str) -> str:
    """Reject wildcard, credential, path and fragment-bearing origins."""
    parsed = urlsplit(value)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path
        or parsed.query
        or parsed.fragment
        or "*" in value
        or value != value.strip()
        or parsed.port == 0
        or any(character.isspace() for character in value)
    ):
        raise ValueError("Must be an exact HTTP(S) origin")
    return value


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=PROJECT_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
        hide_input_in_errors=True,
        validate_default=True,
    )
    app_name: str = Field(default="WarmGrid AI Engine", min_length=1, max_length=100)
    app_env: Literal["development", "test", "production"] = "development"
    app_version: str = Field(default="1.0.0", pattern=r"^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$")
    host: str = "127.0.0.1"
    port: int = Field(default=8002, ge=1, le=65535)
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    backend_url: str = "http://127.0.0.1:5000"
    aws_region: str = Field(default="ap-south-1", pattern=r"^[a-z]{2}(?:-[a-z0-9]+)+-\d+$")
    bedrock_enabled: bool = False
    bedrock_model_id: str = Field(default="", max_length=2048)
    bedrock_max_tokens: int = Field(default=500, ge=64, le=4096)
    bedrock_temperature: float = Field(default=0.2, ge=0, le=1, allow_inf_nan=False)
    bedrock_timeout_seconds: float = Field(default=15, ge=0.05, le=60, allow_inf_nan=False)
    bedrock_max_retries: int = Field(default=1, ge=0, le=3)
    bedrock_max_concurrency: int = Field(default=3, ge=1, le=10)
    bedrock_max_context_bytes: int = Field(default=12000, ge=2048, le=64000)
    ai_max_request_bytes: int = Field(default=524288, ge=4096, le=4194304)
    ai_max_history_messages: int = Field(default=6, ge=0, le=6)
    ai_fallback_enabled: bool = True
    ai_default_language: Language = "en"
    weather_enabled: bool = False
    risk_config: RiskConfig = Field(default_factory=RiskConfig)
    demand_config: DemandConfig = Field(default_factory=DemandConfig)
    allocation_config: AllocationConfig = Field(default_factory=AllocationConfig)
    simulation_config: SimulationConfig = Field(default_factory=SimulationConfig)
    reallocation_config: ReallocationConfig = Field(default_factory=ReallocationConfig)
    risk_batch_concurrency: int = Field(default=5, ge=1, le=25)
    weather_timeout_seconds: float = Field(default=8, ge=0.1, le=60, allow_inf_nan=False)
    weather_max_retries: int = Field(default=2, ge=0, le=4)
    weather_current_cache_ttl: int = Field(default=600, ge=1, le=7200)
    weather_observation_max_age_seconds: int = Field(
        default_factory=lambda data: int(data["weather_current_cache_ttl"]), ge=1, le=7200
    )
    weather_refresh_min_interval_seconds: int = Field(default=60, ge=1, le=600)
    weather_forecast_cache_ttl: int = Field(default=1800, ge=1, le=7200)
    weather_max_stale_seconds: int = Field(default=7200, ge=1, le=86400)
    weather_max_cache_entries: int = Field(default=500, ge=1, le=5000)
    weather_batch_concurrency: int = Field(default=5, ge=1, le=25)
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def bedrock_model_required(self) -> "Settings":
        if self.bedrock_enabled and not self.bedrock_model_id:
            raise ValueError("Enabled Bedrock requires an explicit model identifier")
        return self

    @field_validator("bedrock_model_id")
    @classmethod
    def model_identifier(cls, value: str) -> str:
        if value and not re.fullmatch(r"[A-Za-z0-9_.:/-]+", value):
            raise ValueError("Invalid model or inference profile identifier")
        return value

    @model_validator(mode="after")
    def weather_cache_limits(self) -> "Settings":
        if (
            max(
                self.weather_current_cache_ttl,
                self.weather_forecast_cache_ttl,
                self.weather_observation_max_age_seconds,
            )
            > self.weather_max_stale_seconds
        ):
            raise ValueError("Weather TTLs cannot exceed the maximum cache age")
        return self

    @field_validator("host")
    @classmethod
    def loopback_host(cls, value: str) -> str:
        if value == "localhost":
            return value
        try:
            if ipaddress.ip_address(value).is_loopback:
                return value
        except ValueError:
            pass
        raise ValueError("Foundation server must bind to a loopback address")

    @field_validator("backend_url")
    @classmethod
    def backend_address(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or parsed.port == 0
            or any(character.isspace() for character in value)
        ):
            raise ValueError("Must be an HTTP(S) backend URL without credentials or query")
        return value.rstrip("/")

    @field_validator("log_level", mode="before")
    @classmethod
    def uppercase_level(cls, value: object) -> object:
        return value.upper() if isinstance(value, str) else value

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_origins(cls, value: object) -> object:
        if isinstance(value, str):
            if value.strip().startswith("["):
                return json.loads(value)
            return [part.strip() for part in value.split(",") if part.strip()]
        return value

    @field_validator("cors_origins")
    @classmethod
    def validate_origins(cls, values: list[str]) -> list[str]:
        return list(dict.fromkeys(exact_http_origin(value) for value in values))


def load_settings() -> Settings:
    try:
        return Settings()
    except ValidationError as error:
        fields = sorted(
            {
                str(item["loc"][0]) if item["loc"] else "weather_cache_limits"
                for item in error.errors()
            }
        )
        safe_fields = [field for field in fields if re.fullmatch(r"[a-z_]+", field)]
        raise RuntimeError(f"Invalid application configuration: {', '.join(safe_fields)}") from None
