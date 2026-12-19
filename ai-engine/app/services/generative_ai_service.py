"""One logical generation, validated evidence selection, truthful deterministic fallback."""

from app.core.bedrock_config import FEATURES, Feature, GenerationError
from app.core.config import Settings
from app.integrations.bedrock import BedrockProvider, GenerationProvider
from app.prompts.explanation_prompts import explanation_prompt
from app.schemas.generative_ai import (
    AdvisoryAction,
    AICapabilities,
    AIExplanation,
    ExplanationRequest,
    TokenUsage,
)
from app.schemas.resources import ResourceType
from app.services.context_builder import build_context
from app.services.fallback_service import (
    ACTION_TEXT,
    DeterministicFallbackProvider,
    fact_text,
    local,
    notice_text,
)
from app.services.response_validator import validate_plan
from app.utils.clock import Clock, SystemClock

SAFE_REASONS = {
    "BEDROCK_DISABLED",
    "CREDENTIALS_UNAVAILABLE",
    "ACCESS_DENIED",
    "THROTTLED",
    "MODEL_UNAVAILABLE",
    "PROVIDER_TIMEOUT",
    "PROVIDER_UNAVAILABLE",
    "PROVIDER_ERROR",
    "PROVIDER_TRANSPORT_ERROR",
    "MALFORMED_PROVIDER_RESPONSE",
    "PROVIDER_BUSY",
    "PROVIDER_INCOMPLETE_OUTPUT",
    "PROVIDER_OUTPUT_TOO_LARGE",
    "OUTPUT_VALIDATION_FAILED",
    "CONTEXT_LIMIT",
    "MISSING_SOURCE_INFORMATION",
    "STRUCTURED_INPUTS_REQUIRED",
}


class GenerativeAIService:
    def __init__(
        self,
        settings: Settings,
        provider: GenerationProvider | None = None,
        *,
        clock: Clock | None = None,
    ) -> None:
        self.settings = settings
        self.provider = provider or (
            BedrockProvider(settings) if settings.bedrock_enabled else None
        )
        self.fallback = DeterministicFallbackProvider()
        self.clock = clock or SystemClock()

    def capabilities(self) -> AICapabilities:
        return AICapabilities(
            implemented_features=list(FEATURES),
            languages=["en", "hi", "hinglish"],
            bedrock_configured=bool(self.settings.bedrock_model_id),
            bedrock_enabled=self.settings.bedrock_enabled,
            fallback_available=self.settings.ai_fallback_enabled,
            default_language=self.settings.ai_default_language,
            max_context_bytes=self.settings.bedrock_max_context_bytes,
            max_request_bytes=self.settings.ai_max_request_bytes,
            max_history_messages=self.settings.ai_max_history_messages,
        )

    async def explain(
        self,
        request: ExplanationRequest,
        feature: Feature,
        *,
        extra_notices: tuple[str, ...] = (),
        needs_inputs: bool = False,
        calculation_endpoint: str | None = None,
        subject_ids: set[str] | None = None,
        resource_filter: ResourceType | None = None,
    ) -> AIExplanation:
        now = self.clock.now()
        context = build_context(
            request.context,
            feature,
            self.settings,
            now,
            subject_ids=subject_ids,
            resource_filter=resource_filter,
        )
        language = request.language or self.settings.ai_default_language
        plan = None
        usage: TokenUsage | None = None
        execution = "NOT_CALLED"
        reason: str | None = None
        if needs_inputs:
            reason = "STRUCTURED_INPUTS_REQUIRED"
        elif not context.facts():
            reason = "MISSING_SOURCE_INFORMATION"
            needs_inputs = True
        elif not self.settings.bedrock_enabled or self.provider is None:
            reason = "BEDROCK_DISABLED"
        else:
            execution = "MOCKED" if self.provider.is_mock else "UNVERIFIED_LIVE"
            try:
                generated = await self.provider.generate(
                    explanation_prompt(context.prompt_json, language)
                )
                usage = generated.usage
                plan = validate_plan(generated.text, context)
            except GenerationError as error:
                reason = error.code if error.code in SAFE_REASONS else "PROVIDER_ERROR"
            except Exception:
                reason = "PROVIDER_ERROR"
        if reason is not None:
            if not self.settings.ai_fallback_enabled:
                raise GenerationError("GENERATION_UNAVAILABLE")
            plan = self.fallback.plan(context)
        facts = context.facts()
        lookup = {f.evidence_id: f for f in facts}
        refs: list[str] = []
        findings: list[str] = []
        recommendations: list[AdvisoryAction] = []
        summary = notice_text("MISSING_INPUTS", language)
        if plan is not None:
            summary = " ".join(fact_text(lookup[i], language) for i in plan.summary_evidence_ids)
            findings = [fact_text(lookup[i], language) for i in plan.key_finding_evidence_ids]
            refs.extend(plan.summary_evidence_ids + plan.key_finding_evidence_ids)
            for priority, action in enumerate(plan.recommendations, 1):
                recommendations.append(
                    AdvisoryAction(
                        priority=priority,
                        action=action.action,
                        text=local(ACTION_TEXT[action.action], language),
                        evidence_references=action.evidence_ids,
                    )
                )
                refs.extend(action.evidence_ids)
        notices = sorted(set(context.notices) | set(extra_notices))
        if needs_inputs:
            summary = notice_text(extra_notices[0] if extra_notices else "MISSING_INPUTS", language)
            findings, recommendations, refs = [], [], []
        return AIExplanation.model_validate(
            dict(
                summary=summary,
                keyFindings=findings,
                recommendations=recommendations,
                warnings=[notice_text(code, language) for code in notices],
                assumptions=[
                    local(
                        (
                            "Numerical facts come from supplied deterministic results; "
                            "the model selects evidence and review templates.",
                            "संख्यात्मक तथ्य दिए गए गणना परिणामों से हैं; "
                            "मॉडल केवल साक्ष्य और समीक्षा टेम्पलेट चुनता है।",
                            "Numerical facts diye gaye deterministic results se hain; "
                            "model sirf evidence aur review templates chunta hai.",
                        ),
                        language,
                    )
                ],
                evidenceReferences=list(dict.fromkeys(refs)),
                facts=facts,
                language=language,
                provider="DETERMINISTIC" if reason else "AMAZON_BEDROCK",
                generationMode="DETERMINISTIC_FALLBACK" if reason else "BEDROCK",
                providerExecution=execution,
                fallbackReason=reason,
                tokenUsage=usage,
                contextFingerprint=context.fingerprint,
                omittedFactCount=context.omitted,
                requiresStructuredInputs=needs_inputs,
                suggestedCalculationEndpoint=calculation_endpoint,
                synthetic=context.synthetic,
                generatedAt=now,
            )
        )

    async def close(self) -> None:
        if self.provider is not None:
            await self.provider.close()
