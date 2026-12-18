# Phase 10 — Role dashboards, operational analytics, impact and alerts

Implemented from clean baseline `4ce6e2a` on
`feature/backend-ai-integration`. All deliverable changes are in `backend/`.
No frontend or AI Engine files, business state transitions, database schema,
dependency versions or infrastructure resources were changed. No deployment,
commit, push, merge, demo reset or demo reseed was performed.

## Architecture and compatibility

```text
Existing verified identity + database membership
  -> existing authenticated router / role checks
  -> validated reporting selectors and bounded deadlines
  -> organization primary queries, bounded pagination, request-scoped records
  -> existing shortage/review/delivery eligibility calculations
  -> independently testable impact, charts, alerts and activity projections
  -> strict Zod response schemas -> standard response envelope

Explicit dashboard/ai or alerts?includeAI=true
  -> same scoped records -> Phase 09 snapshot builder + typed AI client
  -> risk ranking / demand only -> validated, sanitized intelligence cards
```

There are no dashboard write commands, alert tables, notifications or read/unread
state. No new dependencies or infrastructure are required. EntityRepository adds
an optional constructor AbortSignal for Get/Query cancellation. Calls without it
retain their existing SDK behavior; all mutation methods are unchanged.

Read-only Git inspection covered frontend api.ts, data.ts and main.tsx. Its
overview cards show people, unmet blankets, inventory and critical shelters;
other pages show shelter coverage, source inventory, donations and delivery
statuses. Phase 10 supplies compatible factual data and explicit chart metadata.
The mock weekly demand/delivered series is **not** reproduced: historical demand
cannot be reconstructed from current requirements or audits without quantity
payloads. Existing title-case stored risk labels remain separate from live AI.
The frontend's local role selector, local stock mutations and legacy endpoint
aliases remain outside this phase and must not be used as authorization.

## Complete endpoint list and authorization

All twelve endpoints require the existing Bearer token, active database user,
organization membership, configured auth mode and existing scope validation.
Demo mode retains its loopback-only restrictions. Auth-disabled startup remains
health-only. All new endpoints are GET; Express also supports HEAD for GET.

| Endpoint | Roles and scope |
| --- | --- |
| `/api/v1/dashboard` | NGO_ADMIN: tenant; SHELTER_MANAGER: assigned shelters; VOLUNTEER: own profile/tasks and eligible opportunities; DONOR: own donations/eligible centres |
| `/api/v1/dashboard/ai` | NGO_ADMIN tenant or selected shelter; SHELTER_MANAGER assigned shelters only |
| `/api/v1/dashboard/activity` | All four roles, authorized events only |
| `/api/v1/analytics/overview` | NGO_ADMIN |
| `/api/v1/analytics/inventory` | NGO_ADMIN |
| `/api/v1/analytics/donations` | NGO_ADMIN |
| `/api/v1/analytics/deliveries` | NGO_ADMIN |
| `/api/v1/analytics/shelters` | NGO_ADMIN |
| `/api/v1/analytics/impact` | NGO_ADMIN |
| `/api/v1/analytics/trends` | NGO_ADMIN |
| `/api/v1/alerts` | All roles within operational scope; includeAI requires admin/manager |
| `/api/v1/alerts/summary` | Same restrictions as alerts |

Roles, organizations, donor/volunteer identity and manager assignments are never
taken from query parameters or untrusted JWT custom claims. Unknown selector
fields, including role/organizationId/userId, are rejected. A foreign or
unassigned entity filter produces the same RESOURCE_UNAVAILABLE 404 as a missing
entity. Organization-wide analytics and AI access are rejected before report
reads for disallowed roles.

### Dashboard features by role

- **NGO_ADMIN:** current shelter/centre totals, recorded occupancy, shortages,
  fulfilment of known requirements, stock accounting and usable stock, resource
  receipts, donation/volunteer/allocation/delivery status counts, review counts,
  per-resource impact, chart structures, alerts/activity previews and an explicit
  AI dashboard link. No automatic AI operation runs on the operational dashboard.
- **SHELTER_MANAGER:** assigned shelter profiles, known physical requirements,
  available quantities, incoming allocations, physical/net shortages, commitment
  consistency, requirement versions, incoming/completed delivery counts, scoped
  delivery previews, alerts and recent permitted events. Live weather/risk/demand
  comes from the separate scoped AI endpoint. No global stock or donor data.
