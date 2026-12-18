# Phase 06: allocation, reservation and changing demand

Implemented and verified on 18 December 2026 on `feature/backend`.
The integration branch `divide` was not switched to or modified. Existing
uncommitted Phase 04/05 work was preserved. All Phase 06 edits are inside backend/;
no frontend/, ai-engine/ or infrastructure definition changed. No commit, push,
merge, deployment, real AWS resource creation, database reset or data deletion
was performed. DynamoDB Local stays on port 8001.

## Files created and modified

Created 10 files:

- `src/validators/allocations.ts`
- `src/repositories/allocation-repository.ts`
- `src/services/allocation-service.ts`
- `src/services/allocation-calculations.ts`
- `src/routes/allocations.ts`
- `tests/helpers/allocations.ts`
- `tests/allocations.test.ts`
- `tests/integration/allocations.test.ts`
- `scripts/smoke-allocations.mjs`
- `PHASE06_REPORT.md`

Modified 16 files in this phase:

- `README.md`: complete Phase 06 API, concurrency, review and integration contract.
- `package.json`: smoke:allocations script; no new dependency.
- `src/app.ts`: register authenticated allocation routes and injectable service.
- `src/auth/roles.ts`: assigned allocation read permission for managers.
- `src/models/entities.ts`: compatible allocation metadata/states, delivery
  states and optional shelter requirementVersion.
- `src/models/inventory-movement.ts`: allocation references and category validation.
- `src/repositories/work-fences.ts`: APPROVED/canonical pending work recognition
  and optional compare-and-increment shelter commitment guard.
- `src/repositories/inventory-repository.ts`: clarify the legacy helper's internal role.
- `src/services/management-calculations.ts`: count APPROVED commitments once,
  preserve legacy incoming rules, handle canonical/cancelled delivery states.
- `src/services/management-service.ts`: persist/increment requirement revisions,
  preserve them across profile edits, expose revision in shelter/shortage DTOs.
- `src/database/verify.ts`: recognize new reservation and delivery states while
  retaining the historical stock ledger checks.
- `src/integrations/frontend-dto.ts`: compatible allocation plan projection and
  canonical-to-legacy delivery status projection.
- `src/routes/donations.ts`: share validated Idempotency-Key header parsing.
- `src/validators/donations.ts`, `src/services/donation-service.ts`: allocationId
  filtering in existing inventory movement history.
- `tests/integration/management.test.ts`: update the obsolete Phase 04 expectation
  for POST /allocations with an incomplete body from 404 to 400. All previous
  tests remain present; none were removed.

The other dirty/untracked files reported by git existed when this phase started.
PHASE05_REPORT.md and the existing donor/management smoke scripts were preserved.

## Implemented API and authorization

| Method | Path | Access |
| --- | --- | --- |
| POST | /api/v1/allocations | NGO_ADMIN |
| GET | /api/v1/allocations | NGO_ADMIN / assigned SHELTER_MANAGER |
| GET | /api/v1/allocations/review-required | Same scoped read access |
| GET | /api/v1/allocations/:id | Same scoped read access |
| GET | /api/v1/allocations/:id/validate | Same scoped read access |
| POST | /api/v1/allocations/:id/approve | NGO_ADMIN |
| POST | /api/v1/allocations/:id/reject | NGO_ADMIN |
| POST | /api/v1/allocations/:id/cancel | NGO_ADMIN |

DONOR/VOLUNTEER cannot access allocation management. Managers cannot mutate it
and cannot view unassigned/foreign shelter allocations; warehouse quantities
are hidden in manager validation responses. Standard response/error envelopes,
Bearer verification, active membership, role checks and local-demo restrictions
are reused. Missing and inaccessible records share 404 responses.

Proposals use collectionCentreId in requests/storage and centreId as an output
alias. Server-derived IDs, ownership, status, timestamps, recommendation source
and stock/version calculations cannot be supplied by HTTP clients. priorityScore
is an optional manual administrative value, not an AI calculation. The shared
service contract can accept a trusted internal AI origin; HTTP always uses MANUAL.
No AI generation is implemented.

## Database schema, lifecycle and atomic transactions

The same table and two GSIs are reused; no schema migration or historical rewrite
is needed. Optional new Allocation fields include priorityScore,
recommendationSource, explanation, createdBy, approvedBy/approvedAt,
cancelledBy/cancelledAt/cancellationReason, rejection metadata,
requirementVersion, inventoryVersion and deliveryId. Shelter adds optional
requirementVersion. New delivery states coexist with existing title-case states.
InventoryMovement accepts allocationId; donationId remains valid for donation
movements and is required for DONATION_RECEIVED. Reservation/release movements
require allocationId. No opening balance or historical movement is manufactured.

New lifecycle:

```text
PROPOSED -> APPROVED
PROPOSED -> REJECTED
PROPOSED -> CANCELLED
APPROVED -> CANCELLED  (unique matching, pending, unassigned delivery only)
```

