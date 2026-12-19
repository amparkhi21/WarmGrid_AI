"""Explicitly synthetic whole-bundle work snapshots, without volunteer identity."""

import copy
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.schemas.resources import ResourceType
from scripts.simulation_fixture import simulation_baseline
from scripts.weather_fixture import FIXTURE_TIME


def reallocation_snapshot(
    demands: tuple[int, ...] = (0, 70, 100, 30),
    quantities: tuple[int, ...] = (50,),
    *,
    status: str = "IN_TRANSIT",
    resource: ResourceType = ResourceType.BLANKET,
    now: datetime = FIXTURE_TIME,
) -> dict[str, Any]:
    source = simulation_baseline(demands, (100,), (resource,), now=now)
    for field in ("demandMode", "plans", "resourceTypes", "confirmedIncoming"):
        source.pop(field, None)
    for shelter in source["shelters"]:
        shelter.update(people=100, currentOccupancy=100, maxCapacity=100, vulnerablePopulation=75)
    source["shelters"][0].update(version=2, requirementVersion=2)
    source.update(
        commitmentSnapshotComplete=True, demonstrationOnly=True, allocations=[], deliveries=[]
    )
    before_pickup = status in {"PENDING", "CLAIMED", "Pending"}
    for index, quantity in enumerate(quantities):
        delivery_id, allocation_id = f"DL-{index:03d}", f"AL-{index:03d}"
        source["allocations"].append(
            dict(
                id=allocation_id,
                organizationId=source["organizationId"],
                collectionCentreId="CC-000",
                shelterId="SH-000",
                inventoryId=f"CC-000_{resource.value}",
                resourceType=resource.value,
                quantity=quantity,
                status="APPROVED" if before_pickup else "IN_TRANSIT",
                version=1,
                requirementVersion=1,
                inventoryVersion=1,
                deliveryId=delivery_id,
            )
        )
        source["deliveries"].append(
            dict(
                deliveryId=delivery_id,
                allocationId=allocation_id,
                organizationId=source["organizationId"],
                centreId="CC-000",
                shelterId="SH-000",
                resourceType=resource.value,
                quantity=quantity,
                status=status,
                version=1,
                allocationVersion=1,
                destinationRevision=1,
                requirementVersion=1,
                originalRequiredQuantity=quantity,
                pickupLocation=dict(
                    id="CC-000", name="Synthetic pickup centre", lat=28.6139, lng=77.209
                ),
                currentDestination=dict(
                    id="SH-000", name="Synthetic original destination", lat=28.6139, lng=77.209
                ),
                custodyStatus="AT_CENTRE" if before_pickup else "WITH_VOLUNTEER",
                isDemo=True,
            )
        )
    for bucket in source["inventory"]:
        bucket["reservedQuantity"] = sum(quantities) if before_pickup else 0
        bucket["inTransitQuantity"] = 0 if before_pickup else sum(quantities)
        bucket["receivedQuantity"] = 100 + sum(quantities)
    return source


def recommend_request(source=None, delivery_id="DL-000") -> dict[str, Any]:
    return dict(snapshot=source or reallocation_snapshot(), deliveryId=delivery_id)


def proposal(shelter_id="SH-001", **changes: Any) -> dict[str, Any]:
    body = dict(
        version=1,
        destinationRevision=1,
        allocationVersion=1,
        shelterId=shelter_id,
        requirementVersion=1,
        reason="Synthetic NGO review preview; no real action authorized",
    )
    body.update(changes)
    return body


def proposed_request(source=None, shelter_id="SH-001") -> dict[str, Any]:
    return dict(**recommend_request(source), proposedReassignment=proposal(shelter_id))


def write_examples() -> None:
    now = datetime.now(UTC)
    source = reallocation_snapshot(now=now)
    examples = {
        "mid-route-cancellation.json": recommend_request(source),
        "whole-bundle-alternatives.json": recommend_request(copy.deepcopy(source)),
        "no-eligible-destination.json": recommend_request(
            reallocation_snapshot((0, 25, 25), now=now)
        ),
        "competing-deliveries.json": dict(
            snapshot=reallocation_snapshot((0, 60), (50, 50), now=now),
            deliveryIds=["DL-001", "DL-000"],
        ),
        "same-shelter-reconfirmation.json": recommend_request(
            reallocation_snapshot((100, 70, 100), now=now)
        ),
        "partial-original-requirement.json": recommend_request(
            reallocation_snapshot((20, 70, 100), now=now)
        ),
        "simulate-reassignment.json": proposed_request(copy.deepcopy(source)),
        "validate-reassignment.json": proposed_request(copy.deepcopy(source)),
    }
    destination = Path(__file__).resolve().parents[1] / "examples" / "reallocation"
    destination.mkdir(parents=True, exist_ok=True)
    for name, body in examples.items():
        (destination / name).write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            dict(
                synthetic=True,
                demonstrationOnly=True,
                files=list(examples),
                directory=str(destination),
                generatedAt=now.isoformat(),
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    write_examples()
