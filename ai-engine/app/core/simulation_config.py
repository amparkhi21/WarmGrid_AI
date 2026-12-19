"""Bounded server policy for hypothetical planning; no expressions or persistence."""

from typing import Final, Literal

from pydantic import Field

from app.core.allocation_config import FrozenAllocationModel

SIMULATION_VERSION: Final = "what-if-simulation-v1.0.0"


class SimulationConfig(FrozenAllocationModel):
    algorithm_version: Literal["what-if-simulation-v1.0.0"] = SIMULATION_VERSION
    max_shelters: int = Field(default=25, ge=1, le=25)
    max_collection_centres: int = Field(default=25, ge=1, le=50)
    max_scenarios: int = Field(default=5, ge=1, le=5)
    max_modifications: int = Field(default=20, ge=1, le=20)
    max_compute_pairs: int = Field(default=45_000, ge=1, le=45_000)
    max_temperature_delta_celsius: float = Field(default=30.0, gt=0, le=30)
    supported_horizons: tuple[Literal[24, 48], ...] = (24, 48)
    assumptions: tuple[str, ...] = (
        "Every result is hypothetical, planning-only and never persisted or approved.",
        "All scenarios use one immutable baseline and one frozen source-weather snapshot.",
        "Temperature shifts apply equally to air and apparent temperatures; this is an assumption.",
        "Occupancy rounds HALF_UP; known vulnerability proportions round up and are capped.",
        "Occupancy changes preserve verified requirements; only explicit policies project need.",
        "Additional donations assume hypothetical centre receipt, not pending real donations.",
        "Unavailable centres retain existing stock and incoming commitments.",
        "Risk is computed before recommendations; simulated allocation is not physical receipt.",
        "Synthetic weather may support labelled simulation planning, never operational allocation.",
    )