Historical RESERVED remains stored unchanged and projects as APPROVED with
legacyStatus RESERVED. IN_TRANSIT/DELIVERED remain compatible and cannot be
cancelled here. Creating/rejecting/cancelling a proposal does not touch inventory.
Approval creates exactly one deterministic `DL-<allocationId>` PENDING task with
no volunteerId. Its fields use existing id/collectionCentreId conventions.

Approval is one TransactWrite containing allocation status/version conditions,
ACTIVE organization/actor and current role checks, shelter/centre version and
status conditions, inventory version/availability checks and replacement,
compare-and-advance demand guard, allocation approval, delivery insertion,
one STOCK_RESERVED movement, three audit records and any persistent keyed result.
Every item has one action, combining conditions with its Put/Update.

Eligible cancellation is one analogous transaction: exact allocation state/version,
sufficient reserved stock, exact pending delivery version with no volunteerId,
inventory restoration, allocation and delivery cancellation, guard advances,
one RESERVATION_RELEASED movement, audits and keyed result. Claimed/picked-up/
transit work cannot release stock. Entire transactions roll back on failed conditions.

The current shelter's version condition serializes approval with requirement
edits. The existing shelter ManagementFence revision is read strongly **before**
all organization/type-scoped primary allocation/delivery query pages. Commit
compares and increments that revision in one Update. All existing work writers
advance it, invalidating changes during validation. Allocations represent the
confirmed incoming commitments; their state and the guard change atomically.
The Phase 04 shortage function now includes APPROVED alongside legacy RESERVED
and IN_TRANSIT, without counting linked deliveries twice. Inconsistent/orphan
active work requires review before new approval. No GSI enforces demand and no
unrestricted table Scan is used. Stock/guard conflicts trigger fresh reads and
bounded retries, rather than replaying stale arithmetic.

Requirement edits increment a dedicated revision; physical shelter availability
edits use the same path. Profile edits preserve it. Old shelters use their record
version as the initial requirement revision until a managed write stores it.
Changed proposals require the current revision and explicit administrator
acknowledgeRequirementChange=true. Acknowledgement never bypasses stock/demand.

Review reports current revision, changed requirement explanation, combined excess,
suggested release/reassignment and NGO approval requirements. Suggestions divide
one group excess deterministically across commitments. Releasable work is considered
first; locked work suggests reassignment. No review read silently changes stock,
allocation status or delivery. Cancellation releases the whole allocation;
partial release and reassignment workflows are reserved for later phases.

## All eight mandatory concurrency results

All scenarios passed against real DynamoDB Local in a unique isolated table.

| Scenario | Observed assertions/result |
| --- | --- |
| A: stock 100, two requests of 70 | Exactly one 200 and one 409 INSUFFICIENT_STOCK; available 30, reserved 70, received 100; one pending task and one reservation movement |
| B: 20 approvals of 50 | Exactly one 200 and nineteen 409; available 50, reserved 50; stock version advances once; one delivery and one STOCK_RESERVED movement |
| C: two centres, one demand 100, requests 70 each | Exactly one 200 and one 409 INSUFFICIENT_DEMAND; combined reserved/incoming 70, net unmet 30 |
| D: 20 cancellations of approved 50 | Exactly one 200 and nineteen 409; available restored to 100, reserved 0, received unchanged; delivery CANCELLED and one release movement |
| E: demand 100, approval 80, reduction to 40 | Excess 40 and review-required detected; suggested release 40; approval/pending delivery and stock remain unchanged |
| F: approval versus requirement reduction | Reduction returns 200; approval either fails with no reservation or commits before reduction and exposes excess 40; every resulting state is reviewed and conservation holds |
| G: approval versus cancellation | Exactly one 200 and one 409; final APPROVED has one task/reservation or final CANCELLED has no task/reservation; allocation, stock and history agree |
| H: forced approval condition failure | Proposal remains PROPOSED; inventory, guard revision and audit rows unchanged; no delivery, movement or keyed result is written |

F/G intentionally validate both permitted serial orders instead of requiring the
thread scheduler to choose a particular winner. Their conditional assertions
inspect the actual persisted state after both requests complete.

Additional real database evidence:

- Eight concurrent keyed creations return one identical 201 proposal result.
- Twenty same-key concurrent approvals return identical successful responses
  with one mutation/task/movement; twenty same-key cancellations release once.
- A fresh service instance returns the original stored approval after cancellation.
- Reusing a key with another valid body conflicts. Create retries preserve the
  original proposal result after later state changes.
- A legacy reservation inserted between query and approval invalidates the guard
  and prevents over-allocation. Legacy RESERVED plus its delivery count once.
- Delivery assignment between validation and cancellation prevents stock release.
- Shelter/centre deactivation between validation and commit blocks approval.
- Approved/new pending work prevents facility deactivation; a permitted cancellation
  removes that active work without deleting history.
- Multiple allocations share a single excess-release suggestion total after
  requirement/physical-availability edits. Repeated reads return deterministic
  suggestions for unchanged data.

## Inventory conservation, regression and new tests

Approval: available -= Q, reserved += Q.
Cancellation: available += Q, reserved -= Q.
Neither changes received, inTransit or distributed quantities. Every tested
inventory record retained:

```text
received = available + reserved + inTransit + distributed
```