- **VOLUNTEER:** verified own volunteer profile/availability, own current and
  historical delivery records, active/completed/failed/returned counts, actual
  pickup/destination details for owned tasks, custody, guarded next actions and
  personal activity. Opportunities reuse DeliveryService's actual pending-task
  eligibility and are shown only for a free AVAILABLE volunteer without an
  assignment/custody guard. Other volunteers' private details are never returned.
- **DONOR:** only donation rows with donorId equal to the verified user ID,
  own status/received-resource totals, eligible ACTIVE centres, pending-receipt
  alerts and own donation audit events. Legacy donor display-name matches do not
  establish ownership. `attribution=DONOR_TO_SHELTER_NOT_RECORDED` is explicit.

Volunteer next actions are informational: VIEW_DELIVERY, CLAIM, UNCLAIM,
REQUEST_PICKUP_CONFIRMATION, START_TRANSIT, REQUEST_COMPLETION_CONFIRMATION,
REPORT_FAILURE and REQUEST_RETURN_CONFIRMATION where current state permits.
Existing mutation endpoints still revalidate versions, custody, assignments,
demand and authorization; the dashboard never confirms a physical handoff.
Busy/failed custody is never released by a report.

## Response structures and pagination

Every successful envelope is:

```json
{"success":true,"message":"Read-only reporting data","data":{}}
```

Actual `data` is validated against these documented shapes:

| Endpoint | Main data fields |
| --- | --- |
| dashboard | role, metadata, role-specific summary/profile, records, alerts, activity; charts/AI link or eligible-centre/opportunity previews as permitted |
| analytics | metadata, result, charts |
| dashboard/ai | metadata, result (availability/risks/ranking/distribution/demands), alerts |
| activity | metadata, items, totalCount, nextCursor |
| alerts | metadata, items, totalCount, nextCursor, summary, ai (null unless explicitly requested) |
| alerts/summary | metadata, summary, ai |

`records` is a page `{items,totalCount,nextCursor}`: shelters for admins/managers,
owned deliveries for volunteers and personal donations for donors. Alert/activity
lists have independent cursors. Page size is 1..100, default 25. Cursors bind the
verified organization, user, role, endpoint, filters/page size and authorized
projected data. Cross-scope/filter reuse fails 400; changed data fails 409 rather
than skipping silently. Changes to another donor's data do not form the donor's
page version. AI-alert page versions ignore mere assessment-time refreshes while
retaining changes to actual alert conditions. No cross-request data/auth cache exists.

Embedded alerts are the first 10 and recent activity the first 5. Manager delivery
previews, donor eligible-centre previews and volunteer opportunities are capped
at 100. Counts/hasMore or totalCount make the previews explicit; use existing
`/deliveries`, `/deliveries/available`, `/collection-centres/eligible`, `/alerts`
and `/dashboard/activity` pagination for their complete directories. A manager's
dashboard cursor pages shelters, not that embedded delivery preview.

All metadata includes generatedAt, readStartedAt/readCompletedAt, freshness,
reporting period, dataCompleteness, isDemo, warnings, and `transactional=false`.
Freshness is CURRENT_MULTI_READ: individual primary queries are strongly
consistent, but separate queries/pages are not an atomic snapshot. Versions,
custody and membership are authoritative only when the normal business endpoint
revalidates them. Demo-derived output is labelled `isDemo=true`.

## Selectors, dates and reporting boundaries

Shared selectors where meaningful:

| Query | Values / semantics |
| --- | --- |
| resourceType | BLANKET, JACKET, SWEATER, GLOVES, SOCKS, OTHER |
| shelterId | Existing tenant-local authorized shelter; donors cannot select shelters |
| collectionCentreId | Tenant centre; managers cannot request this selector; donors may select eligible ACTIVE centres; volunteers may select only centres referenced by owned work |
| startDate/endDate | Supply both; ISO date YYYY-MM-DD or ISO datetime with timezone |
| period | 7d, 30d (default), 90d; mutually exclusive with explicit dates |
| groupBy | day (default), week, month |
| timeZone | Fixed Asia/Kolkata |
| limit/cursor | Dashboard, alerts and activity only |
| severity/category | Alerts and alert summary only; exact enum values |
| includeAI | Alerts/summary only; literal true/false, default false |
| forecastHours | AI dashboard only: 0, 24, 48, default 0; optional shelterId |

