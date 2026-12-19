# Phase 05 implementation and verification

Verified locally on 18 December 2026, branch `feature/backend`.
Stopped at Phase 05. No commit, push, merge, deployment, AWS resource creation,
data reset or physical deletion was performed. All edits are inside backend/.
The existing uncommitted Phase 04 implementation was preserved.

## Files in this phase

Created:

- `src/models/inventory-movement.ts`
- `src/repositories/donation-repository.ts`
- `src/services/donation-service.ts`
- `src/validators/donations.ts`
- `src/routes/donations.ts`
- `scripts/smoke-donations.mjs`
- `tests/helpers/donations.ts`
- `tests/donations.test.ts`
- `tests/integration/donations.test.ts`
- `PHASE05_REPORT.md`

Modified:

- `.env.example`: configurable demonstration thresholds and local port 8001 example.
- `README.md`: lifecycle, accounting, endpoints, transactions, retries, roles,
  query/pagination, examples, frontend instructions, commands and limitations.
- `package.json`: smoke:donations command; no new dependencies.
- `src/app.ts`: new authenticated routers and Idempotency-Key CORS support.
- `src/auth/roles.ts`: advertise new supported donation/inventory permissions.
- `src/config/env.ts`: validate optional default/override threshold settings.
- `src/models/entities.ts`: backward-compatible donation metadata/PENDING status
  and optional audit correlationId.
- `src/routes/management.ts`: share the existing authenticated-router setup.
- `tests/integration/management.test.ts`: update one obsolete Phase 04 assertion
  from 404 to 400 for POST /donations with an empty, invalid body. All 331 prior
  tests remain present; no previous behavior test was removed.

Other dirty/untracked Phase 04 files were already present at task start. No
frontend/, ai-engine/ or infrastructure definition was modified in this phase.

## Implemented endpoints

All paths below start with `/api/v1`:

| Method | Path | Access |
| --- | --- | --- |
| POST | /donations | NGO_ADMIN, DONOR |
| GET | /donations | Organization admin / owning donor |
| GET | /donations/:id | Organization admin / owning donor |
| POST | /donations/:id/receive | NGO_ADMIN |
| POST | /donations/:id/cancel | Organization admin / owning donor |
| GET | /inventory | NGO_ADMIN |
| GET | /inventory/summary | NGO_ADMIN |
| GET | /inventory/transactions | NGO_ADMIN |
| GET | /inventory/low-stock | NGO_ADMIN |
| GET | /collection-centres/eligible | NGO_ADMIN, DONOR |

Existing assigned-shelter permissions remain. Managers/volunteers cannot receive
donations or manage collection-centre stock. No direct stock editor is exposed.

## Database and lifecycle

No table/index migration or development-data rewrite is required. The same two
GSIs and tenant/type partitions are reused. Optional persisted donation fields:
donorId, notes, receivedAt, receivedBy and cancelledAt. PENDING is added while
retaining PLEDGED, RECEIVED and CANCELLED. AuditLog adds optional correlationId.
Inventory storage and its receivedQuantity accounting stay unchanged.

New donations use PENDING -> RECEIVED or PENDING -> CANCELLED. Terminal rows
cannot transition again. Legacy PLEDGED is treated as pending and projected as
PENDING with legacyStatus PLEDGED. Legacy rows without donorId remain admin-only;
names never establish ownership. Old receipt metadata remains null when unknown.
No old donation is replayed into inventory and no historical movement is invented.

Two new logical record families share the existing table:

- InventoryMovement: `ORG#<org>#TYPE#InventoryMovement` / `<timestamp>#<movementId>`.
  Receipt writes movementId/donationId, organizationId, centreId, resourceType,
  movementType, quantity, actorId, timestamp and correlationId. Future categories
  are validated but only DONATION_RECEIVED is implemented.
- Idempotency: `ORG#<org>#TYPE#Idempotency` / SHA-256 scope hash. Stores canonical
  request fingerprint, createdAt and the original successful status/data.

Receipt atomically checks pending donation/version, ACTIVE organization, actor
role/membership and centre; updates donation; increments available/received
stock/version; creates one movement, two audits and any keyed result. A missing
bucket uses conditional insertion. Existing/frozen/archived stock cannot be
overwritten. Conflicts retry with fresh stock reads and bounded jittered delay.

Conservation remains:
`received = available + reserved + inTransit + distributed`.
Other stock categories are retained, negative/unsafe quantities are rejected,
and the current schema has no additional adjustment balance. API aliases expose
totalReceivedQuantity and lastUpdatedAt. Summary traverses every tenant page.

## Final verification results

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Existing tests, including the updated endpoint-presence assertion | 331 | 0 | 0 |
| New unit/authenticated HTTP tests | 54 | 0 | 0 |
| New real DynamoDB Local integration tests | 33 | 0 | 0 |
| **All automated tests** | **418** | **0** | **0** |
| Compiled management authenticated HTTP smoke checks | 21 | 0 | 0 |
| Compiled donation/inventory authenticated HTTP smoke checks | 27 | 0 | 0 |

