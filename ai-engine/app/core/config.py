"""Offline-safe settings. Configuration never performs external I/O."""

import ipaddress
import json
import re
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, ValidationError, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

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
    weather_enabled: bool = False
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=list, max_length=20)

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
        fields = sorted({str(item["loc"][0]) for item in error.errors()})
        safe_fields = [field for field in fields if re.fullmatch(r"[a-z_]+", field)]
        raise RuntimeError(f"Invalid application configuration: {', '.join(safe_fields)}") from None
