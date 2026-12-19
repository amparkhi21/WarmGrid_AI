"""Heap candidates carry shelter generations to reject outdated demand priorities."""

import heapq
from dataclasses import dataclass, field
from decimal import Decimal

from app.algorithms.distance import proximity_score
from app.algorithms.risk_scoring import clamp_score, decimal_value, displayed
from app.core.allocation_config import AllocationConfig
from app.schemas.allocation import PriorityBreakdown


def priority_breakdown(
    risk: float, remaining: int, requirement: int, distance: float, config: AllocationConfig
) -> PriorityBreakdown:
    if not 0 <= decimal_value(risk) <= 100 or remaining < 0 or requirement < 0:
        raise ValueError("Invalid priority input")
    demand = clamp_score(Decimal(100) * remaining / requirement) if requirement else Decimal(0)
    proximity = decimal_value(proximity_score(distance, config.proximity_scale_km))
    parts = (
        decimal_value(risk) * decimal_value(config.weights.risk),
        demand * decimal_value(config.weights.demand),
        proximity * decimal_value(config.weights.proximity),
    )
    return PriorityBreakdown(
        risk_score=risk,
        remaining_demand_score=displayed(demand),
        proximity_score=displayed(proximity),
        risk_weight=config.weights.risk,
        demand_weight=config.weights.demand,
        proximity_weight=config.weights.proximity,
        risk_contribution=displayed(parts[0]),
        demand_contribution=displayed(parts[1]),
        proximity_contribution=displayed(parts[2]),
        priority_score=displayed(clamp_score(sum(parts))),
    )


@dataclass(order=True, frozen=True)
class Candidate:
    key: tuple[Decimal, float, Decimal, float, str, str, int]
    shelter_id: str = field(compare=False)
    centre_id: str = field(compare=False)
    generation: int = field(compare=False)
    distance: float = field(compare=False)
    priority: PriorityBreakdown = field(compare=False)


class PriorityQueue:
    def __init__(self) -> None:
        self.items: list[Candidate] = []

    def push(
        self,
        shelter_id: str,
        centre_id: str,
        generation: int,
        risk: float,
        remaining: int,
        requirement: int,
        distance: float,
        config: AllocationConfig,
    ) -> None:
        priority = priority_breakdown(risk, remaining, requirement, distance, config)
        ratio = Decimal(remaining) / requirement if requirement else Decimal(0)
        raw = (
            decimal_value(risk) * decimal_value(config.weights.risk)
            + clamp_score(100 * ratio) * decimal_value(config.weights.demand)
            + decimal_value(proximity_score(distance, config.proximity_scale_km))
            * decimal_value(config.weights.proximity)
        )
        key = (-raw, -risk, -ratio, distance, shelter_id, centre_id, generation)
        heapq.heappush(
            self.items, Candidate(key, shelter_id, centre_id, generation, distance, priority)
        )

    def pop(self) -> Candidate:
        return heapq.heappop(self.items)

    def __bool__(self) -> bool:
        return bool(self.items)
