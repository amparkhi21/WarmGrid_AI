# Phase 07: volunteers, delivery lifecycle and destination reassignment

Implemented and verified locally on 18 December 2026 on `feature/backend`.
Stopped after Phase 07. The integration branch `divide` was not switched to or
modified. Existing Phase 04/05/06 working-tree changes were preserved. All edits
are inside backend/. No frontend/, ai-engine/ or infrastructure definition was
changed. No commit, push, merge, deployment, real AWS resource creation, database
reset or physical deletion was performed. DynamoDB Local remains on port 8001.

## Files created and modified

Created 10 files:

- `src/models/delivery-history.ts`
- `src/repositories/delivery-workflow-repository.ts`
- `src/services/delivery-service.ts`
- `src/services/delivery-calculations.ts`
- `src/validators/deliveries.ts`
- `src/routes/deliveries.ts`
- `tests/deliveries.test.ts`
- `tests/integration/deliveries.test.ts`
- `scripts/smoke-deliveries.mjs`
- `PHASE07_REPORT.md`

Modified 13 files:

- `README.md`: current volunteer/delivery APIs, confirmation protocol, custody,
  reassignment, permissions, errors, payloads, frontend guidance and commands.
- `package.json`: smoke:deliveries command; no dependency added.
- `src/app.ts`: authenticated volunteer/delivery routers and injectable service.
- `src/auth/roles.ts`: advertise new volunteer/self-service and delivery permissions.
- `src/models/entities.ts`: optional volunteer assignment/custody/count/preference
  fields, OFFLINE availability, delivery request/timestamp/custody/destination
  fields and FAILED/RETURNED states, retaining historical schemas.
- `src/models/inventory-movement.ts`: physical movement delivery references.
- `src/repositories/work-fences.ts`: failed custody remains active work.
- `src/repositories/allocation-repository.ts`: record history for newly created
  and cancelled delivery tasks in the existing allocation transaction.
- `src/services/management-calculations.ts`, `src/services/allocation-calculations.ts`:
  recognize returned work while retaining failed incoming/custody accounting.
- `src/database/verify.ts`: support failure/return states without altering the ledger.
- `src/validators/donations.ts`, `src/services/donation-service.ts`: deliveryId
  filtering in the existing inventory movement API.

All previous test files and smoke scripts were preserved. Other dirty/untracked
files in git were present at phase start. PHASE05_REPORT.md, PHASE06_REPORT.md,
the existing low-level delivery claim primitive and frontend projection helpers
were not changed in this phase.

## Implemented endpoints

| Method | Path | Access |
| --- | --- | --- |
| GET | /api/v1/volunteers | NGO_ADMIN |
| GET | /api/v1/volunteers/me | VOLUNTEER |
| GET | /api/v1/volunteers/:id | NGO_ADMIN or same volunteer |
| PATCH | /api/v1/volunteers/me/availability | VOLUNTEER |
| GET | /api/v1/volunteers/me/deliveries | VOLUNTEER, own active tasks |
| GET | /api/v1/volunteers/me/history | VOLUNTEER, own history |
| GET | /api/v1/deliveries | Admin / assigned manager / volunteer own or eligible preview |
| GET | /api/v1/deliveries/available | Same read scope, eligible pending tasks |
| GET | /api/v1/deliveries/review-required | Same scope; volunteer own affected tasks |
| GET | /api/v1/deliveries/:id | Scoped participant or minimal eligible pending preview |
| POST | /api/v1/deliveries/:id/claim | VOLUNTEER |
| POST | /api/v1/deliveries/:id/unclaim | Assigned volunteer |
| POST | /api/v1/deliveries/:id/pickup | Assigned volunteer requests; NGO_ADMIN confirms |
| POST | /api/v1/deliveries/:id/start-transit | Assigned volunteer |
| POST | /api/v1/deliveries/:id/complete | Assigned volunteer requests; current assigned manager/admin confirms |
| POST | /api/v1/deliveries/:id/fail | Assigned volunteer |
| POST | /api/v1/deliveries/:id/return | Assigned volunteer requests; NGO_ADMIN confirms physical return |
| POST | /api/v1/deliveries/:id/reassign | NGO_ADMIN |
| GET | /api/v1/deliveries/:id/history | Scoped participants; no pre-assignment access |
| GET | /api/v1/deliveries/:id/alternatives | Scoped participants; minimal target suggestions |

