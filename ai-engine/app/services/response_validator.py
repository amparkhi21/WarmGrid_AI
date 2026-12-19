"""Validate a model's evidence selection; no generated prose enters responses."""

import json

from app.core.bedrock_config import GenerationError
from app.schemas.generative_ai import ExplanationPlan
from app.services.context_builder import BuiltContext


def validate_plan(text: str, context: BuiltContext) -> ExplanationPlan:
    def unique_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
        result: dict[str, object] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON key")
            result[key] = value
        return result

    try:
        plan = ExplanationPlan.model_validate(json.loads(text, object_pairs_hook=unique_pairs))
        facts = context.facts()
        ids = {f.evidence_id for f in facts}
        refs = plan.summary_evidence_ids + plan.key_finding_evidence_ids
        if not facts or facts[0].evidence_id not in plan.summary_evidence_ids:
            raise ValueError("Primary evidence omitted")
        for action in plan.recommendations:
            if not set(action.evidence_ids) <= set(context.allowed_actions.get(action.action, ())):
                raise ValueError("Unsupported advisory action")
            refs.extend(action.evidence_ids)
        if not set(refs) <= ids:
            raise ValueError("Unsupported evidence reference")
        return plan
    except (ValueError, TypeError, RecursionError):
        raise GenerationError("OUTPUT_VALIDATION_FAILED") from None
