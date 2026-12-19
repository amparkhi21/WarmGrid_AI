from collections.abc import Iterator

import pytest
from botocore.httpsession import URLLib3Session
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


@pytest.fixture(autouse=True)
def isolated_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    # Neither a user's private .env nor their AWS setup should be needed in tests.
    for name in Settings.model_fields:
        monkeypatch.delenv(name.upper(), raising=False)
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AWS_EC2_METADATA_DISABLED", "true")

    def no_aws_network(*args: object, **kwargs: object) -> None:
        raise AssertionError("Live AWS transport is forbidden in automated tests")

    monkeypatch.setattr(URLLib3Session, "send", no_aws_network)


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(create_app(Settings(_env_file=None))) as test_client:
        yield test_client


@pytest.fixture(scope="session")
def ai_examples():
    from scripts.generative_ai_fixture import examples

    return examples()