Negative quantities, frozen/mismatched stock and stale/invalid requests are rejected.
All historical Phase 05 stock/movement tests continue to pass.

| Automated suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Previous regression tests, including the updated endpoint-presence assertion | 418 | 0 | 0 |
| New allocation unit/authenticated HTTP tests | 53 | 0 | 0 |
| New allocation real DynamoDB integration tests | 27 | 0 | 0 |
| **Total** | **498** | **0** | **0** |

Final npm test: **353 passed in 8 files**. Final npm run test:integration:
**145 passed in 5 files**. Typecheck and production build both passed.

Coverage includes lifecycle, validation, missing/foreign references, privileged
fields/AI impersonation, frozen stock, authoritative stock/demand, manager
assignment/revocation and mutation denial, donor/volunteer denial, tenant
isolation, requirement revisions and acknowledgement, idempotency, duplicate
delivery/release prevention, all eight concurrency cases, audit correlation,
movement filtering, cursor scope, pagination, legacy projections, inconsistent
work review and sanitized failures. The internal future-AI source contract is
tested without any AI implementation.

Initial implementation runs identified and fixed TypeScript narrowing errors and
the obsolete Phase 04 expectation that the new allocation endpoint was absent.
These were intermediate failures; final results above have no failures/skips.

## HTTP smoke, build and SAM results

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Existing management HTTP smoke checks | 21 | 0 | 0 |
| Existing donation/inventory HTTP smoke checks | 27 | 0 | 0 |
| New allocation HTTP smoke checks | 31 | 0 | 0 |
| **Total actual HTTP checks** | **79** | **0** | **0** |

All smoke tests run the compiled app with real local demo authentication,
unique retained DynamoDB tables and temporary loopback listeners. Listeners
close afterward, signing keys stay in memory, and tokens are not printed.
Allocation smoke reserves 80, detects excess 40 after a requirement change,
releases 80 following explicit cancellation, restores initial inventory, creates
and cancels one pending task, and verifies exactly one reservation/release
movement plus idempotency/role checks. Its retained table is
`warmgrid-test-http-allocations-734ff199-fd89-4f36-bb6d-8cce54ff43de`.

Production npm run build: **passed**. SAM validate --lint against the unchanged
infrastructure/template.yaml: **passed**. No SAM build/deployment or AWS execution
is claimed. Source frontend/AI-engine files were not changed.

## Demo data preservation

Read-only verification reports the original **67 development records**: one
organization, 11 users, five shelters, three centres, 18 inventory rows, ten
donations, eight volunteers, four allocations, four deliveries and three audits.
Totals remain received 1,270; available 1,060; reserved 80; in transit 60;
distributed 70. All mutation tests target their own isolated tables.

The serialized full-record SHA-256 digest captured before Phase 06 is:
`062cbb25a9757d429454c9722078cae3ecc2a0da4475ad8b2b59b865a37bd907`.
The final full-record comparison returned the identical digest for all 67 rows;
every development record is unchanged. The final whitespace check passed and
the branch remains feature/backend.

## Exact PowerShell verification commands

From the repository root:

```powershell
Set-Location backend
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:verify
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run smoke:management
npm.cmd run smoke:donations
npm.cmd run smoke:allocations
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
npm.cmd run db:verify
```

## Frontend integration and remaining limitations

Inspected local origin/feature/frontend at
`d6103cf06c87169159d2361abe0a4732729c3ee4` without switching/fetching, including
api.ts, data.ts and main.tsx. The new projection preserves the existing plan's
`{shelter,quantity}` shape. The UI must replace local stock deduction/delivery
creation with explicit server proposals/approval, versioned Bearer requests,
envelope unwrapping, durable retry keys, requirement versions, review indicators
and explicit changed-requirement acknowledgement. Cancel requires a reason and
latest version. Refresh stock/shortages after success, avoid double-counting
incoming deliveries, and exclude cancelled tasks from pending queues. README
contains full payload examples, errors and interactive PowerShell requests.

No local implementation blocker remains. Limitations/unperformed checks:

- Live Cognito, cloud IAM execution, deployment/load testing and live frontend
  integration were not performed; these are not counted as skipped automated tests.
- Individual primary reads are strong, but reporting/list pages are not a shared
  immutable snapshot across concurrent changes. All mutations revalidate at commit.
- Work reads traverse tenant partitions, and a shelter's guard serializes its
  work changes across resources. Large deployments need targeted access patterns,
  maintained aggregates and contention/load measurements.
- Idempotency keys are optional; unkeyed creation cannot distinguish retry from
  another intended proposal. Stored successful results retain the Phase 05
  indefinite retention policy; cleanup requires an explicit duplicate/privacy design.
- Review suggestions are advisory, based on a stable deterministic ordering;
  NGO actions are required. Cancellation is whole-allocation only. Partial release,
  reassignment, claiming, pickup and completion remain future work.
- Legacy unknown ownership/decision/requirement metadata is not fabricated. Raw
  administrative database access and internal foundation primitives must not be
  exposed as workflow APIs; future business writers must use demand validation,
  guards and version conditions.
- No AI algorithms, volunteer claiming, pickup or delivery completion were added.