Date-only bounds are Kolkata midnight, with the end date inclusive. Datetime end
bounds are exclusive. Output always includes UTC `start` and `endExclusive`.
Windows must be ordered, at most 366 days, start no earlier than 2000, and end
no later than the next Kolkata midnight. Both dates or a named period are
required; a named period cannot be combined with explicit dates. Default 30d
includes today's partial Kolkata day. Week labels are Monday's local date;
month labels are YYYY-MM. No local machine timezone is used in calculations.

Example: startDate=2026-12-01&endDate=2026-12-01 becomes
`[2026-11-30T18:30:00.000Z,2026-12-01T18:30:00.000Z)`.

Current-state cards, stock, requirements, status counts and current alerts remain
current when a historical period is requested. Dates group/filter recorded event
series, activity, and delivery-duration completions. Metadata explicitly warns
about this distinction. Requirements always use all relevant current commitments;
filtering one centre never subtracts only a subset of incoming stock.

Inventory/donation analytics reject shelterId because the model cannot attribute
their buckets to a destination shelter. Shelter analytics rejects a centre filter.
Overview/impact suppress shelter-attributed inventory or centre-attributed demand
percentages with explicit reasons rather than fabricating allocations of stock or
requirements. A centre-filtered demand/supply chart has unknown demand values.

## Data sources, formulas and units

| Metric | Authoritative source / formula |
| --- | --- |
| Inventory book totals | Sum each stored Inventory row once: received, available, reserved, inTransit, distributed |
| Freely available supply | availableQuantity only for ACTIVE Inventory at ACTIVE CollectionCentre; reserved/transit/frozen stock excluded |
| Inventory conservation | received = available + reserved + inTransit + distributed, maintained by existing model/workflows |
| Received donation quantities | Sum RECEIVED donation records by resource; never add them again to stock totals |
| Pending donation count | PENDING plus legacy PLEDGED; pledged count is also separate |
| Confirmed incoming | Existing calculateShortages allocation-keyed APPROVED/RESERVED/IN_TRANSIT accounting; deliveries corroborate, never add a second quantity |
| Physical shortage | max(requiredQuantity - availableQuantity, 0) |
| Outstanding demand | Existing netUnmetDemand = max(physicalShortage - confirmedIncoming, 0) |
| Current fulfilment | sum(min(availableQuantity, requiredQuantity)) / sum(requiredQuantity) * 100, per compatible resource category |
| Shelter coverage | Active shelters with known positive requirement and physical shortage zero / active shelters with known positive requirement, per category |
| Current distributed resources | Inventory.distributedQuantity by resource; never add completed delivery quantities to it |
| Distribution rate | Current distributed / received * 100, per compatible category |
| Delivery success | Current DELIVERED / (DELIVERED + RETURNED) * 100; CANCELLED excluded; FAILED is still a custody-holding nonterminal state and is excluded |
| Average delivery duration | Mean deliveredAt - pickedUpAt for reliable nonnegative timestamp pairs among known completions in the reporting period |
| Donation receipt rate | Current RECEIVED / (RECEIVED + PENDING + PLEDGED) * 100; CANCELLED excluded |
| Recorded occupancy | Sum actual people/currentOccupancy aliases for active recorded shelters; not unique beneficiaries, lives saved or impact attribution |

Zero denominators produce null, never 100%, NaN or Infinity. A metric carries
value/numerator/denominator/unit/basis/reason/completeness/excludedCount. Missing
duration timestamps make the population average unavailable; any known pair
subtotal and excluded count remain explicit. No delivery timestamp is inferred
from createdAt. Unreliable or backwards duration pairs are excluded and reported.

Legacy needed/received blanket aliases are known requirements. Unknown non-blanket
requirements remain unknown; generated defaults in the existing shortage helper
are filtered out of report claims. Missing active shelter requirements cause a
null resource-wide percentage with MISSING_RESOURCE_REQUIREMENTS, retaining known
quantity subtotals and missingShelterCount. Incoming is not physical fulfilment.
Cancelled/returned deliveries are not incoming; failed custody remains committed
according to existing rules. Commitment inconsistencies are flagged for review.

