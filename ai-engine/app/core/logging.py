"""Small allowlisted JSON logger: no bodies, URLs, credentials or tracebacks."""

import json
import logging
import sys
from datetime import UTC, datetime

LOGGER_NAME = "warmgrid.ai-engine"
SAFE_FIELDS = ("request_id", "method", "status_code", "duration_ms", "code")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "service": "warmgrid-ai-engine",
            "event": record.getMessage(),
        }
        payload.update(
            {field: getattr(record, field) for field in SAFE_FIELDS if hasattr(record, field)}
        )
        return json.dumps(payload, allow_nan=False)


def get_logger() -> logging.Logger:
    return logging.getLogger(LOGGER_NAME)


def configure_logging(level: str) -> logging.Logger:
    logger = get_logger()
    for previous in logger.handlers[:]:
        logger.removeHandler(previous)
        previous.close()
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)
    logger.setLevel(level)
    logger.propagate = False
    return logger
