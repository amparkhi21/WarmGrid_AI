"""Shared normalized components, explicit distance uncertainty and deterministic ranking."""

from datetime import datetime
from decimal import Decimal

from app.algorithms.distance import haversine_km, proximity_score
from app.algorithms.priority_queue import priority_breakdown
from app.algorithms.risk_scoring import clamp_score, decimal_value
from app.core.allocation_config import AllocationConfig
from app.core.reallocation_config import ReallocationConfig
from app.schemas.reallocation import DeliverySnapshot, DistanceOrigin, ReallocationCandidate
from app.schemas.resources import CollectionCentre


def distance_origin(
    delivery: DeliverySnapshot,
    centre: CollectionCentre | None,
    config: ReallocationConfig,
    now: datetime,
) -> DistanceOrigin:
    warnings = []
    fix = delivery.current_coordinates
    if fix is not None:
        age = (now - fix.observed_at).total_seconds()
        if -config.max_clock_skew_seconds <= age <= config.max_coordinate_age_seconds and (
            fix.accuracy_meters is None
            or fix.accuracy_meters <= config.max_coordinate_accuracy_meters
        ):
            if fix.accuracy_meters is None:
                warnings.append("Coordinate accuracy was not supplied.")
            return DistanceOrigin(
                kind="FRESH_DELIVERY_COORDINATES",
                lat=fix.lat,
                lng=fix.lng,
                label="Fresh caller-supplied delivery coordinates, not independently verified GPS",
                uncertain=fix.accuracy_meters is None,
                coordinate_age_seconds=age,
                warnings=warnings,
            )
        warnings.append(
            "Stale, future or insufficiently accurate delivery coordinates "
            "were not used as current position."
        )
    if delivery.canonical_status() in {"PENDING", "CLAIMED"} and centre is not None:
        return DistanceOrigin(
            kind="COLLECTION_CENTRE_BEFORE_PICKUP",
            lat=centre.lat,
            lng=centre.lng,
            label="Collection centre reference before pickup",
            uncertain=False,
            warnings=warnings,
        )
    reference = delivery.approximate_reference_location
    if reference is not None:
        warnings.append("Approximate reference is not the volunteer's actual current location.")
        return DistanceOrigin(
            kind="APPROXIMATE_REFERENCE",
            lat=reference.lat,
            lng=reference.lng,
            label=reference.label,
            uncertain=True,
            warnings=warnings,
        )
    warnings.append(
        "No reliable current position; zero proximity for every candidate, weights unchanged."
    )
    return DistanceOrigin(
        kind="UNAVAILABLE",
        lat=None,
        lng=None,
        label="Current delivery location unavailable",
        uncertain=True,
        warnings=warnings,
    )


def rank_candidates(
    candidates: list[ReallocationCandidate],
    origin: DistanceOrigin,
    coordinates: dict[str, tuple[float, float]],
    config: ReallocationConfig,
) -> list[ReallocationCandidate]:
    scoring = AllocationConfig(weights=config.weights, proximity_scale_km=config.proximity_scale_km)
    keys: dict[str, tuple[Decimal, float, Decimal, float, str]] = {}
    for candidate in candidates:
        assert (
            candidate.risk_score is not None and candidate.net_demand_excluding_reviewed is not None
        )
        assert candidate.verified_requirement is not None
        lat, lng = coordinates[candidate.shelter_id]
        distance = (
            None
            if origin.lat is None or origin.lng is None
            else haversine_km(origin.lat, origin.lng, lat, lng)
        )
        scored_distance = config.proximity_scale_km if distance is None else distance
        priority = priority_breakdown(
            candidate.risk_score,
            candidate.net_demand_excluding_reviewed,
            candidate.verified_requirement,
            scored_distance,
            scoring,
        )
        ratio = (
            Decimal(candidate.net_demand_excluding_reviewed) / candidate.verified_requirement
            if candidate.verified_requirement
            else Decimal(0)
        )
        raw = (
            decimal_value(candidate.risk_score) * decimal_value(config.weights.risk)
            + clamp_score(100 * ratio) * decimal_value(config.weights.demand)
            + decimal_value(proximity_score(scored_distance, config.proximity_scale_km))
            * decimal_value(config.weights.proximity)
        )
        candidate.distance_km = None if distance is None else round(distance, 6)
        candidate.distance_uncertain = origin.uncertain
        candidate.priority_score, candidate.priority_breakdown = priority.priority_score, priority
        keys[candidate.shelter_id] = (
            -raw,
            -candidate.risk_score,
            -ratio,
            float("inf") if distance is None else distance,
            candidate.shelter_id,
        )
    return sorted(candidates, key=lambda candidate: keys[candidate.shelter_id])
