"""Pure whole-bundle advice over an immutable snapshot and temporary commitments."""

from dataclasses import dataclass
from datetime import datetime

from pydantic import TypeAdapter

from app.algorithms.allocation import risk_reasons
from app.algorithms.demand_estimation import estimate_demand
from app.algorithms.reallocation_commitments import (
    CommitmentLedger,
    clean_shelter,
    matches,
    requirement_version,
)
from app.algorithms.rerouting_priority import distance_origin, rank_candidates
from app.algorithms.risk_scoring import assess_shelter
from app.algorithms.simulation import canonical_json, fingerprint
from app.core.allocation_config import AllocationConfig
from app.core.demand_config import DemandConfig
from app.core.reallocation_config import ReallocationConfig
from app.core.risk_config import RiskConfig
from app.schemas.common import MAX_SAFE_INTEGER
from app.schemas.demand import DemandEstimate, DemandIncoming, ShelterDemandPlan
from app.schemas.reallocation import (
    BackendReassignmentPayload,
    CommitmentShelterMetrics,
    DeliverySnapshot,
    OriginalRequirementReview,
    ReallocationBatchData,
    ReallocationCandidate,
    ReallocationMetadata,
    ReallocationRecommendation,
    ReallocationSnapshot,
    ReallocationValidationData,
    ReassignmentSimulation,
    RecommendationStatus,
)
from app.schemas.resources import ResourceType
from app.schemas.simulation import ShelterWeatherSnapshot
from app.utils.reallocation_explanations import reallocation_explanation

WEATHER_ADAPTER = TypeAdapter(list[ShelterWeatherSnapshot])


@dataclass(frozen=True)
class ReallocationPolicies:
    reallocation: ReallocationConfig
    risk: RiskConfig
    demand: DemandConfig

    def configuration_json(self) -> bytes:
        return canonical_json(
            {
                "reallocation": self.reallocation.model_dump(mode="json"),
                "risk": self.risk.model_dump(mode="json"),
                "demand": self.demand.model_dump(mode="json"),
            }
        )


@dataclass(frozen=True)
class FrozenReallocationSnapshot:
    source_json: bytes
    weather_json: bytes
    configuration_json: bytes
    snapshot_version: str
    evaluation_at: datetime

    def source(self) -> ReallocationSnapshot:
        return ReallocationSnapshot.model_validate_json(self.source_json)


def freeze_reallocation(
    source: ReallocationSnapshot,
    weather: list[ShelterWeatherSnapshot],
    policies: ReallocationPolicies,
    now: datetime,
) -> FrozenReallocationSnapshot:
    copied = source.model_copy(deep=True)
    for field, key in (
        ("shelters", "id"),
        ("collection_centres", "id"),
        ("inventory", "id"),
        ("allocations", "id"),
        ("deliveries", "delivery_id"),
        ("latest_delivery_versions", "delivery_id"),
        ("risk_snapshots", "shelter_id"),
        ("weather_snapshots", "shelter_id"),
    ):
        getattr(copied, field).sort(key=lambda item: getattr(item, key))
    if copied.candidate_shelter_ids is not None:
        copied.candidate_shelter_ids.sort()
    if copied.confirmed_incoming is not None:
        copied.confirmed_incoming.sort(key=lambda r: r.allocation_id)
    for shelter in copied.shelters:
        shelter.requirements.sort(key=lambda r: list(ResourceType).index(r.resource_type))
    source_json = canonical_json(copied.model_dump(mode="json"))
    weather_json = canonical_json(
        [r.model_dump(mode="json") for r in sorted(weather, key=lambda r: r.shelter_id)]
    )
    configuration = policies.configuration_json()
    evaluation = source.snapshot_generated_at if source.demonstration_only else now
    return FrozenReallocationSnapshot(
        source_json,
        weather_json,
        configuration,
        fingerprint(source_json + weather_json + configuration),
        evaluation,
    )