The schema stores category counts, not explicit physical units or OTHER subtypes.
Returned unit is RECORDED_CATEGORY_COUNT, with a no-conversion warning. Multi-category
book sums are informational recorded counts, not comparable physical quantities.
Percentages are never calculated across mixed categories; OTHER percentages are
null with OTHER_UNIT_COMPATIBILITY_UNKNOWN. Empty/missing inventory buckets are
not evidence of physical zero stock: totals describe recorded rows, bucketCount
is explicit, and out-of-stock alerts require an actual zero-available row.

Approved allocation counts include legacy RESERVED while status charts retain
the actual supported statuses separately. Delivery aliases Pending/In transit/
Delivered are normalized through existing deliveryStatus. Active delivery counts
include FAILED while custody remains held; returned/cancelled/completed tasks are
not active. Volunteer profile/eligibility uses existing DeliveryService projections
over the request-scoped read model, including its real review restrictions.

## Chart-ready data and event completeness

Charts contain id/title/basis/unit, deterministic labels, series with name,
resourceType, values and optional knownValues, reporting period, completeness and
warnings. Labels and series have equal lengths, checked by Zod. Resource order is
the existing schema order; statuses use fixed actual enums; shelters/centres use
stable ID ordering. Dates are ordered calendar buckets.

| Chart id | Frontend use / source |
| --- | --- |
| inventory-distribution | Available/reserved/transit/distributed series per recorded resource |
| centre-inventory | Resource-wise usable stock across centre labels |
| demand-versus-supply | Current net unmet demand versus freely available stock, per resource |
| shelter-shortages | Physical and net shortages per shelter/resource; unknowns are null |
| stored-risk-distribution | Stored, unverified risk-label counts, explicitly not live AI |
| allocation-status | Current supported allocation enum counts |
| delivery-status | Current canonical delivery counts |
| donations-created | Current donation records grouped by their actual createdAt; not a historical total including unobserved archived rows |
| donations-received | Received quantities using receivedAt or a unique corroborating DONATION_RECEIVED movement |
| deliveries-completed | Actual deliveredAt or unique completion history/movement timestamps |
| resources-distributed | One verified matching DELIVERED allocation/delivery pair, timestamped once; ledger/history/entity copies are not added together |

Receipt/completion records with missing timestamps cannot be placed into a bucket.
Such series use null values, PARTIAL completeness and knownValues subtotals, rather
than a fabricated zero trend. Complete recorded cohorts can show zero observed
activity. Physical historical inventory snapshots remain unavailable with
HISTORICAL_INVENTORY_SNAPSHOTS_NOT_RECORDED. Archived/unrecorded legacy activity,
historical shelter demand and donor-to-shelter lineage cannot be reconstructed.

## AI dashboard behavior

The operational dashboard invokes zero AI calls. Explicit AI dashboard requests
use Phase 09's runtime-validated client and snapshot builder. Admins request
engine ranking and demand concurrently (at most two safe calculation operations);
managers request only assigned-shelter batch demand and its embedded risk contexts.
Requests reuse the materialized database records, so these operations do not
duplicate database reads. The default app shares one AI HTTP transport across
dashboard and Phase 09 routes, so AI_ENGINE_MAX_CONCURRENCY admission is shared
while each trusted snapshot remains request-scoped. Risk forecast horizon follows
24/48 hours as applicable.

Results expose engine priority ranking, scored and Unknown risk counts, critical/
high risk cards, actual weather observation/source/cache/stale/coverage fields,
current/projected demand, assumptions, manual-review flags and safe next-action
links. No ranking is invented when the ranking operation fails. Other verified
results remain usable if one operation fails. Missing/unscored risk increments
Unknown, never Low. No stored risk label is substituted for an unavailable AI score.

Availability is AVAILABLE, PARTIAL, UNAVAILABLE, DISABLED or NO_DATA. PARTIAL can
mean provisional/missing/stale inputs; failures distinguish connection/calculation
failures from those quality warnings. Stale weather alone never emits a false
AI_ENGINE_UNAVAILABLE alert. Risk cards retain their provisional flag; no
planning-only restriction is removed. The endpoint never calls allocation,
reallocation, assistant, explanations, generative AI, proposal conversion or
approval. No paid inference is triggered.

## Smart alerts and activity

