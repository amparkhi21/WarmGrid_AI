"""Typed engine outputs in, evidence references out; no database records or tools."""

from typing import Annotated, Literal, Self

from pydantic import (
    AwareDatetime,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StringConstraints,
    model_validator,
)

from app.core.bedrock_config import Language
from app.schemas.allocation import AllocationResult
from app.schemas.common import ContractModel, Identifier
from app.schemas.demand import DemandEstimate
from app.schemas.reallocation import ReallocationBatchData, ReallocationRecommendation
from app.schemas.resources import ResourceType
from app.schemas.risk import RiskAssessment
from app.schemas.simulation import ShelterWeatherSnapshot, SimulationCompareData, SimulationRunData

ShortText = Annotated[
    str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=2000)
]
EvidenceId = Annotated[str, StringConstraints(strict=True, pattern=r"^F[0-9]{4}$")]
ActionCode = Literal[
    "REVIEW_PRIORITY",
    "REVIEW_SHORTAGE",
    "REVIEW_ALLOCATION",
    "REVIEW_SCENARIO",
    "REVIEW_REASSIGNMENT",
    "VERIFY_DATA",
]


class ExplanationContext(ContractModel):
    organization_id: Identifier
    synthetic: StrictBool = False
    risks: list[RiskAssessment] = Field(default_factory=list, max_length=25)
    demands: list[DemandEstimate] = Field(default_factory=list, max_length=25)
    allocation: AllocationResult | None = None
    simulation: SimulationRunData | SimulationCompareData | None = None
    reallocation: ReallocationRecommendation | ReallocationBatchData | None = None
    weather_snapshots: list[ShelterWeatherSnapshot] = Field(default_factory=list, max_length=25)


class ExplanationRequest(ContractModel):
    context: ExplanationContext
    language: Language | None = None


class HistoryMessage(ContractModel):
    role: Literal["user", "assistant"]
    content: ShortText


class AssistantRequest(ExplanationRequest):
    question: ShortText
    history: list[HistoryMessage] = Field(default_factory=list, max_length=6)


class EvidenceFact(ContractModel):
    evidence_id: EvidenceId
    subject_id: Identifier
    metric: str
    value: StrictInt | StrictFloat | str | None
    unit: str
    resource_type: ResourceType | None = None
    basis: Literal["CURRENT", "PROJECTED", "RECOMMENDED", "HYPOTHETICAL", "METADATA"]
    source_path: str
    as_of: AwareDatetime


class PlannedAction(ContractModel):
    action: ActionCode
    evidence_ids: list[EvidenceId] = Field(min_length=1, max_length=4)


class ExplanationPlan(ContractModel):
    summary_evidence_ids: list[EvidenceId] = Field(min_length=1, max_length=3)
    key_finding_evidence_ids: list[EvidenceId] = Field(min_length=1, max_length=8)
    recommendations: list[PlannedAction] = Field(min_length=1, max_length=5)

    @model_validator(mode="after")
    def unique_references(self) -> Self:
        lists = [self.summary_evidence_ids, self.key_finding_evidence_ids]
        lists.extend(a.evidence_ids for a in self.recommendations)
        if any(len(values) != len(set(values)) for values in lists):
            raise ValueError("Duplicate evidence reference")
        return self


class TokenUsage(ContractModel):
    input_tokens: Annotated[StrictInt, Field(ge=0)]
    output_tokens: Annotated[StrictInt, Field(ge=0)]
    total_tokens: Annotated[StrictInt, Field(ge=0)]

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if self.total_tokens < self.input_tokens + self.output_tokens:
            raise ValueError("Inconsistent provider usage")
        return self


class AdvisoryAction(ContractModel):
    priority: int
    action: ActionCode
    text: str
    evidence_references: list[EvidenceId]
    requires_human_approval: Literal[True] = True


class AIExplanation(ContractModel):
    summary: str
    key_findings: list[str]
    recommendations: list[AdvisoryAction]
    warnings: list[str]
    assumptions: list[str]
    evidence_references: list[EvidenceId]
    facts: list[EvidenceFact]
    requires_human_approval: Literal[True] = True
    advisory_only: Literal[True] = True
    grants_execution_permission: Literal[False] = False
    language: Language
    provider: Literal["AMAZON_BEDROCK", "DETERMINISTIC"]
    generation_mode: Literal["BEDROCK", "DETERMINISTIC_FALLBACK"]
    provider_execution: Literal["NOT_CALLED", "MOCKED", "UNVERIFIED_LIVE"]
    fallback_reason: str | None
    token_usage: TokenUsage | None
    context_fingerprint: str
    omitted_fact_count: int
    requires_structured_inputs: bool
    suggested_calculation_endpoint: str | None
    synthetic: bool
    generated_at: AwareDatetime


class AICapabilities(ContractModel):
    implemented_features: list[str]
    languages: list[Language]
    bedrock_implemented: Literal[True] = True
    bedrock_configured: bool
    bedrock_enabled: bool
    fallback_available: bool
    default_language: Language
    live_aws_verified: Literal[False] = False
    verification: Literal["MOCKED_ONLY"] = "MOCKED_ONLY"
    generation_style: Literal["EVIDENCE_SELECTION_WITH_CONTROLLED_MULTILINGUAL_TEMPLATES"] = (
        "EVIDENCE_SELECTION_WITH_CONTROLLED_MULTILINGUAL_TEMPLATES"
    )
    max_context_bytes: int
    max_request_bytes: int
    max_history_messages: int
    requires_backend_authentication: Literal[True] = True
    grants_execution_permission: Literal[False] = False