All 20 requested endpoints are implemented. DONOR has no access. Managers are
limited to currently assigned shelters and cannot perform volunteer/centre
actions or reroute. Volunteer identity/organization is derived from authentication
and the unique tenant-local profile. Pre-assignment previews omit addresses,
coordinates, internal allocation/organization/volunteer IDs and history. Current
assignment/recipient authorization is checked again in conditional transactions.

## Schema and assignment implementation

The existing table, tenant/type key architecture and two GSIs are reused. No
migration/backfill, historical counter rewrite or manufactured history was run.
Volunteer supports AVAILABLE/BUSY/OFFLINE and retains INACTIVE for compatibility.
Optional fields: activeDeliveryId, custodyDeliveryId, completedDeliveryCount and
availabilityAfterDelivery. Legacy counters derive from existing delivered rows
until written by a real authorized operation; inactive legacy profiles cannot
self-reactivate. BUSY availability changes only the post-task preference and
never clear assignment or custody.

Delivery retains original fields/statuses and adds destinationRevision,
originalShelterId, claim/pickup/transit/delivery/failure/return timestamps,
confirmation request metadata, failureReason, custodyStatus and confirmedBy.
Canonical legacy projections: Pending/unassigned -> PENDING, Pending/assigned
-> CLAIMED, In transit -> IN_TRANSIT, Delivered -> DELIVERED. Unknown old
timestamps/history are not invented. Existing pure frontend projections remain.

New logical record families in the same table:

- `ORG#<org>#TYPE#VolunteerAssignment` / `<trusted userId>`: persistent exclusive
  assignment guard with volunteerId/activeDeliveryId and revision. It has no TTL
  that could release a physical resource automatically.
- `ORG#<org>#TYPE#DeliveryHistory` / `<timestamp>#<eventId>`: event, delivery/
  allocation IDs, actor/volunteer, from/to status, current/previous destination,
  revision, reason, timestamp and correlation. New Phase 06 task creation and
  cancellation now write this history atomically, without backfilling old tasks.

Physical movements include allocationId/deliveryId and enforce both references.
The existing movement-history API accepts deliveryId filtering. Claiming performs
one transaction over exact pending delivery/version/no-assignment conditions,
approved allocation/active facility checks, demand review and shelter revision,
AVAILABLE volunteer/version, trusted-user assignment guard, history, audit and
any persistent idempotency result. The delivery becomes CLAIMED and volunteer
BUSY together, without touching inventory. One user cannot claim five tasks,
and 20 users cannot share one task. Withdrawal clears assignment before pickup
without releasing the approved stock reservation.

## Lifecycle, physical confirmation and accounting

```text
PENDING -> CLAIMED -> PICKED_UP -> IN_TRANSIT -> DELIVERED
CLAIMED -> PENDING
PICKED_UP or IN_TRANSIT -> FAILED -> RETURNED
PENDING -> CANCELLED through existing allocation cancellation
```

DELIVERED, CANCELLED and RETURNED are terminal. All state-changing delivery
requests carry exact version/destinationRevision; clients cannot supply raw
status, volunteer identity, ownership, timestamps or resource quantities.

Pickup/complete/return use the same endpoint for request and confirmation. The
assigned volunteer first requests with confirm omitted/false. This writes the
request, history/audit and delivery version, with no stock/custody release. An
authorized admin/recipient then sends the latest version/revision and confirm:true.
Pickup and physical return require NGO_ADMIN; receipt accepts NGO_ADMIN or the
current destination's assigned SHELTER_MANAGER. Requests must originate from the
current volunteer. Volunteers cannot self-confirm; admins cannot initiate pickup
without that request. This is an authorized physical-handoff attestation workflow.

Confirmed pickup moves reserved -> inTransit, changes allocation to IN_TRANSIT,
marks PICKED_UP and establishes profile/task custody in one transaction.
Starting transit only records state/time. Confirmed receipt moves inTransit ->
distributed, increases shelter resource availability/requirement revision,
marks allocation/task DELIVERED, ends incoming commitment, clears custody and
assignment, restores availability preference and increments completed count once.
The allocation leaves incoming in the same operation that physical stock arrives.

Failure records reason/time/volunteer/resource/original destination and keeps
stock inTransit, allocation IN_TRANSIT, volunteer BUSY and custody held.
Only authorized physical return moves inTransit -> available, cancels the
remaining allocation commitment and clears assignment/custody. Failed work
cannot be unclaimed or silently rerouted/restocked. Return does not increment
completedDeliveryCount.