| Category | Condition / default severity |
| --- | --- |
| CRITICAL_SHELTER_RISK / HIGH_SHELTER_RISK | Explicit AI assessment, non-null score, actual level; CRITICAL/HIGH with provisional status retained |
| LOW_INVENTORY / OUT_OF_STOCK | Actual ACTIVE inventory available count <= existing configured threshold; MEDIUM/HIGH, zero emits only out-of-stock |
| UNFULFILLED_REQUIREMENTS | Known net demand or commitment inconsistency at an active scoped shelter; HIGH |
| PENDING_DONATION_RECEIPT | Own/tenant PENDING or PLEDGED; INFO, not received stock |
| PENDING_ALLOCATION_APPROVAL | PROPOSED, admin only; MEDIUM |
| ALLOCATION_REVIEW_REQUIRED | Existing allocationReviews result; HIGH |
| FAILED_DELIVERY / RETURNED_DELIVERY | Actual canonical status; HIGH/INFO |
| DELIVERY_ATTENTION | Nonterminal work needing existing review or past recorded expectedArrivalAt; HIGH |
| WEATHER_WARNING | Explicit AI weather <= configured Celsius threshold or incomplete forecast coverage; HIGH |
| STALE_WEATHER | Engine weather isStale; MEDIUM |
| AI_ENGINE_UNAVAILABLE | Explicitly checked unavailable/disabled service or actual operation failures; MEDIUM or INFO when disabled |

Severity accepts CRITICAL/HIGH/MEDIUM/LOW/INFO. Alerts are derived on read; stable
SHA-256 identifiers bind tenant, authorization scope, category, entity and resource.
Identical conditions deduplicate. Sort is severity, relevant recorded condition/
database time, then stable ID. Unknown alert start time stays occurredAt=null;
sourceUpdatedAt is labelled separately and evaluatedAt is only evaluation time.
No fabricated creation/first-seen time is returned. AI alerts require an explicit
includeAI=true or AI dashboard request. Thresholds do not alter AI algorithms.

Activity reads actual AuditLog, InventoryMovement and DeliveryHistory records,
with an action allowlist and safe DTO. Movement/history/audit copies of the same
entity/action/timestamp collapse, as do repeated logical event IDs. It is sorted
by parsed timestamps descending then ID, including mixed ISO fractional precision.
Manager history requires current assigned-shelter access and an authorized event
destination. Volunteer personal history also honors its existing historical
volunteerId ownership policy. Donors see only own donation audit events.

Actor IDs, arbitrary audit payloads, notes, reasons, correlation IDs, contact
information, tokens, raw keys and unknown action strings are omitted. Missing
legacy activity stays missing; current business state is not used to invent events.

## Performance, reliability and errors

Request-scoped loading uses tenant primary queries and follows empty/full pages.
It deduplicates entity IDs, detects repeated cursors and bounds rows/pages. There
are at most three concurrent database operations per request. Sibling reads are
cancelled and drained on failure; optional repository AbortSignals cancel actual
SDK reads. Default process admission is eight reporting requests, with per-user
report throttles plus existing authentication throttles. No write, Scan or new
database table is used by runtime reports. Test-only local table hash helpers use
Scan to verify every row, including guards and identity mappings.

| Variable | Default | Validation |
| --- | --- | --- |
| DASHBOARD_MAX_RECORDS | 10000 | Total rows materialized per request, 100..20000; also at most 1000 paginated queries |
| DASHBOARD_TIMEOUT_MS | 8000 | 100..30000 ms, entire report deadline |
| DASHBOARD_AI_TIMEOUT_MS | 5000 | 100..15000 ms within the report deadline |
| DASHBOARD_MAX_CONCURRENCY | 8 | 1..25 active report requests per process |
| DASHBOARD_RATE_LIMIT_PER_MINUTE | 60 | 1..600 requests per organization/user per process |
| DASHBOARD_COLD_WARNING_C | 5 | -50..20 degrees Celsius; prototype weather-alert threshold |

Low-stock thresholds reuse INVENTORY_LOW_STOCK_DEFAULT and existing per-resource/
centre overrides (fallback 10). Serialized responses have a 2 MiB limit. Beyond
the materialization budget, reports fail explicitly; filters currently reduce
projections, not the complete tenant partitions required for current business
calculations. Large tenants need future indexes/aggregates, not silent truncation.
No result, conversation or authorization caching was introduced. Responses are
Cache-Control: no-store. SDK/network details, raw messages and stacks stay private.

