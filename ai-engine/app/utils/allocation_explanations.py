"""Explanations are templates populated exclusively from calculated decisions."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.schemas.allocation import AllocationRecommendation


def allocation_explanation(line: AllocationRecommendation) -> str:
    p = line.priority
    return (
        f"Recommend {line.quantity} {line.resource_type.value} from {line.collection_centre_id} "
        f"to {line.shelter_id}; risk {line.risk_score:.2f} ({line.risk_classification}), "
        f"verified current net demand {line.verified_net_demand}, "
        f"plan demand {line.initial_plan_demand}, source available {line.available_source_stock}. "
        f"Approximate Haversine distance {line.distance_km:.3f} km. "
        f"First decision priority {p.priority_score:.2f}: risk {p.risk_contribution:.2f} + "
        f"remaining demand {p.demand_contribution:.2f} + proximity {p.proximity_contribution:.2f}. "
        f"Fair share {line.fair_share_contribution}; greedy priority "
        f"{line.priority_allocation_contribution}; final source available "
        f"{line.remaining_source_inventory}, shelter unmet {line.remaining_shelter_demand}. "
        f"Each decision is traced separately. Inventory version {line.inventory_version}; "
        f"requirement version {line.requirement_version}; algorithm {line.algorithm_version}. "
        f"{'Planning only. ' if line.planning_only else ''}"
        "Simulated recommendation; Node revalidation and NGO approval required."
    )
