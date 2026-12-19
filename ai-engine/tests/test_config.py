import json

import pytest
from pydantic import ValidationError

from app.core.config import Settings, load_settings


def test_defaults_without_credentials_or_connectivity() -> None:
    settings = Settings(_env_file=None)
    assert settings.app_name == "WarmGrid AI Engine"
    assert settings.app_version == "1.0.0"
    assert settings.host == "127.0.0.1" and settings.port == 8002
    assert settings.backend_url == "http://127.0.0.1:5000"
    assert settings.aws_region == "ap-south-1"
    assert not settings.bedrock_enabled and not settings.weather_enabled
    assert settings.cors_origins == []


@pytest.mark.parametrize(
    "name,value",
    [
        ("PORT", "0"),
        ("PORT", "65536"),
        ("PORT", "abc"),
        ("APP_ENV", "staging"),
        ("HOST", "0.0.0.0"),
        ("HOST", "evil.example"),
        ("APP_VERSION", "secret-token"),
        ("AWS_REGION", "bad-region"),
        ("BEDROCK_ENABLED", "maybe"),
        ("LOG_LEVEL", "bad"),
        ("BACKEND_URL", "file:///secret"),
        ("BACKEND_URL", "https://user:SECRET@example.test"),
        ("BACKEND_URL", "http://localhost:0"),
        ("BACKEND_URL", "http://localhost/?token=SECRET"),
    ],
)
def test_configuration_rejects_invalid_values(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize(
    "origin",
    [
        "*",
        "https://*.example",
        "http://localhost:5173/",
        "http://u:p@localhost",
        "https://example.test/path",
        "http://localhost:0",
        "http://localhost?q=x",
        "http://localhost#x",
        "file://localhost",
        " http://localhost ",
    ],
)
def test_wildcard_and_nonorigin_cors_values_are_rejected(origin: str) -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, cors_origins=[origin])


def test_environment_parsing_and_private_env_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5000")
    monkeypatch.setenv("LOG_LEVEL", "warning")
    monkeypatch.setenv("HOST", "::1")
    settings = Settings(_env_file=None)
    assert len(settings.cors_origins) == 2
    assert settings.log_level == "WARNING" and settings.host == "::1"
    monkeypatch.setenv(
        "CORS_ORIGINS", json.dumps(["https://backend.example", "https://backend.example"])
    )
    assert Settings(_env_file=None).cors_origins == ["https://backend.example"]
    env = tmp_path / ".env"
    env.write_text(
        "PORT=8012\nBEDROCK_ENABLED=true\nBEDROCK_MODEL_ID=test.model\nUNRELATED_SECRET=never-exposed\n"
    )
    assert Settings(_env_file=env).port == 8012
    assert Settings(_env_file=env).bedrock_enabled
    monkeypatch.setenv("PORT", "8013")
    assert Settings(_env_file=env).port == 8013
    monkeypatch.setenv("HOST", "localhost")
    assert Settings(_env_file=None).host == "localhost"


def test_startup_error_only_names_invalid_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BACKEND_URL", "https://secret-user:SECRET-PASSWORD@example.test")
    with pytest.raises(RuntimeError) as caught:
        load_settings()
    message = str(caught.value)
    assert "backend_url" in message
    assert "SECRET" not in message and "secret-user" not in message
