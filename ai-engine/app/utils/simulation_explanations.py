"""Calculated scenario explanations, with no generative model or delivery claims."""

from app.schemas.simulation import SimulationResourceMetrics


def resource_explanations(
    before: SimulationResourceMetrics, after: SimulationResourceMetrics
) -> list[str]:
    resource = after.resource_type.value
    statements = []
    if (
        before.resource_coverage_percentage is not None
        and after.resource_coverage_percentage is not None
    ):
        delta = round(after.resource_coverage_percentage - before.resource_coverage_percentage, 4)
        statements.append(
            f"{resource}: recommended demand coverage {before.resource_coverage_percentage:g}% "
            f"-> {after.resource_coverage_percentage:g}% ({delta:+g} percentage points)."
        )
    else:
        statements.append(
            f"{resource}: coverage cannot be fully compared because demand is unknown."
        )
    if before.remaining_unmet_demand is not None and after.remaining_unmet_demand is not None:
        delta = after.remaining_unmet_demand - before.remaining_unmet_demand
        statements.append(
            f"{resource}: remaining demand after recommendations "
            f"{before.remaining_unmet_demand} -> {after.remaining_unmet_demand} "
            f"({delta:+d} units); "
            f"scenario unused stock {after.unused_inventory}."
        )
    if after.remaining_unmet_demand:
        statements.append(
            f"{resource} remains insufficient for shelters: "
            f"{', '.join(after.shelters_with_unmet_demand)}."
        )
    if before.total_required_resources != after.total_required_resources:
        statements.append(
            f"{resource}: projected requirement {before.total_required_resources} "
            f"-> {after.total_required_resources}; verified current requirement remains separate."
        )
    return statements