class ReallocationEngine:
    def __init__(
        self,
        frozen: FrozenReallocationSnapshot,
        policies: ReallocationPolicies,
        generated_at: datetime,
    ) -> None:
        if frozen.configuration_json != policies.configuration_json():
            raise ValueError("Policy differs from the frozen reallocation baseline")
        self.frozen, self.policies, self.now = frozen, policies, generated_at
        self.source = frozen.source()
        self.config = policies.reallocation
        self.reference = frozen.evaluation_at
        self.shelters = {s.id: s for s in self.source.shelters}
        self.centres = {c.id: c for c in self.source.collection_centres}
        self.deliveries = {d.delivery_id: d for d in self.source.deliveries}
        self.weather = {
            w.shelter_id: w.weather for w in WEATHER_ADAPTER.validate_json(frozen.weather_json)
        }
        self.ledger = CommitmentLedger(self.source, policies.risk)
        self.cache: dict[tuple[str, int, str | None], DemandEstimate] = {}
        self.inventory_fingerprint = fingerprint(
            canonical_json([i.model_dump(mode="json") for i in self.source.inventory])
        )
        self.scoring = AllocationConfig(
            weights=self.config.weights,
            proximity_scale_km=self.config.proximity_scale_km,
            max_snapshot_age_seconds=self.config.max_snapshot_age_seconds,
            max_clock_skew_seconds=self.config.max_clock_skew_seconds,
        )

    def metadata(self) -> ReallocationMetadata:
        return ReallocationMetadata(
            organization_id=self.source.organization_id,
            snapshot_generated_at=self.source.snapshot_generated_at,
            snapshot_age_seconds=round(
                (self.now - self.source.snapshot_generated_at).total_seconds(), 3
            ),
            snapshot_version=self.frozen.snapshot_version,
            weather_snapshot_version=fingerprint(self.frozen.weather_json),
            configuration_version=fingerprint(self.frozen.configuration_json),
            demonstration_only=self.source.demonstration_only,
            planning_only=self.planning_only(),
            commitment_snapshot_complete=self.source.commitment_snapshot_complete,
        )

    def planning_only(self) -> bool:
        return (
            self.source.demonstration_only
            or any(d.is_demo for d in self.source.deliveries)
            or any(
                s.is_demo
                for s in self.source.shelters
                if s.organization_id == self.source.organization_id
            )
            or any(c.is_demo for c in self.source.collection_centres)
            or any(i.is_demo for i in self.source.inventory)
            or any(
                w and (w.is_synthetic or w.source == "SYNTHETIC_FIXTURE")
                for sid, w in self.weather.items()
                if sid in self.shelters
                and self.shelters[sid].organization_id == self.source.organization_id
            )
        )

    def source_reasons(self) -> list[str]:
        reasons = []
        age = (self.reference - self.source.snapshot_generated_at).total_seconds()
        if age > self.config.max_snapshot_age_seconds:
            reasons.append("STALE_SOURCE_SNAPSHOT")
        if age < -self.config.max_clock_skew_seconds:
            reasons.append("FUTURE_SOURCE_SNAPSHOT")
        if not self.source.commitment_snapshot_complete:
            reasons.append("INCOMPLETE_COMMITMENT_SNAPSHOT")
        if self.planning_only() and not self.source.demonstration_only:
            reasons.append("DEMONSTRATION_MODE_REQUIRED")
        return reasons

    def demand(self, shelter_id: str, excluding: str | None = None) -> DemandEstimate:
        own = self.ledger.records.get(excluding or "")
        excluding = excluding if own is not None and own.shelter_id == shelter_id else None
        key = shelter_id, self.ledger.generations[shelter_id], excluding
        if key not in self.cache:
            shelter = clean_shelter(self.shelters[shelter_id])
            totals = (
                self.ledger.incoming(shelter_id, excluding)
                if self.source.commitment_snapshot_complete
                else None
            )
            weather = self.weather.get(shelter_id)
            risk = assess_shelter(
                shelter,
                totals,
                weather,
                self.policies.risk,
                self.source.forecast_hours,
                self.reference,
            )
            records = (
                None
                if totals is None
                else [
                    DemandIncoming.model_validate(
                        dict(
                            allocationId=r.allocation_id,
                            organizationId=self.source.organization_id,
                            shelterId=shelter_id,
                            collectionCentreId=self.ledger.allocations[
                                r.allocation_id
                            ].collection_centre_id,
                            resourceType=r.resource_type,
                            quantity=r.quantity,
                            status=self.ledger.allocations[r.allocation_id].status,
                        )
                    )
                    for r in self.ledger.records.values()
                    if r.shelter_id == shelter_id and r.allocation_id != excluding
                ]
            )
            self.cache[key] = estimate_demand(
                shelter,
                ShelterDemandPlan(shelter_id=shelter_id),
                records,
                risk,
                self.policies.demand,
                0,
                self.source.snapshot_generated_at,
                self.reference,
            )
        return self.cache[key]

    def delivery_reasons(self, delivery: DeliverySnapshot) -> list[str]:
        reasons = list(self.source_reasons())
        status = delivery.canonical_status()
        if delivery.deleted_at is not None:
            reasons.append("DELETED_DELIVERY")
        if status == "FAILED":
            reasons.append("FAILED_REQUIRES_PHYSICAL_RETURN_WORKFLOW")
        elif status not in {"PENDING", "CLAIMED", "PICKED_UP", "IN_TRANSIT"}:
            reasons.append("DELIVERY_STATE_NOT_ELIGIBLE")
        if delivery.status == "Pending" and delivery.has_assigned_volunteer is None:
            reasons.append("UNKNOWN_LEGACY_ASSIGNMENT")
        if delivery.has_assigned_volunteer is not None and (
            (status == "PENDING" and delivery.has_assigned_volunteer)
            or (
                status in {"CLAIMED", "PICKED_UP", "IN_TRANSIT"}
                and not delivery.has_assigned_volunteer
            )
        ):
            reasons.append("ASSIGNMENT_STATE_MISMATCH")
        expected_custody = (
            "WITH_VOLUNTEER" if status in {"PICKED_UP", "IN_TRANSIT", "FAILED"} else "AT_CENTRE"
        )
        if status in {
            "PENDING",
            "CLAIMED",
            "PICKED_UP",
            "IN_TRANSIT",
        } and delivery.custody_status not in {None, expected_custody}:
            reasons.append("CUSTODY_STATE_MISMATCH")
        allocation = self.ledger.allocations.get(delivery.allocation_id)
        if allocation is None:
            reasons.append("MISSING_LINKED_ALLOCATION")
        else:
            if allocation.deleted_at is not None or not matches(allocation, delivery):
                reasons.append("ALLOCATION_DELIVERY_MISMATCH")
            if len(self.ledger.linked.get(allocation.id, [])) != 1:
                reasons.append("AMBIGUOUS_LINKED_DELIVERIES")
            if (
                allocation.delivery_id is not None
                and allocation.delivery_id != delivery.delivery_id
            ):
                reasons.append("ALLOCATION_DELIVERY_REFERENCE_MISMATCH")
            allowed = (
                {"APPROVED", "RESERVED"} if status in {"PENDING", "CLAIMED"} else {"IN_TRANSIT"}
            )
            if allocation.status not in allowed:
                reasons.append("ALLOCATION_STATE_NOT_ELIGIBLE")
            if allocation.version != delivery.allocation_version:
                reasons.append("STALE_ALLOCATION_VERSION")
            if (
                delivery.requirement_version is not None
                and delivery.requirement_version != allocation.requirement_version
            ):
                reasons.append("CAPTURED_REQUIREMENT_VERSION_MISMATCH")
            if allocation.version == MAX_SAFE_INTEGER:
                reasons.append("VERSION_OVERFLOW")
        if delivery.allocation_version is None or delivery.destination_revision is None:
            reasons.append("MISSING_DELIVERY_VERSION_METADATA")
        if (
            delivery.version == MAX_SAFE_INTEGER
            or delivery.destination_revision == MAX_SAFE_INTEGER
        ):
            reasons.append("VERSION_OVERFLOW")
        if (
            delivery.shelter_id not in self.shelters
            or self.shelters[delivery.shelter_id].organization_id != self.source.organization_id
        ):
            reasons.append("MISSING_OR_FOREIGN_ORIGINAL_SHELTER")
        if delivery.centre_id not in self.centres:
            reasons.append("MISSING_SOURCE_CENTRE")
        if delivery.current_destination and delivery.current_destination.id not in {
            None,
            delivery.shelter_id,
        }:
            reasons.append("DESTINATION_LOCATION_REFERENCE_MISMATCH")
        if delivery.pickup_location and delivery.pickup_location.id not in {
            None,
            delivery.centre_id,
        }:
            reasons.append("PICKUP_LOCATION_REFERENCE_MISMATCH")
        observation = next(
            (
                v
                for v in self.source.latest_delivery_versions
                if v.delivery_id == delivery.delivery_id
            ),
            None,
        )
        if observation is not None:
            age = (self.reference - observation.observed_at).total_seconds()
            if (
                not -self.config.max_clock_skew_seconds
                <= age
                <= self.config.max_snapshot_age_seconds
            ):
                reasons.append("STALE_VERSION_OBSERVATION")
            if (
                observation.version,
                observation.allocation_version,
                observation.destination_revision,
            ) != (delivery.version, delivery.allocation_version, delivery.destination_revision):
                reasons.append("STALE_DELIVERY_OR_DESTINATION_REVISION")
        return sorted(set(reasons))

    def candidate(
        self, shelter_id: str, delivery: DeliverySnapshot, *, require_risk: bool = True
    ) -> ReallocationCandidate:
        result = ReallocationCandidate(shelter_id=shelter_id, eligibility="INELIGIBLE", reasons=[])
        shelter = self.shelters.get(shelter_id)
        if shelter is None:
            result.reasons = ["UNKNOWN_SHELTER"]
            return result
        if shelter.organization_id != self.source.organization_id:
            result.reasons = ["CROSS_ORGANIZATION"]
            return result
        if shelter.status != "ACTIVE":
            result.reasons = ["INACTIVE_SHELTER"]
            return result
        estimate = self.demand(shelter_id, delivery.allocation_id)
        row = next(r for r in estimate.resources if r.resource_type == delivery.resource_type)
        result.verified_requirement, result.available_shelter_resources = (
            row.current_required,
            row.available_quantity,
        )
        result.requirement_version = requirement_version(shelter)
        result.confirmed_incoming_excluding_reviewed = self.ledger.known_total(
            shelter_id, delivery.resource_type, delivery.allocation_id
        )
        result.net_demand_excluding_reviewed = row.current_net_demand
        issues = [
            *self.source_reasons(),
            *self.ledger.issues.get((shelter_id, delivery.resource_type), []),
        ]
        if result.requirement_version is None or shelter.version is None:
            issues.append("MISSING_SHELTER_VERSION")
        if row.current_required is None or row.current_net_demand is None:
            issues.append("UNKNOWN_VERIFIED_DEMAND")
        if issues:
            result.eligibility, result.reasons = "MANUAL_REVIEW", sorted(set(issues))
            result.net_demand_excluding_reviewed = None
            return result
        assert row.current_net_demand is not None
        if row.current_net_demand < delivery.quantity:
            result.reasons = ["INSUFFICIENT_WHOLE_BUNDLE_DEMAND"]
            return result
        result.can_accept_whole_bundle = True
        result.remaining_demand_after_bundle = row.current_net_demand - delivery.quantity
        risk = estimate.risk_context
        result.risk_score, result.risk_classification = risk.risk_score, risk.classification
        if require_risk:
            if any(self.ledger.issues.get((shelter_id, resource)) for resource in ResourceType):
                issues.append("INCOMPATIBLE_RESOURCE_RISK_CONTEXT")
            if shelter.people == 0:
                issues.append("EMPTY_SHELTER_REQUIRES_REVIEW")
            issues.extend(
                risk_reasons(
                    estimate,
                    self.scoring,
                    self.reference,
                    _simulation_only=self.source.demonstration_only,
                )
            )
            weather = self.weather.get(shelter_id)
            if weather and (weather.latitude != shelter.lat or weather.longitude != shelter.lng):
                issues.append("WEATHER_LOCATION_MISMATCH")
            cached = next(
                (r for r in self.source.risk_snapshots if r.shelter_id == shelter_id), None
            )
            if cached is not None and (
                cached.shelter_version != shelter.version
                or cached.requirement_version != shelter.requirement_version
                or cached.algorithm_version != self.policies.risk.algorithm_version
            ):
                issues.append("INCOMPATIBLE_RISK_SNAPSHOT")
        result.eligibility = "MANUAL_REVIEW" if issues else "ELIGIBLE"
        result.reasons = sorted(set(issues))
        return result

    def original_review(self, delivery: DeliverySnapshot) -> OriginalRequirementReview | None:
        shelter = self.shelters.get(delivery.shelter_id)
        if shelter is None or shelter.organization_id != self.source.organization_id:
            return None
        row = next(
            r
            for r in self.demand(shelter.id, delivery.allocation_id).resources
            if r.resource_type == delivery.resource_type
        )
        issues = self.ledger.issues.get((shelter.id, delivery.resource_type), [])
        net = (
            None
            if issues or not self.source.commitment_snapshot_complete
            else row.current_net_demand
        )
        allocation = self.ledger.allocations.get(delivery.allocation_id)
        captured = (
            delivery.requirement_version
            if delivery.requirement_version is not None
            else (allocation.requirement_version if allocation else None)
        )
        current = requirement_version(shelter)
        return OriginalRequirementReview(
            original_required_quantity=delivery.original_required_quantity,
            updated_required_quantity=row.current_required,
            available_shelter_resources=row.available_quantity,
            incoming_including_reviewed=self.ledger.known_total(shelter.id, delivery.resource_type),
            incoming_excluding_reviewed=self.ledger.known_total(
                shelter.id, delivery.resource_type, delivery.allocation_id
            ),
            net_demand_excluding_reviewed=net,
            needed_portion_of_bundle=None if net is None else min(net, delivery.quantity),
            recorded_requirement_version=captured,
            current_requirement_version=current,
            requirement_changed=None
            if captured is None or current is None
            else captured != current,
        )

    def shelter_metrics(self, shelter_id: str, resource: ResourceType) -> CommitmentShelterMetrics:
        estimate = self.demand(shelter_id)
        row = next(r for r in estimate.resources if r.resource_type == resource)
        return CommitmentShelterMetrics(
            shelter_id=shelter_id,
            resource_type=resource,
            physical_shortage=row.physical_shortage,
            confirmed_incoming=self.ledger.known_total(shelter_id, resource),
            net_unmet_demand=row.current_net_demand,
            risk_score=estimate.risk_context.risk_score,
            risk_classification=estimate.risk_context.classification,
        )

    def simulate_transfer(
        self, delivery: DeliverySnapshot, target_id: str
    ) -> ReassignmentSimulation:
        record = self.ledger.records[delivery.allocation_id]
        original = record.shelter_id
        ids = sorted({original, target_id})
        before = [self.shelter_metrics(sid, record.resource_type) for sid in ids]
        try:
            self.ledger.transfer(record.allocation_id, target_id)
            after = [self.shelter_metrics(sid, record.resource_type) for sid in ids]
        finally:
            self.ledger.transfer(record.allocation_id, original)
        fingerprint_after = fingerprint(
            canonical_json([i.model_dump(mode="json") for i in self.source.inventory])
        )
        if fingerprint_after != self.inventory_fingerprint:
            raise RuntimeError("Warehouse snapshot mutated")
        old = next(r for r in before if r.shelter_id == original).net_unmet_demand
        new = next(r for r in after if r.shelter_id == original).net_unmet_demand
        moved = delivery.quantity if target_id != original else 0
        return ReassignmentSimulation(
            before_shelter_id=original,
            after_shelter_id=target_id,
            quantity=delivery.quantity,
            resource_type=delivery.resource_type,
            before=before,
            after=after,
            source_commitment_released=moved,
            target_commitment_added=moved,
            inventory_fingerprint_before=self.inventory_fingerprint,
            inventory_fingerprint_after=fingerprint_after,
            pickup_location=delivery.pickup_location,
            custody_status=delivery.custody_status,
            delivery_status_before=delivery.status,
            delivery_status_after=delivery.status,
            original_unmet_demand_increase=None
            if old is None or new is None
            else max(0, new - old),
            warnings=[
                "Only incoming commitments move; resources are not received or returned.",
                "Risk changes reflect hypothetical incoming commitments, "
                "not reduced physical exposure.",
            ],
        )

    def payload(
        self, delivery: DeliverySnapshot, target: str, reason: str
    ) -> BackendReassignmentPayload:
        revision = requirement_version(self.shelters[target])
        assert (
            delivery.destination_revision is not None
            and delivery.allocation_version is not None
            and revision is not None
        )
        return BackendReassignmentPayload(
            version=delivery.version,
            destination_revision=delivery.destination_revision,
            allocation_version=delivery.allocation_version,
            shelter_id=target,
            requirement_version=revision,
            reason=reason[:1000],
        )

    def recommend(self, delivery_id: str) -> ReallocationRecommendation:
        delivery = self.deliveries.get(delivery_id)
        result = ReallocationRecommendation(
            delivery_id=delivery_id,
            allocation_id=delivery.allocation_id if delivery else None,
            current_shelter_id=delivery.shelter_id if delivery else None,
            recommended_shelter_id=None,
            recommendation_status=RecommendationStatus.INSUFFICIENT_DATA,
            resource_type=delivery.resource_type if delivery else None,
            quantity=delivery.quantity if delivery else None,
            delivery_version=delivery.version if delivery else None,
            allocation_version=delivery.allocation_version if delivery else None,
            destination_revision=delivery.destination_revision if delivery else None,
            original_requirement=None,
            ranked_alternatives=[],
            excluded_candidates=[],
            manual_review_candidates=[],
            distance_origin=None,
            priority_breakdown=None,
            proposed_reassignment=None,
            simulation=None,
            explanation="",
            reasons=[],
            warnings=list(self.config.assumptions),
            trade_offs=[],
            planning_only=self.planning_only(),
            algorithm_version=self.config.algorithm_version,
            generated_at=self.now,
            snapshot_metadata=self.metadata(),
        )
        if delivery is None:
            result.reasons = ["UNKNOWN_DELIVERY"]
        else:
            result.reasons = self.delivery_reasons(delivery)
            result.original_requirement = self.original_review(delivery)
            if result.reasons:
                result.recommendation_status = RecommendationStatus.MANUAL_REVIEW_REQUIRED
            else:
                origin = distance_origin(
                    delivery, self.centres.get(delivery.centre_id), self.config, self.reference
                )
                result.distance_origin = origin
                result.warnings.extend(origin.warnings)
                candidate_ids = self.source.candidate_shelter_ids or list(self.shelters)
                for sid in sorted(candidate_ids):
                    if sid == delivery.shelter_id:
                        continue
                    candidate = self.candidate(sid, delivery)
                    if candidate.eligibility == "ELIGIBLE":
                        result.ranked_alternatives.append(candidate)
                    elif candidate.eligibility == "MANUAL_REVIEW":
                        result.manual_review_candidates.append(candidate)
                    else:
                        result.excluded_candidates.append(candidate)
                result.ranked_alternatives = rank_candidates(
                    result.ranked_alternatives,
                    origin,
                    {sid: (s.lat, s.lng) for sid, s in self.shelters.items()},
                    self.config,
                )
                review = result.original_requirement
                if (
                    review is None
                    or review.net_demand_excluding_reviewed is None
                    or review.current_requirement_version is None
                ):
                    result.reasons = ["UNKNOWN_ORIGINAL_DEMAND_OR_REVISION"]
                elif (
                    self.shelters[delivery.shelter_id].status != "ACTIVE"
                    and review.net_demand_excluding_reviewed > 0
                ):
                    result.recommendation_status = RecommendationStatus.MANUAL_REVIEW_REQUIRED
                    result.reasons = ["INACTIVE_ORIGINAL_REQUIRES_REVIEW"]
                elif review.net_demand_excluding_reviewed >= delivery.quantity:
                    if review.requirement_changed is None:
                        result.reasons = ["UNKNOWN_CAPTURED_REQUIREMENT_REVISION"]
                    elif review.requirement_changed:
                        current = self.candidate(delivery.shelter_id, delivery, require_risk=False)
                        if current.eligibility == "ELIGIBLE":
                            result.recommendation_status = (
                                RecommendationStatus.RECONFIRM_CURRENT_DESTINATION
                            )
                            result.recommended_shelter_id = delivery.shelter_id
                        else:
                            result.reasons = current.reasons
                    else:
                        result.recommendation_status = RecommendationStatus.KEEP_CURRENT_DESTINATION
                        result.recommended_shelter_id = delivery.shelter_id
                elif review.net_demand_excluding_reviewed > 0:
                    result.recommendation_status = RecommendationStatus.MANUAL_REVIEW_REQUIRED
                    result.reasons = ["PARTIAL_ORIGINAL_NEED_WOULD_BE_WORSENED"]
                    result.trade_offs.append(
                        f"Moving all {delivery.quantity} units would leave "
                        f"{review.net_demand_excluding_reviewed} units of original net need; "
                        "splitting is unsupported."
                    )
                elif result.ranked_alternatives:
                    result.recommendation_status = RecommendationStatus.REASSIGNMENT_RECOMMENDED
                    result.recommended_shelter_id = result.ranked_alternatives[0].shelter_id
                    result.priority_breakdown = result.ranked_alternatives[0].priority_breakdown
                elif result.manual_review_candidates:
                    result.reasons = ["CANDIDATE_DATA_REQUIRES_REVIEW"]
                else:
                    result.recommendation_status = RecommendationStatus.NO_ELIGIBLE_DESTINATION
                    result.reasons = ["NO_SINGLE_SHELTER_CAN_ACCEPT_WHOLE_BUNDLE"]
                    result.trade_offs.append(
                        "Multiple partial needs cannot be combined by splitting this delivery."
                    )
                if (
                    result.recommended_shelter_id is not None
                    and result.recommendation_status
                    != RecommendationStatus.KEEP_CURRENT_DESTINATION
                ):
                    result.proposed_reassignment = self.payload(
                        delivery,
                        result.recommended_shelter_id,
                        f"Review {delivery.delivery_id}: {result.recommendation_status.value}; "
                        f"whole bundle {delivery.quantity} {delivery.resource_type.value}; "
                        "NGO approval and fresh revalidation required.",
                    )
                    result.simulation = self.simulate_transfer(
                        delivery, result.recommended_shelter_id
                    )
        result.explanation = reallocation_explanation(result)
        if self.source.demonstration_only:
            result.warnings.append(
                "DEMONSTRATION_ONLY: historical hypothetical preview; "
                "the payload is not approval or evidence of current live conditions."
            )
        return result

    def batch(self, delivery_ids: list[str]) -> ReallocationBatchData:
        if len(set(delivery_ids)) != len(delivery_ids):
            raise ValueError("Duplicate reviewed delivery")
        recommendations = []
        for identifier in sorted(delivery_ids):
            result = self.recommend(identifier)
            recommendations.append(result)
            if result.recommendation_status == RecommendationStatus.REASSIGNMENT_RECOMMENDED:
                assert (
                    result.allocation_id is not None and result.recommended_shelter_id is not None
                )
                self.ledger.transfer(result.allocation_id, result.recommended_shelter_id)
        return ReallocationBatchData(
            recommendations=recommendations,
            processing_order=sorted(delivery_ids),
            simulated_commitments=self.ledger.ordered_records(),
            warnings=list(self.config.assumptions),
            snapshot_metadata=self.metadata(),
            algorithm_version=self.config.algorithm_version,
            generated_at=self.now,
        )

    def validate(
        self, delivery_id: str, proposal: BackendReassignmentPayload, *, simulate: bool = False
    ) -> ReallocationValidationData:
        delivery = self.deliveries.get(delivery_id)
        reasons = ["UNKNOWN_DELIVERY"] if delivery is None else self.delivery_reasons(delivery)
        target = None
        review = None
        simulation = None
        warnings = list(self.config.assumptions)
        if delivery is not None:
            review = self.original_review(delivery)
            if review is None or review.net_demand_excluding_reviewed is None:
                warnings.append(
                    "Original demand is unknown; absence of harm cannot be certified. "
                    "Human review and authoritative backend validation remain required."
                )
            if (proposal.version, proposal.destination_revision, proposal.allocation_version) != (
                delivery.version,
                delivery.destination_revision,
                delivery.allocation_version,
            ):
                reasons.append("PROPOSAL_VERSION_MISMATCH")
            target = self.candidate(proposal.shelter_id, delivery, require_risk=False)
            if target.eligibility != "ELIGIBLE":
                reasons.extend(target.reasons)
            if proposal.requirement_version != target.requirement_version:
                reasons.append("TARGET_REQUIREMENT_VERSION_MISMATCH")
            if (
                review is not None
                and review.needed_portion_of_bundle
                and proposal.shelter_id != delivery.shelter_id
            ):
                warnings.append(
                    f"Original shelter still needs {review.needed_portion_of_bundle} units; "
                    "this proposed full transfer needs explicit human trade-off review."
                )
            if not reasons and simulate:
                simulation = self.simulate_transfer(delivery, proposal.shelter_id)
        return ReallocationValidationData(
            delivery_id=delivery_id,
            proposed_shelter_id=proposal.shelter_id,
            valid=not reasons,
            reasons=sorted(set(reasons)),
            warnings=warnings,
            original_requirement=review,
            target=target,
            simulation=simulation,
            snapshot_metadata=self.metadata(),
            algorithm_version=self.config.algorithm_version,
            generated_at=self.now,
        )
