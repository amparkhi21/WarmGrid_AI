"""Serialize application-created evidence, never raw questions or database entities."""

import json

from app.core.bedrock_config import Language


def explanation_prompt(context_json: str, language: Language) -> str:
    return json.dumps(
        {
            "task": "select_grounded_explanation_evidence",
            "language": language,
            "context": json.loads(context_json),
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
