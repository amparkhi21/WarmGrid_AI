"""Integer minimum targets and proportional Hamilton/largest-remainder budgets."""

from decimal import ROUND_CEILING, Decimal

from app.algorithms.demand_estimation import checked_quantity
from app.algorithms.risk_scoring import decimal_value


def fair_share_budgets(
    demands: dict[str, int], supply: int, ratio: float
) -> tuple[dict[str, int], dict[str, int]]:
    checked_quantity(supply)
    fraction = decimal_value(ratio)
    if not 0 <= fraction <= 1:
        raise ValueError("Fairness ratio outside 0..1")
    targets = {
        identifier: int(
            (Decimal(checked_quantity(demand)) * fraction).to_integral_value(rounding=ROUND_CEILING)
        )
        for identifier, demand in sorted(demands.items())
    }
    total = sum(targets.values())
    if total <= supply:
        return targets, dict(targets)
    budgets = {identifier: supply * target // total for identifier, target in targets.items()}
    order = sorted(
        targets, key=lambda identifier: (-(supply * targets[identifier] % total), identifier)
    )
    remainder = supply - sum(budgets.values())
    for identifier in order[:remainder]:
        budgets[identifier] += 1
    return targets, budgets
