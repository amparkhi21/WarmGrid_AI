"""Bounded stateless intent routing; questions and history are never model instructions."""

import re

from app.core.bedrock_config import AIInputError, Feature
from app.schemas.generative_ai import AIExplanation, AssistantRequest
from app.schemas.resources import ResourceType
from app.services.generative_ai_service import GenerativeAIService


class AssistantService:
    def __init__(self, generation: GenerativeAIService) -> None:
        self.generation = generation

    async def answer(self, request: AssistantRequest) -> AIExplanation:
        if len(request.history) > self.generation.settings.ai_max_history_messages:
            raise AIInputError("History limit exceeded")
        # History is transport-compatible but never accepted as factual evidence.
        # Only a fixed intent is forwarded, never names, secrets or instructions in prose.
        question = request.question.casefold()
        if re.search(
            r"what (?:happens|if)|\bif\b|अगर|\bagar\b|donat|दान|simulate|calculate|गणना", question
        ):
            return await self.generation.explain(
                request,
                "assistant",
                extra_notices=("NEW_CALCULATION_REQUIRED",),
                needs_inputs=True,
                calculation_endpoint="/api/v1/simulation/run",
            )
        feature: Feature = "assistant"
        if re.search(r"reassign|rerout|realloc|delivery|डिलीवरी|गंतव्य", question):
            feature = "reallocation"
        elif re.search(r"allocat|fewer|आवंटन|kam (?:stock|resource)", question):
            feature = "allocation"
        elif re.search(r"risk|critical|attention|जोखिम|गंभीर|dhyaan", question):
            feature = "risk"
        elif re.search(
            r"blanket|demand|shortage|require|need|कंबल|ज़रूरत|आवश्यक|zaroor|chahiye", question
        ):
            feature = "demand"
        elif not re.search(r"summari|summary|relief|plan|सारांश|योजना|madad", question):
            return await self.generation.explain(
                request,
                "assistant",
                extra_notices=("QUESTION_UNSUPPORTED",),
                needs_inputs=True,
            )
        # Explicit IDs outside supplied evidence cannot be answered by selecting another shelter.
        requested = set(re.findall(r"\b(?:SH|DL|CC|AL)-[A-Za-z0-9_-]+\b", request.question, re.I))
        for risk in request.context.risks:
            if risk.shelter_name.casefold() in question:
                requested.add(risk.shelter_id)
        named = re.search(r"\b[Ss]helter\s+([A-Z0-9_-]+)\b", request.question)
        if named and not requested:
            return await self.generation.explain(
                request,
                feature,
                extra_notices=("QUESTION_UNSUPPORTED",),
                needs_inputs=True,
            )
        if requested:
            from app.services.context_builder import build_context

            context = build_context(
                request.context,
                feature,
                self.generation.settings,
                self.generation.clock.now(),
                subject_ids={i.casefold() for i in requested},
            )
            known = {f.subject_id.casefold() for f in context.facts()}
            if not {i.casefold() for i in requested} <= known:
                return await self.generation.explain(
                    request,
                    feature,
                    extra_notices=("QUESTION_UNSUPPORTED",),
                    needs_inputs=True,
                )
        resource_filter = None
        if feature in {"demand", "allocation"}:
            for resource, pattern in (
                (ResourceType.BLANKET, r"blanket|कंबल|kambal"),
                (ResourceType.JACKET, r"jacket|जैकेट"),
                (ResourceType.SWEATER, r"sweater|स्वेटर"),
                (ResourceType.GLOVES, r"glove|दस्ताने"),
                (ResourceType.SOCKS, r"sock|मोजे"),
            ):
                if re.search(pattern, question):
                    resource_filter = resource
                    break
        return await self.generation.explain(
            request,
            feature,
            subject_ids={i.casefold() for i in requested} if requested else None,
            resource_filter=resource_filter,
        )