All transactions combine conditions with the relevant entity Put/Update, check
versions, preserve the shared facility guard protocol, and include movements,
history, audits and any keyed result. No item is addressed by two actions in
the same transaction. Failed conditions roll back all effects.

```text
received = available + reserved + inTransit + distributed
```

Claim/unclaim/request/transit/failure/reroute do not move inventory. Pickup:
reserved -= Q, inTransit += Q. Delivery: inTransit -= Q, distributed += Q.
Physical return: inTransit -= Q, available += Q. All quantities remain
non-negative; total received is unchanged. Frozen/missing/insufficient accounted
stock fails without partial effects. Custody persists until physical resolution.

## Dynamic reassignment

Phase 06 reviews flag changed/excess commitments and affected deliveries. Current
eligible alternatives use whole-bundle net unmet demand in the same organization,
with active target shelters and consistent commitments. No AI ranking or silent
split/reroute is performed. Reassignment/reconfirmation is NGO_ADMIN only and
supports PENDING, CLAIMED, PICKED_UP or IN_TRANSIT. FAILED requires return.

One transaction validates current allocation/delivery versions, source/target
shelter records, target requirement revision and sufficient demand; conditionally
advances both shelter demand guards; moves the allocation/task destination;
increments destinationRevision; clears old handoff requests; and records previous/
new destination, history, audit and keyed result. The allocation row transfers
the confirmed incoming commitment, atomically releasing the original and
establishing the target. No warehouse quantities, pickup state or custody change.
Competing centres cannot overbook target demand. An old destination completion
fails; the volunteer refreshes and requests recipient confirmation again.

Targeting the same shelter explicitly reconfirms an NGO-reviewed requirement
revision if the complete bundle still fits. Review never silently changes
approved quantities. Whole-bundle reassignment is the only rerouting mode.

## Mandatory real DynamoDB Local concurrency results

| Scenario | Passed result |
| --- | --- |
| A: 20 volunteers, one task | One 200 and nineteen 409; one assigned BUSY volunteer, all other volunteers AVAILABLE; inventory unchanged |
| B: one volunteer, five tasks | One 200 and four 409; one assignment; four tasks remain PENDING |
| C: 20 authorized pickup confirmations | One 200 and nineteen 409; one PICKED_UP movement; stock moves reserved -> transit once; custody is assigned |
| D: 20 authorized completions | One 200 and nineteen 409; shelter receives 40 once; one delivered movement; completed count 1; incoming becomes 0 |
| E: claim versus cancellation | One 200 and one 409; final CLAIMED retains reserved stock/BUSY volunteer, or CANCELLED restores stock and leaves volunteer AVAILABLE |
| F: pickup versus unclaim | One 200 and one 409; either PICKED_UP has assigned custody/transit stock or PENDING has no assignment and stock stays reserved |
| G: demand A 50 -> 0, B needs 50 | Authorized reroute changes destination/revision and incoming A 50 -> 0 / B 0 -> 50; warehouse stock and volunteer custody unchanged |
| H: reassignment versus completion | One initial 200 and one 409; no receipt at two shelters; stale destination is rejected; if reroute wins, fresh request/confirmation delivers only to the new shelter |
| I: 20 physical return confirmations | One 200 and nineteen 409; stock restored once to available 100, transit 0; one return movement; task RETURNED and allocation CANCELLED |
| J: full lifecycle from 100 | Approval 60 available/40 reserved; claim unchanged; pickup 60 available/40 transit; transit unchanged; receipt 60 available/40 distributed; shelter receives 40 once |

E/F/H assert both permitted serial orders, inspecting actual final persisted
records instead of requiring the scheduler to choose a particular winner.
All ten scenarios passed on real DynamoDB Local using isolated tables.

Additional coverage passed for offline preference, denied self-confirmation,
wrong volunteer/role/recipient access, current manager revocation during commit,
failure custody, repeated keyed operations, fresh-instance replay after later
transitions, rollback of stock/allocation/volunteer/history/audit/guard/result,
competing reroutes for one target demand, whole-bundle refusal, same-destination
NGO reconfirmation, minimal previews, history/audit correlation, legacy records,
tenant/cursor isolation and conservation across all test inventory buckets.

## Regression, new tests, smoke, build and SAM

| Automated suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Existing regression tests | 498 | 0 | 0 |
| New Phase 07 unit/authenticated HTTP tests | 29 | 0 | 0 |
| New Phase 07 real database integration tests | 23 | 0 | 0 |
| **All automated tests** | **550** | **0** | **0** |