`npm test`: 300 passed in seven files. `npm run test:integration`: 118 passed
in four files. Typecheck and production TypeScript build passed. SAM validation
with lint passed against the unchanged infrastructure/template.yaml.

Initial development runs exposed and corrected type errors, an unintended
default-config shape change, the obsolete endpoint assertion, and test setup
using an invalid rate limit / omitted port-8001 override. An initial sandboxed
tsx verifier failed in Windows user-info lookup before reaching DynamoDB; the
actual read-only verifier subsequently passed. These were intermediate failures;
the table above reports completed verification after corrections.

### Concurrency and rollback evidence

- Required 50-blanket scenario: 20 concurrent receipt requests without keys;
  exactly 1 HTTP 200 and 19 HTTP 409, available/received each increase by 50,
  inventory version increases once, and exactly 1 movement exists.
- Same donation/key, 20 concurrent receipts: all 20 return HTTP 200 with identical
  original data; one stock increase of 50 and one movement.
- Eight different donations, quantities 1..8, received concurrently into one
  initially missing bucket: all 8 return 200, available=received=36, version=8,
  and 8 movements. This exercises conditional initialization and retry updates.
- Cancellation versus receipt: one 200 and one 409; stock/history match the
  winning terminal state.
- Ten concurrent keyed creations: all return the same 201 result, one donation
  and one creation audit, with inventory unchanged.
- Failed inventory-version condition: donation stays pending, stock/audits are
  unchanged, and neither movement nor idempotency result is written.
- Centre deactivation and actor/organization deactivation between validation
  and commit prevent receipt and roll back every receipt effect.

### Idempotency, authorization and read verification

Persistent replay was verified through a fresh service instance. Identical
creation replay preserves its original PENDING response even after receipt.
Different valid payload under the same create key returns 409. The same key
is independent across actors, organizations and operations. Different receipt
keys cannot bypass terminal donation protection. Records have indefinite
retention; retry/retention rules are documented in README.

Coverage also verifies donor and peer-donor ownership, donor impersonation
rejection, cross-tenant reads/references, admin-selected donor validation,
role-protected inventory/receipt, invalid quantities/types/privileged inputs,
inactive centres, frozen/archived buckets, overflow, terminal transitions,
stock conservation, complete summaries with limit=1, movements/audits/correlation,
low-stock/availability filters, threshold overrides, inclusive date boundaries,
pagination and cursor scope, minimal eligible centre projection, safe errors
and compatibility with the existing donation frontend projection.

### Smoke tests, build and preserved demo data

Management smoke: 21 actual authenticated HTTP checks, inventory unchanged.
Donation smoke: 27 actual HTTP checks, exactly +50 available/received in its
isolated table, one receipt movement, replay/conflict behavior and conservation
verified. Both use compiled code, real demo authentication and ephemeral
loopback listeners that are closed afterward. Tokens are not printed.

The final donation smoke retained isolated table
`warmgrid-test-http-donations-77bdc82e-02c6-4547-804a-46b5beed46d9`.
Integration tables are also unique and retained; no existing table is reset.

Read-only development verification before/after reports the same **67 records**:
1 organization, 11 users, 5 shelters, 3 centres, 18 inventory buckets, 10 donations,
8 volunteers, 4 allocations, 4 deliveries and 3 audits. Totals remain 1,270
received, 1,060 available, 80 reserved, 60 in transit and 70 distributed.
DynamoDB Local remains on port 8001.

An additional read-only serialization of all 67 development records before and
after the final unit/integration run produced the identical SHA-256 digest:
`062cbb25a9757d429454c9722078cae3ecc2a0da4475ad8b2b59b865a37bd907`.
The final git diff whitespace check passed; the branch remains feature/backend.

## Exact verification commands

From repository root in PowerShell:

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
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
npm.cmd run db:verify
```

## Remaining limitations and unperformed checks

- No implementation blocker remains for this local phase. Live Cognito,
  deployed IAM enforcement, cloud load/performance and deployment were **not
  performed**; they are not counted as skipped automated tests.
- Multi-row/page reads are strongly consistent individually but not a shared
  point-in-time snapshot during concurrent writes. Filtered pages can be empty
  with another cursor. Large tenant summaries/history need future index/aggregate
  design; no unrestricted scans are used.
- Idempotency storage is retained indefinitely and needs an explicit future
  privacy/storage policy before production cleanup. Keys are optional; unkeyed
  creation cannot distinguish a retry from another intended donation.
- Low-stock monitors existing buckets. Centres without a bucket remain untracked
  until first receipt. Default 10 is a configurable demonstration threshold,
  not an operational humanitarian requirement.
- Legacy donor names are not ownership; historical receipt timestamps/movements
  remain unknown. No backfill or duplicate stock reconstruction is performed.
- Frontend integration remains pending. The inspected local remote-tracking ref
  is d6103cf06c87169159d2361abe0a4732729c3ee4; no fetch was performed. Existing
  id/donor/quantity/centre fields remain compatible. README documents versioned
  URLs, Bearer auth, envelopes, cursor handling, centre IDs and persistent retry
  keys needed by the frontend.
- No AI, allocation approval, claiming or delivery workflow was implemented.
