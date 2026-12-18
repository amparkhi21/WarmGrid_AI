"""Deterministic review text populated from actual whole-bundle calculations."""

from app.schemas.reallocation import ReallocationRecommendation


def reallocation_explanation(result: ReallocationRecommendation) -> str:
    base = (
        f"Delivery {result.delivery_id}, allocation {result.allocation_id}, "
        f"{result.quantity} {result.resource_type}: {result.recommendation_status.value}. "
    )
    original = result.original_requirement
    if original is not None:
        base += (
            f"Current destination {result.current_shelter_id}: prior required "
            f"{original.original_required_quantity}, "
            f"updated required {original.updated_required_quantity}, "
            f"available {original.available_shelter_resources}, incoming excluding this bundle "
            f"{original.incoming_excluding_reviewed}, net demand excluding this bundle "
            f"{original.net_demand_excluding_reviewed}; requirement revision "
            f"{original.recorded_requirement_version} -> {original.current_requirement_version}. "
        )
    target = next(
        (r for r in result.ranked_alternatives if r.shelter_id == result.recommended_shelter_id),
        None,
    )
    if target is not None:
        base += (
            f"Recommend whole-bundle target {target.shelter_id}, verified net demand "
            f"{target.net_demand_excluding_reviewed}, winter risk {target.risk_score} "
            f"({target.risk_classification}), priority {target.priority_score}; "
            f"approximate Haversine distance {target.distance_km} km. "
        )
    if result.distance_origin is not None:
        base += (
            f"Distance reference: {result.distance_origin.label}; "
            f"uncertain={result.distance_origin.uncertain}. "
        )
    if result.priority_breakdown is not None:
        p = result.priority_breakdown
        base += (
            f"Priority contributions: risk {p.risk_contribution}, "
            f"remaining demand {p.demand_contribution}, proximity {p.proximity_contribution}. "
        )
    if result.ranked_alternatives:
        base += (
            "Ranked whole-bundle alternatives: "
            + ", ".join(
                f"{c.shelter_id} (net {c.net_demand_excluding_reviewed}, "
                f"priority {c.priority_score})"
                for c in result.ranked_alternatives
            )
            + ". "
        )
    if result.excluded_candidates:
        base += (
            "Excluded: "
            + "; ".join(
                f"{c.shelter_id}: {', '.join(c.reasons)}" for c in result.excluded_candidates
            )
            + ". "
        )
    if result.manual_review_candidates:
        base += (
            "Candidate data requiring review: "
            + "; ".join(
                f"{c.shelter_id}: {', '.join(c.reasons)}" for c in result.manual_review_candidates
            )
            + ". "
        )
    if result.reasons:
        base += "Review reasons: " + ", ".join(result.reasons) + ". "
    if result.trade_offs:
        base += " ".join(result.trade_offs) + " "
    return base + (
        f"Algorithm {result.algorithm_version}. Recommendation only; no stock, custody or delivery "
        "has changed. NGO_ADMIN authorization and fresh backend "
        "transactional validation are required."
    )