| HTTP | Codes / behavior |
| --- | --- |
| 400 | INVALID_REQUEST, INVALID_REPORTING_PERIOD, INVALID_CURSOR, UNSUPPORTED_REPORT_FILTER |
| 401 / 403 | Existing UNAUTHORIZED / FORBIDDEN |
| 404 | RESOURCE_UNAVAILABLE for missing, foreign or unassigned selectors |
| 409 | DASHBOARD_CHANGED, existing review/profile conflicts |
| 413 | DASHBOARD_RESPONSE_TOO_LARGE |
| 422 | DASHBOARD_INVALID_DATA for invalid required stored fields, including missing coordinates |
| 429 | RATE_LIMITED with Retry-After |
| 499 | REPORT_CANCELLED if a disconnected caller is still writable |
| 503 / 504 | DASHBOARD_DATA_LIMIT, DASHBOARD_BUSY / DASHBOARD_TIMEOUT |
| 200 partial AI | Sanitized operation/code failures inside explicit intelligence; operational dashboard unaffected |

Failure envelope remains `{success:false,message,error:{code,requestId}}`.
Invalid required database entities are rejected; model validation was not weakened
to fabricate a missing location. Missing optional inputs instead retain partial
or null analytics/AI output where the existing data permits it.

## Files created and modified

Modified existing files:

- `.env.example`, `README.md`, `package.json`: configuration, integration documentation and smoke command.
- `src/app.ts`, `src/config/env.ts`: mount optional compatible reporting service and validate defaults.
- `src/repositories/entity-repository.ts`: optional cancellation for Get/Query only.
- `tests/config.test.ts`, `tests/setup.ts`: preserve existing assertions, add defaults and isolate reporting environment variables.

Created:

- `src/config/dashboard.ts`, `src/validators/dashboard.ts`.
- `src/integrations/dashboard-dto.ts`: strict role/analytics/chart/alert/activity schemas.
- `src/repositories/dashboard-repository.ts`: read-only tenant event queries and assignment read.
- `src/services/dashboard-data.ts`: request-scoped bounded reader and authorization selectors.
- `src/services/impact-calculations.ts`, `analytics-charts.ts`, `reporting-period.ts`.
- `src/services/dashboard-service.ts`, `dashboard-intelligence.ts`, `dashboard-alerts.ts`, `dashboard-activity.ts`.
- `src/routes/dashboard.ts`: twelve thin read-only HTTP controllers, rate/admission/deadline handling.
- `scripts/smoke-dashboard.mjs`.
- `tests/dashboard.test.ts`, `tests/helpers/dashboard.ts`, `tests/integration/dashboard.test.ts`.
- `PHASE10_REPORT.md`, `examples/dashboard/README.md` and fifteen captured response JSON examples listed there.

No dependency lock changes or infrastructure changes were necessary. dist,
bundles, private runtime evidence, local SAM metadata and temporary helper files
remain ignored under existing dist/.tmp rules.

## Verification evidence

| Executed check | Result |
| --- | --- |
| TypeScript typecheck | Passed |
| Full unit/HTTP suite after final implementation | 506 passed, 12 files, zero failed/skipped |
| Full DynamoDB integration suite | 193 passed, 8 files, zero failed/skipped |
| Affected dashboard database suite after final archive-handling fix | 14 passed |
| Existing regression tests retained | All 628 passed (449 unit/HTTP, 179 database) |
| New Phase 10 tests | 57 unit/HTTP + 14 real database = 71 passed |
| Total distinct automated cases | 699 passed |
| Production TypeScript build | Passed |
| Lambda-compatible esbuild CJS bundle | Passed, approximately 3.7 MB, ignored .tmp output |
| SAM lint validation, ap-south-1 | Passed, exit 0 |
| Compiled dashboard HTTP smoke | 44 requests passed; all four demo roles |
| Existing management / donations / allocations / deliveries HTTP smokes | Passed: 21 / 27 / 31 / 53 requests |
| Existing Phase 09 AI HTTP smoke | 40 read-only checks passed with explicit no-actionable-recommendation result; stale live weather correctly prevented proposal conversion |
| JSON response examples | Fifteen actual HTTP envelopes exported; strict runtime response schemas apply to all endpoints |
| git diff --check | Passed |