Final npm test: 382 tests in 9 files passed. Final npm run test:integration:
168 tests in 6 files passed. Typecheck and production TypeScript build passed.
No existing test file needed modification and no automated test was removed.
The delivery integration HTTP tests use real database memberships/bindings and
cryptographic Cognito-compatible token verification against an offline test JWKS;
they do not claim live Cognito execution.

| Compiled authenticated HTTP smoke suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Existing management | 21 | 0 | 0 |
| Existing donation/inventory | 27 | 0 | 0 |
| Existing allocation | 31 | 0 | 0 |
| New delivery/volunteer | 53 | 0 | 0 |
| **Total actual HTTP smoke checks** | **132** | **0** | **0** |

Delivery smoke uses the compiled app and actual demo authentication with fresh
trusted synthetic membership in a unique retained local table. It records 100
received via donation APIs, delivers 40 after rerouting, picks up/fails/returns
another 20, and finishes with 60 available / 40 distributed / 0 reserved / 0 transit.
It verifies role boundaries, minimal previews, keys, destination revision, history,
completed count and conservation. Its retained table is
`warmgrid-test-http-deliveries-932c7671-29d3-4849-aecb-114ca0e671db`.
All smoke listeners use ephemeral loopback ports and close afterward; no tokens
or signing keys are printed. The original demo volunteer's historical assignment
is not reset to make smoke tests work.

SAM validate --lint against the unchanged infrastructure/template.yaml passed.
No SAM build/deployment or AWS resource execution is claimed. All completed
verification reported above passed; there were no failed or skipped final tests.

## Existing demo records

Read-only verification still reports **67 records**: one organization, 11 users,
five shelters, three centres, 18 inventory rows, ten donations, eight volunteers,
four allocations, four deliveries and three audits. Inventory remains received
1,270; available 1,060; reserved 80; in transit 60; distributed 70.

Full serialization of the 67 business records before and after Phase 07 produced
the identical SHA-256 digest:
`062cbb25a9757d429454c9722078cae3ecc2a0da4475ad8b2b59b865a37bd907`.
All development records are unchanged. All mutation tests/smokes use their own
unique local tables; no existing table is reset or deleted. Port remains 8001.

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
npm.cmd run smoke:deliveries
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
npm.cmd run db:verify
```

## Frontend requirements and remaining limitations

Inspected local origin/feature/frontend at
`d6103cf06c87169159d2361abe0a4732729c3ee4`, including api.ts/data.ts/main.tsx,
without checkout or fetch. Existing title-case pure projections still pass.
Frontend integration must use versioned Bearer APIs, unwrap envelopes, replace
local claiming/status/stock changes, support canonical delivery states and
review/destination revisions, persist retry keys and distinguish a volunteer
request from an authorized physical confirmation. Show new destinations/history
and remove terminal tasks from active queues. README documents payload examples,
the permission matrix and error handling. No frontend source was changed.

No local Phase 07 blocker remains. Limitations/unperformed checks:

- Live Cognito, deployed IAM execution, cloud performance/deployment and live UI
  integration were not performed; they are not counted as skipped automated tests.
- Physical handoff confirmation is an authenticated human attestation. External
  receipt proof, one-time codes, continuous GPS and AI ranking are not implemented.
- Reassignment is whole-bundle, explicit NGO action only. FAILED tasks require
  physical return; splitting, auto-reroute and failure recovery into transit are
  outside this state machine.
- Requirement review is conservative. Shelter availability/requirement revisions,
  including other physical receipts, can require NGO same-destination reconfirmation
  before a remaining task proceeds. It never bypasses full-bundle demand validation.
- Work/history/profile lookup traverses tenant primary partitions. Individual
  reads are strong, but reports/pages are not a shared point-in-time snapshot.
  Filtered pages can be empty with a cursor. Large-scale indexing, aggregates,
  contention/load measurement and immutable report snapshots remain future work.
- Keys are optional; reliable network retries require preserving the key/body.
  Successful results and custody/assignment guards retain the existing durable,
  non-expiring policy. A future cleanup policy must not release custody or allow
  duplicate physical mutations after expiry.
- Legacy missing timestamps/history/counters are not fabricated. Disabled legacy
  profiles and inconsistent references require administrative remediation.
  Internal foundation CRUD/claim primitives remain compatibility helpers and
  must not be exposed as alternatives to the authenticated workflow service.
- No AI algorithm, frontend change or cloud deployment was added.
