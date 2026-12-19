"""Read-only grounded explanations; future production access must go through Node auth."""

from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException

from app.core.bedrock_config import Feature
from app.schemas.common import Success
from app.schemas.generative_ai import (
    AICapabilities,
    AIExplanation,
    AssistantRequest,
    ExplanationRequest,
)
from app.services.assistant_service import AssistantService
from app.services.generative_ai_service import GenerativeAIService

router = APIRouter(prefix="/api/v1/ai", tags=["Grounded NGO decision support"])


def get_service(request: Request) -> GenerativeAIService:
    service: GenerativeAIService | None = request.app.state.generative_ai_service
    if service is None:
        raise HTTPException(503)
    return service


Service = Annotated[GenerativeAIService, Depends(get_service)]


@router.get("/capabilities", response_model=Success[AICapabilities])
async def capabilities(service: Service) -> Success[AICapabilities]:
    return Success(
        message="Implemented AI capabilities; live AWS not verified", data=service.capabilities()
    )


def explanation_endpoint(
    feature: Feature,
) -> Callable[[ExplanationRequest, GenerativeAIService], Awaitable[Success[AIExplanation]]]:
    async def endpoint(body: ExplanationRequest, service: Service) -> Success[AIExplanation]:
        return Success(
            message="Grounded advisory explanation", data=await service.explain(body, feature)
        )

    endpoint.__name__ = "explain_" + feature.replace("-", "_")
    return endpoint


EXPLANATION_FEATURES: tuple[Feature, ...] = (
    "risk",
    "demand",
    "allocation",
    "simulation",
    "reallocation",
)
for _feature in EXPLANATION_FEATURES:
    router.add_api_route(
        "/explain/" + _feature,
        explanation_endpoint(_feature),
        methods=["POST"],
        response_model=Success[AIExplanation],
    )
router.add_api_route(
    "/action-plan",
    explanation_endpoint("action-plan"),
    methods=["POST"],
    response_model=Success[AIExplanation],
)


@router.post("/assistant", response_model=Success[AIExplanation])
async def assistant(body: AssistantRequest, service: Service) -> Success[AIExplanation]:
    return Success(
        message="Context-grounded advisory answer",
        data=await AssistantService(service).answer(body),
    )
