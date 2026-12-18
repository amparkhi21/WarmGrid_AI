"""Backend-compatible, allocation-keyed commitment accounting; deliveries corroborate."""

from collections import defaultdict

from app.algorithms.demand_estimation import safe_sum
from app.algorithms.risk_scoring import resource_shortages
from app.core.risk_config import RiskConfig
from app.schemas.reallocation import (
    Commitment,
    DeliveryAllocation,
    DeliverySnapshot,
    ReallocationSnapshot,
)
from app.schemas.resources import ResourceType, Shelter

COMMITTED_STATES = {"APPROVED", "RESERVED", "IN_TRANSIT"}
ACTIVE_TASK_STATES = {"PENDING", "CLAIMED", "PICKED_UP", "IN_TRANSIT", "FAILED"}
TERMINAL_STATES = {"DELIVERED", "CANCELLED", "RETURNED"}


def matches(allocation: DeliveryAllocation, delivery: DeliverySnapshot) -> bool:
    return (
        allocation.organization_id == delivery.organization_id
        and allocation.id == delivery.allocation_id
        and allocation.shelter_id == delivery.shelter_id
        and allocation.collection_centre_id == delivery.centre_id
        and allocation.resource_type == delivery.resource_type
        and allocation.quantity == delivery.quantity
    )


def requirement_version(shelter: Shelter) -> int | None:
    return (
        shelter.requirement_version if shelter.requirement_version is not None else shelter.version
    )


def clean_shelter(shelter: Shelter) -> Shelter:
    """Derived views clear cached summaries only after validating the original summaries."""
    result = shelter.model_copy(deep=True)
    for row in result.requirements:
        row.confirmed_incoming_quantity = row.physical_shortage = row.net_unmet_demand = None
    return result


class CommitmentLedger:
    def __init__(self, source: ReallocationSnapshot, risk_config: RiskConfig) -> None:
        self.source = source
        self.allocations = {a.id: a for a in source.allocations}
        self.linked: dict[str, list[DeliverySnapshot]] = defaultdict(list)
        for delivery in source.deliveries:
            if delivery.deleted_at is None:
                self.linked[delivery.allocation_id].append(delivery)
        self.records: dict[str, Commitment] = {}
        self.totals: dict[tuple[str, ResourceType], int] = defaultdict(int)
        self.generations: dict[str, int] = defaultdict(int)
        self.issues: dict[tuple[str, ResourceType], list[str]] = defaultdict(list)
        for allocation in source.allocations:
            if allocation.deleted_at is not None or allocation.status not in COMMITTED_STATES:
                continue
            linked = self.linked.get(allocation.id, [])
            inconsistent = any(
                not matches(allocation, d) or d.canonical_status() in TERMINAL_STATES
                for d in linked
            )
            if len(linked) > 1 or inconsistent:
                self.issues[allocation.shelter_id, allocation.resource_type].append(
                    "COMMITMENT_INCONSISTENT"
                )
            if not inconsistent:
                record = Commitment(
                    allocation_id=allocation.id,
                    shelter_id=allocation.shelter_id,
                    resource_type=allocation.resource_type,
                    quantity=allocation.quantity,
                )
                self.records[allocation.id] = record
                self.totals[record.shelter_id, record.resource_type] += record.quantity
        for delivery in source.deliveries:
            if (
                delivery.deleted_at is not None
                or delivery.canonical_status() not in ACTIVE_TASK_STATES
            ):
                continue
            linked_allocation = self.allocations.get(delivery.allocation_id)
            if (
                linked_allocation is None
                or linked_allocation.deleted_at is not None
                or linked_allocation.status not in COMMITTED_STATES
            ):
                self.issues[delivery.shelter_id, delivery.resource_type].append(
                    "ORPHAN_ACTIVE_DELIVERY"
                )
        for shelter in source.shelters:
            if shelter.organization_id != source.organization_id:
                continue
            incoming = self.incoming(shelter.id) if source.commitment_snapshot_complete else None
            _, rows, _ = resource_shortages(shelter, incoming, risk_config)
            for row in rows:
                self.issues[shelter.id, row.resource_type].extend(row.issues)
        if source.confirmed_incoming is not None:
            supplied = {
                r.allocation_id: r
                for r in source.confirmed_incoming
                if not r.excluded_from_incoming
            }
            if set(supplied) != set(self.records) or any(
                (r.shelter_id, r.resource_type, r.quantity)
                != (
                    self.records[key].shelter_id,
                    self.records[key].resource_type,
                    self.records[key].quantity,
                )
                or r.collection_centre_id != self.allocations[key].collection_centre_id
                or r.status != self.allocations[key].status
                or (
                    r.delivery_id is not None
                    and (
                        len(self.linked.get(key, [])) != 1
                        or self.linked[key][0].delivery_id != r.delivery_id
                    )
                )
                or (
                    r.destination_revision is not None
                    and (
                        len(self.linked.get(key, [])) != 1
                        or self.linked[key][0].destination_revision != r.destination_revision
                    )
                )
                for key, r in supplied.items()
                if key in self.records
            ):
                for shelter in source.shelters:
                    for resource in ResourceType:
                        self.issues[shelter.id, resource].append("INCOMING_ATTESTATION_MISMATCH")
        self.initial_resource_totals = self.resource_totals()

    def incoming(self, shelter_id: str, excluding: str | None = None) -> dict[ResourceType, int]:
        values = {r: self.totals.get((shelter_id, r), 0) for r in ResourceType}
        own = self.records.get(excluding or "")
        if own is not None and own.shelter_id == shelter_id:
            values[own.resource_type] -= own.quantity
        return values

    def resource_totals(self) -> dict[ResourceType, int]:
        return {
            r: sum(record.quantity for record in self.records.values() if record.resource_type == r)
            for r in ResourceType
        }

    def transfer(self, allocation_id: str, target_id: str) -> None:
        record = self.records[allocation_id]
        if record.shelter_id == target_id:
            return
        original = record.shelter_id
        self.totals[original, record.resource_type] -= record.quantity
        self.totals[target_id, record.resource_type] += record.quantity
        record.shelter_id = target_id
        self.generations[original] += 1
        self.generations[target_id] += 1
        if self.resource_totals() != self.initial_resource_totals or any(
            q < 0 for q in self.totals.values()
        ):
            raise RuntimeError("Simulated commitment conservation failed")

    def ordered_records(self) -> list[Commitment]:
        return [self.records[key].model_copy(deep=True) for key in sorted(self.records)]

    def known_total(
        self, shelter_id: str, resource: ResourceType, excluding: str | None = None
    ) -> int | None:
        if not self.source.commitment_snapshot_complete:
            return None
        return safe_sum([self.incoming(shelter_id, excluding)[resource]])