The dashboard integration suite uses generated DynamoDB Local tables, real demo
authentication and existing donation/allocation/delivery transactions. Tests
include all roles, cross-tenant filters, assignment revocation, donor/volunteer
ownership, 100+ row pagination, mixed units, missing historical data, real missing
coordinates, rate/deadline/cancellation behavior, read budgets, alerts, timeline
sanitization, concurrent requests and complete-table read-only hashes. The
workflow fixture actually records receipt, approval, pickup and completion, then
verifies that ledger/history/audit copies produce one completion quantity.

Mocks are used only for deterministic dependency failures, risk levels, stale
weather and partial AI combinations in unit/HTTP tests. These are separate from
real connectivity evidence. The final compiled dashboard smoke used real FastAPI,
real Open-Meteo and real isolated DynamoDB Local, returning truthful PARTIAL
intelligence for incomplete demo inputs. No generative operation or paid inference
was invoked. Its independent unavailable/disabled configurations did not stop the
user's engine, and four simultaneous dashboard requests left every test-table row
unchanged, including identities, guards, events and audits.

Final dashboard smoke table:
`warmgrid-test-http-dashboard-1f0c60f9-50a0-4a4f-9a61-b6d8518dce9c`.
Whole-table before/after hash:
`505056843b10e5a8b101de3a63141fc762186233d035cb3b8ab7762a69aa4ec8`.
Measured across its 44 local HTTP checks: average **69 ms**, p95 **263 ms**, maximum
**269 ms**. These are loopback/synthetic-fixture measurements, not cloud, load or
large-tenant performance guarantees.

The separate Phase 09 smoke used
`warmgrid-test-http-ai-b6a8c350-b92d-46ed-a404-62f828cd42b9`. It executed all eight
simulation types, deterministic multilingual fallback and actual weather-backed
calculation paths. Its final status was
passed_with_no_actionable_recommendation with weatherStale=true and conversion
explicitly NOT_EXECUTED_NO_ELIGIBLE_LIVE_RECOMMENDATION. This does not claim a new
successful live proposal conversion in Phase 10. Existing real-database proposal
tests, idempotency, custody and approval regressions passed independently.

Ports 8002 and 5000 were unavailable initially. Connectivity was verified against
an owned temporary FastAPI listener on 18002, using the unchanged existing venv
and engine source with bytecode writes disabled, weather enabled and Bedrock
disabled. Smoke backends used ephemeral loopback ports and closed their listeners.
The temporary engine is closed during final cleanup; the user's engine and Docker
containers are not stopped. No AI Engine file or frontend file is modified.

SAM initially validated the template but could not write metadata in the existing
inaccessible infrastructure/.sam-local directory. Validation was rerun successfully
using a new ignored backend/.tmp/phase10-sam directory, without altering existing
permissions or global configuration. The exact working command is below.

### Existing demo database preservation

Read-only before/after hashes match all **67** active demo entity records:
`6d5d12db29a4b1e7ea431e2d5fb979655728db47101f130e7fe99a116f4ff9b8`.
Organization 1, User 11, Shelter 5, CollectionCentre 3, Inventory 18, Donation 10,
Volunteer 8, Allocation 4, Delivery 4, AuditLog 3.
Inventory remains received **1270**, available **1060**, reserved **80**, in transit
**60**, distributed **70**. This demo hash covers the ten active entity partitions;
the stronger full-table hashes described above apply to isolated test tables.
The existing demo table was never reset, reseeded or mutated by these tests.

## Exact PowerShell startup and testing commands

