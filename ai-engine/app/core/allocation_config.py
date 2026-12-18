"""Frozen prototype allocation policy; callers cannot override it in request bodies."""

import math
from typing import Annotated, Final, Literal, Self

from pydantic import ConfigDict, Field, model_validator

from app.schemas.common import ContractModel

ALLOCATION_VERSION: Final = "resource-allocation-v1.0.0"
BACKEND_PROPOSAL_LIMIT: Final = 1_000_000


class FrozenAllocationModel(ContractModel):
    model_config = ConfigDict(frozen=True)


class PriorityWeights(FrozenAllocationModel):
    risk: Annotated[float, Field(strict=True, ge=0, le=1)] = 0.60
    demand: Annotated[float, Field(strict=True, ge=0, le=1)] = 0.25
    proximity: Annotated[float, Field(strict=True, ge=0, le=1)] = 0.15

    @model_validator(mode="after")
    def normalized(self) -> Self:
        if not math.isclose(
            math.fsum((self.risk, self.demand, self.proximity)), 1, rel_tol=0, abs_tol=1e-9
        ):
            raise ValueError("Allocation weights must sum to one within 1e-9")
        return self


class AllocationConfig(FrozenAllocationModel):
    algorithm_version: Literal["resource-allocation-v1.0.0"] = ALLOCATION_VERSION
    weights: PriorityWeights = Field(default_factory=PriorityWeights)
    fairness_target_ratio: Annotated[float, Field(strict=True, ge=0, le=1)] = 0.20
    proximity_scale_km: Annotated[float, Field(strict=True, gt=0, le=100_000)] = 500.0
    max_snapshot_age_seconds: int = Field(default=900, ge=1, le=3600)
    max_clock_skew_seconds: int = Field(default=30, ge=0, le=300)
    max_shelters: int = Field(default=25, ge=1, le=25)
    max_centres: int = Field(default=50, ge=1, le=50)
    max_inventory_buckets: int = Field(default=300, ge=1, le=300)
    max_proposed_lines: int = Field(default=1500, ge=1, le=1500)
    allow_trusted_risk_snapshots: bool = False
    assumptions: tuple[str, ...] = (
        "Prototype priority weights and fairness targets are not empirically validated.",
        "Greedy allocation is a deterministic heuristic, not a guaranteed global optimum.",
        "Haversine is approximate great-circle distance, not driving distance or duration.",
        "Only supplied available stock is simulated; no stock is reserved or persisted.",
        "Node must authenticate inputs, reload snapshots and obtain NGO approval.",
    )
