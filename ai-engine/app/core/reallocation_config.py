"""Frozen prototype ranking policy; reassignment authorization remains in Node."""

from typing import Final, Literal

from pydantic import Field

from app.core.allocation_config import FrozenAllocationModel, PriorityWeights

REALLOCATION_VERSION: Final = "delivery-reallocation-v1.0.0"


class ReallocationConfig(FrozenAllocationModel):
    algorithm_version: Literal["delivery-reallocation-v1.0.0"] = REALLOCATION_VERSION
    weights: PriorityWeights = Field(
        default_factory=lambda: PriorityWeights(risk=0.50, demand=0.30, proximity=0.20)
    )
    proximity_scale_km: float = Field(default=500.0, gt=0, le=100_000)
    max_shelters: int = Field(default=25, ge=1, le=25)
    max_deliveries: int = Field(default=25, ge=1, le=25)
    max_pair_evaluations: int = Field(default=625, ge=1, le=625)
    max_work_records: int = Field(default=10_000, ge=1, le=10_000)
    max_snapshot_age_seconds: int = Field(default=900, ge=1, le=3600)
    max_clock_skew_seconds: int = Field(default=30, ge=0, le=300)
    max_coordinate_age_seconds: int = Field(default=300, ge=1, le=3600)
    max_coordinate_accuracy_meters: float = Field(default=1000.0, gt=0, le=100_000)
    assumptions: tuple[str, ...] = (
        "Read-only recommendations never authorize or submit a reassignment.",
        "Whole bundles only; no splitting, warehouse changes or physical receipt is simulated.",
        "Prototype 0.50/0.30/0.20 weights are not empirically validated or globally optimal.",
        "Unavailable distance contributes zero proximity for all candidates without reweighting.",
        "Haversine is approximate great-circle distance, not driving distance or travel time.",
        "Batch delivery order is delivery ID ascending; "
        "temporary commitments are not reservations.",
        "Node must reload snapshots and revalidate NGO_ADMIN, versions, "
        "demand, custody and guards.",
    )