Keep the existing database running on 8001. Do not run any seed/setup/reset command
against the existing demo table. If no engine is running, start the existing
read-only worktree separately:

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
$env:WEATHER_ENABLED = 'true'
$env:BEDROCK_ENABLED = 'false'
$env:PYTHONDONTWRITEBYTECODE = '1'
& ./.venv/Scripts/python.exe -B -m app
```

From a backend shell (or retain your already configured approved private `.env`):

```powershell
Set-Location C:\Users\pkpar\WarmGrid_Backend_Integration\backend
$env:NODE_ENV = 'development'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
$env:AUTH_MODE = 'demo'
$env:LOCAL_DEMO_AUTH_ENABLED = 'true'
$env:AUTH_REQUIRED_SCOPES = ''
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$env:DEMO_TOKEN_SIGNING_KEY = [Convert]::ToBase64String($bytes)
$rng.Dispose()
$env:AI_ENGINE_ENABLED = 'true'
$env:AI_ENGINE_URL = 'http://127.0.0.1:8002'
npm.cmd run build
npm.cmd start
```

In a second shell:

```powershell
$base = 'http://127.0.0.1:5000/api/v1'
$login = Invoke-RestMethod "$base/auth/demo-login" -Method Post -ContentType 'application/json' -Body '{"identityId":"ngo-admin"}'
$headers = @{ Authorization = "Bearer $($login.data.accessToken)" }
Invoke-RestMethod "$base/dashboard" -Headers $headers
Invoke-RestMethod "$base/analytics/impact?resourceType=BLANKET" -Headers $headers
Invoke-RestMethod "$base/analytics/trends?startDate=2026-12-01&endDate=2026-12-18&groupBy=day" -Headers $headers
Invoke-RestMethod "$base/dashboard/ai" -Headers $headers
Invoke-RestMethod "$base/alerts?severity=HIGH&limit=25" -Headers $headers
Invoke-RestMethod "$base/dashboard/activity?limit=25" -Headers $headers
```

Use shelter-manager, volunteer and donor demo identity aliases to verify the other
roles. Each token receives the verified role and scope from the database. Testing
commands from backend, with the real local engine running at AI_ENGINE_URL:

```powershell
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:AI_ENGINE_URL = 'http://127.0.0.1:8002'
node scripts/demo-fingerprint.mjs
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run smoke:dashboard
npm.cmd run smoke:ai
npm.cmd run smoke:management
npm.cmd run smoke:donations
npm.cmd run smoke:allocations
npm.cmd run smoke:deliveries
node scripts/demo-fingerprint.mjs compare
$env:SAM_CLI_TELEMETRY = '0'
New-Item -ItemType Directory -Path .tmp/phase10-sam -Force | Out-Null
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '.tmp/phase10-sam'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
node_modules/.bin/esbuild.cmd ./src/lambda.ts --bundle --platform=node --target=es2024 --format=cjs --outfile=.tmp/phase10-lambda.cjs
git diff --check
git status --short
```

The fingerprint command reuses the existing read-only Phase 09 utility; the initial
Phase 10 copy is also retained as `.tmp/phase10-demo-before.json`. The smoke script
creates a unique local table, synthetic own-donor fixture and ephemeral listeners;
it does not seed the existing demo table or stop the user's services. Its outage
case uses an independent backend pointed at an unavailable loopback endpoint.

## Frontend readiness and limitations

Ready for local frontend integration using authenticated backend endpoints and
the fifteen captured response examples. Set the existing Axios base URL to the
Express origin plus `/api/v1`; unwrap `response.data.data`. Use the server `role`,
not the local role picker. Map recorded occupancy, BLANKET outstandingDemand,
freelyAvailable and explicit AI risk counts to the overview cards. Use typed
current delivery statuses and existing mutation workflows for all actions.
For blanket stock cards, request resourceType=BLANKET (recorded available 610 in
the preserved demo), rather than labelling the mixed-category total 1060 as blankets.
Read chart labels/series/basis/unit/completeness rather than importing mock data.
Render null/Unknown/partial, missing dates and provisional/stale risk explicitly.
Do not display knownValues subtotals as complete history or stored risk as live AI.

This phase does not implement React integration, notifications, persistent alert
state, historical inventory reconstruction, donor-to-shelter traceability, unique
beneficiary/people-saved estimates, monetary/carbon impact, automatic AI proposals,
approvals, splits, rerouting or live Bedrock. Legacy demo records intentionally
retain missing population/capacity/arrival/event details and planning-only AI
restrictions. No data was repaired just to produce attractive analytics.

Reports are bounded materialized tenant views, not scalable aggregate tables or
transactional snapshots. Multi-read races and missing historical/archived events
remain explicit. Archived/unavailable historical delivery details are omitted
with partial-data warnings instead of breaking the volunteer/manager dashboard.
AI reports inherit the engine's 25-shelter bound; use an authorized shelterId
selection for larger organizations. Throttles/admission are process-local. Cloud load/latency, live
Cognito/IAM execution and deployment are untested. Default report deadlines are
below the existing SAM timeout but cold-start/production latency budgets still
need verification. Remote AI retains Phase 09's approved HTTPS/private gateway,
service authentication and network prerequisites; Lambda localhost is not assumed
to reach another service. Production deployment remains a separate task.
