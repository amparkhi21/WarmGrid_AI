"""Deterministic explanations preserve unknown values and resource-specific units."""

from app.schemas.demand import ResourceDemand


def known(value: int | None) -> str:
    return str(value) if value is not None else "unknown"


def resource_explanation(row: ResourceDemand, hours: int) -> str:
    name = row.resource_type.value.lower()
    if row.current_net_demand is None:
        current = f"Current {name} net demand is unknown; inspect missing inputs."
    else:
        current = (
            f"Current {name}: required {row.current_required}, available {row.available_quantity}, "
            f"physical shortage {row.physical_shortage}, net demand {row.current_net_demand}."
        )
    if hours:
        current += (
            f" {hours}-hour {row.requirement_projection_source.lower()} planning: "
            f"required {known(row.projected_required)}, "
            f"eligible incoming {known(row.eligible_incoming_quantity)}, "
            f"net demand {known(row.projected_net_demand)}, "
            f"additional {known(row.additional_projected_demand)}."
        )
    if row.incoming_timing.conservative:
        current += " Conservative timing scenario excludes uncertain or out-of-window incoming."
    if row.weather_buffer_status == "APPLIED":
        current += (
            f" Separate prototype weather buffer {row.weather_buffer_quantity}; "
            f"adjusted net demand {row.weather_adjusted_net_demand}."
        )
    elif row.weather_buffer_status == "UNAVAILABLE":
        current += " Weather-adjusted planning is unavailable; base demand remains separate."
    return current
