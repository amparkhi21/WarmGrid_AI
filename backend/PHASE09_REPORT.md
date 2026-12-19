# Phase 09 — Backend and AI Engine Integration

Implemented on `feature/backend-ai-integration`, starting from a clean worktree.
The Python contract is `feature/ai-engine` at
`c0b1c1f2201b66989dd9900a02c02fa9c4efde6a`. The frontend contract was read from
`origin/feature/frontend`; no checkout, merge, commit, push or deployment occurred.
All deliverable changes are under `backend/`. Infrastructure is unchanged.

## Architecture and compatibility decisions

```text
React -> Express /api/v1/ai -> existing verified identity and membership
    -> role / shelter assignment checks -> organization-scoped repositories
    -> paginated, bounded, revalidated snapshot -> typed HTTP client
    -> existing FastAPI calculations -> Zod response validation / scope checks
    -> backend DTO and snapshot metadata -> React

Explicit proposal action -> signed line reference -> AllocationService.propose
    -> inventory/version/work guards + existing atomic audit/idempotency transaction
    -> PROPOSED -> existing separate NGO approval -> reservation and delivery
```

The engine receives no user JWT, cookies, passwords, AWS credentials, donor names,
email addresses or volunteer identities. It never receives a DynamoDB client.
Only proposal conversion writes, through the existing authoritative workflow.

The inspected Python schemas, routes, services, algorithms, examples and eight
phase reports establish these compatibility differences:

| Contract difference | Backend adapter |
| --- | --- |
| Python models declare snake_case but serialize camelCase | Generate 139 Zod models and TypeScript types from actual camelCase OpenAPI |
| Engine accepts caller-supplied organizations and complete snapshots | HTTP accepts selections and scenario modifications; identity and records come from backend repositories |
| Engine has singular `allocation`, `simulation` paths | Public backend paths use `/ai/allocation` and `/ai/simulations` |
| Risk incoming objects do not accept arrival/delivery fields | Risk projection removes those fields; demand retains them |
| Allocation has one policy, fair-share then greedy priority | Compare resource selections or CURRENT/PROJECTED demand; do not invent selectable algorithms |
| Engine explanations accept complete calculated results | Backend recomputes results; browser-supplied context/results are rejected |
| Engine assistant has no raw inventory context | Admin answers include authoritative inventory totals; blanket availability adds an attributed database template in the selected language |
| Engine assistant suggests Python simulation paths | Map calculation links to `/api/v1/ai/simulations/run` |
| Demo/projected/synthetic allocation output is planning-only | Preserve that flag; never issue a convertible reference for it |
| Delivery-delay needs an original arrival time | Optional persisted `Delivery.expectedArrivalAt`; missing original time returns explicit 422 |
| Frontend uses title-case risk and legacy local API aliases | Keep Python risk levels and existing backend DTOs; frontend must adopt the authenticated paths below |

Port 8002 was unavailable on initial and unrestricted checks. A read-only Python
OpenAPI export was followed by actual HTTP OpenAPI inspection from temporary
FastAPI listeners on 18002/18003. Both used the existing venv/source, bytecode
writes disabled, weather enabled, Bedrock disabled, and unchanged engine policies.
OpenAPI was read with UTF-8-aware Node fetch when generating final contracts.
The generator rejects unsupported schema types and dependency cycles; Python
cross-field validators remain authoritative in addition to backend validation.

## Public endpoints and upstream mapping

All paths below are relative to `/api/v1/ai`. All 22 routes require existing
Bearer authentication and verified database membership. A = NGO_ADMIN;
M = SHELTER_MANAGER, restricted to assigned shelters. DONOR and VOLUNTEER have no
AI management access. Demo auth retains its loopback restriction.

| Backend method / path | Roles | Python method / path |
| --- | --- | --- |
| GET `/health` | A, M | GET `/api/v1/health` |
| GET `/capabilities` | A, M | GET `/api/v1/ai/capabilities`, sanitized |
| GET `/weather/shelters/:shelterId` | A, M | GET `/api/v1/weather/forecast` or `/current` |
| POST `/weather/batch` | A, M | POST `/api/v1/weather/batch` |
| GET `/risk/shelters/:shelterId` | A, M | POST `/api/v1/risk/assess` |
| POST `/risk/batch` | A, M | POST `/api/v1/risk/batch` |
| GET `/risk/ranking` | A | POST `/api/v1/risk/rank` |
| GET `/demand/shelters/:shelterId` | A, M | POST `/api/v1/demand/estimate` |
| POST `/demand/batch` | A, M | POST `/api/v1/demand/batch` |
| GET `/demand/summary` | A | POST `/api/v1/demand/summary` |
| POST `/allocation/recommend` | A | POST `/api/v1/allocation/batch` |
| POST `/allocation/compare` | A | Repeated POST `/api/v1/allocation/batch`, one baseline |
| POST `/simulations/run` | A | POST `/api/v1/simulation/run` |
| POST `/simulations/compare` | A | POST `/api/v1/simulation/compare` |
| POST `/reallocation/recommend` | A | POST `/api/v1/reallocation/recommend` |
| POST `/reallocation/compare` | A | POST `/api/v1/reallocation/batch` |
| POST `/explain/risk` | A, M | Fresh assessment -> POST `/api/v1/ai/explain/risk` |
| POST `/explain/demand` | A, M | Fresh estimate -> POST `/api/v1/ai/explain/demand` |
| POST `/explain/allocation` | A | Fresh allocation -> POST `/api/v1/ai/explain/allocation` |
| POST `/explain/reallocation` | A | Fresh recommendation -> POST `/api/v1/ai/explain/reallocation` |
| POST `/assistant/chat` | A, M | Scoped calculations -> POST `/api/v1/ai/assistant` |
| POST `/allocation/create-proposal` | A | None; existing backend allocation transaction |

Success follows `{success:true,message,data}`. Analysis `data` is
`{result,snapshot}`; weather adds `backendCacheHit`. Health/capabilities and
explanations return their DTO directly in `data`. Proposal returns the existing
allocation DTO in `data`, HTTP 201. No response grants delivery execution rights.

Health reports `enabled/available/status` and sanitized failure codes. Disabled
health returns HTTP 200 with `DISABLED`; other disabled AI operations return 503.
`/api/v1/health` remains independent of downstream availability.

## Request controls and examples

Unknown body/query fields are rejected. Supply no organization, role, inventory,
risk snapshot, requirements baseline or calculation context. Batch shelter IDs
are unique, 1..25, and every requested ID must be authorized before an upstream
call. IDs belonging to another tenant return the same 404 as missing IDs.

Weather GET accepts `hours=24|48` (default 24), `current=true|false` (default false).
Risk GET/ranking accepts `hours=24|48`. Demand GET/summary accepts
`forecastHours=0|24|48`, default 0. The shared analysis query also accepts the
other analysis horizon; it has no effect on the unrelated calculation.

```json
{"shelterIds":["SH-101","SH-102"],"hours":24,"forecastHours":0}
```

This batch shape applies to weather/risk/demand; weather ignores forecastHours,
risk uses hours, demand uses forecastHours.

Allocation recommendation defaults to:

```json
{"resourceTypes":["BLANKET"],"demandMode":"CURRENT","forecastHours":24}
```

All six existing resource categories are supported. Compare accepts 2..3
`options` objects with that shape. CURRENT uses observed requirements;
PROJECTED/24/48-hour demand keeps the engine's documented baseline assumptions
when no authorized future population/requirement records exist. No future
population or forecast requirement is fabricated by the backend.

Simulation run accepts `resourceTypes`, `forecastHours` and `scenario`:

```json
{
  "resourceTypes":["BLANKET"],"forecastHours":24,
  "scenario":{
    "id":"SC-COLDER","name":"Hypothetical colder weather",
    "type":"TEMPERATURE_CHANGE",
    "modifications":[{"type":"TEMPERATURE_CHANGE","temperatureDeltaCelsius":-5}]
  }
}
```

Compare replaces `scenario` with 1..5 unique `scenarios`; optional `objective`
and `objectiveResource` must be supplied together. Objectives are
MINIMIZE_UNMET_DEMAND, IMPROVE_CRITICAL_SHELTER_COVERAGE, and
IMPROVE_MINIMUM_SHELTER_COVERAGE. Objective resource must be selected.

| Scenario type | Modification fields |
| --- | --- |
| TEMPERATURE_CHANGE | temperatureDeltaCelsius (-30..30), optional shelterIds |
| ADDITIONAL_DONATION | centreId, resourceType, quantity |
| INVENTORY_REDUCTION | centreId, resourceType, quantity |
| OCCUPANCY_CHANGE | shelterId; exactly one of newOccupancy, occupancyDelta, occupancyChangePercent; optional newVulnerablePopulation |
| REQUIREMENT_CHANGE | shelterId, resourceType, newRequiredQuantity |
| COLLECTION_CENTRE_UNAVAILABLE | centreId |
| DELIVERY_DELAY | allocationId, newExpectedArrivalAt; recorded original arrival required |
| COMBINED_SCENARIO | At least two typed modifications from the preceding seven |

Scenario names are 1..200 characters, IDs follow existing entity-ID syntax, and
BASELINE is reserved. At most 20 modifications per scenario. The upstream service
also checks negative/overflowing derived quantities, contradictory modifications
and arrival ordering. All references must resolve inside the authorized snapshot.
No simulation writer exists.

Reallocation recommend uses `{"deliveryId":"DL-1","forecastHours":24}`;
compare uses `{"deliveryIds":["DL-1","DL-2"],"forecastHours":24}`. This comparison
is the engine's ordered batch with simulated commitments, not an independent
reroute or split of each physical bundle.

Risk/demand explanation uses `{"shelterId":"SH-101","language":"en"}` with
optional forecastHours for demand. Allocation explanation accepts allocation
options plus language; reallocation explanation accepts deliveryId, forecastHours,
language. Language is `en`, `hi` or `hinglish`.

Assistant uses `{"question":"Which shelter needs blankets?","language":"en"}`,
optional unique `shelterIds`, and at most six `{role,content}` history entries.
Question/history content is at most 2000 characters each. History is never factual
evidence. Manager context contains only assigned shelters and their commitments;
it contains no organization stock. Admin `inventoryGrounding` contains only
available stock at ACTIVE centres and ACTIVE inventory buckets. For general
blanket-availability questions without entity IDs, `answer` comes from those
database totals in the requested language, with
`answerGenerationMode=BACKEND_DATABASE_FACT_TEMPLATE`. Other answers use the
engine summary and `AI_ENGINE_DETERMINISTIC_FALLBACK`. Engine `generationMode`,
`provider` and `providerExecution` remain explicit and unchanged.

Full frontend response JSON from fictional isolated live fixtures is under
[`examples/ai/`](examples/ai/README.md): risk and demand dashboards, allocation,
simulation comparison, reallocation, three assistant languages and proposal.
These are response examples, not permission to replay old references or versions.

## Database mappings, consistency and accounting

| Backend source | Engine projection / interpretation |
| --- | --- |
| Verified AuthContext.organizationId | organizationId; no request-body tenant accepted |
| Shelter people/currentOccupancy | people/currentOccupancy; preserve alias consistency |
| needed/received | Legacy physical blanket requirement/availability, unchanged |
| Explicit requirements | resourceType/requiredQuantity/availableQuantity, with existing shortage calculation summaries |
| maxCapacity/vulnerablePopulation | Optional; never substitute invented counts |
| lat/lng | Validated stored coordinates; no browser coordinates or URLs |
| Shelter version/requirementVersion | Entity version and requirement revision (existing version fallback) |
| CollectionCentre | Whitelist ID, organization, name, area, coordinates, status, version, isDemo |
| Inventory | Preserve available/reserved/inTransit/distributed/received and ACTIVE/FROZEN status |
| Active allocations | One incoming quantity per APPROVED/RESERVED/IN_TRANSIT allocation |
| Linked delivery | Corroborate dimensions/status, destination revision and optional expectedArrivalAt; never add its quantity a second time |
| PROPOSED allocations | Existing work/provenance only, never confirmed incoming |
| Delivered/cancelled/returned work | Never added as incoming |
| FAILED delivery with custody | Existing commitment retained, warning/manual review; no automatic release |
| Donations | Not added to stock; received inventory already includes receipts, pledges are not available |
| Reallocation delivery | Whole quantity, versions, known custody, assignment boolean and source/destination coordinates; no volunteer identity or invented GPS |

Known explicit requirements remain physical requirements. Confirmed incoming is
supplied separately and subtracted once by the existing engine. Non-blanket
requirements absent from the database remain unknown, rather than invented zeroes.
Inventory invariant remains received = available + reserved + inTransit + distributed.
The database has category counts and no explicit physical-unit field; the adapter
performs no unit conversion and does not infer pairs of socks or OTHER subcategories.

Reads use existing strong tenant primary queries, follow all cursors (including
empty pages), and stop at bounded page/record limits. The builder performs two
complete scoped reads, compares source IDs/versions, and retries at most twice
after a mismatch. Metadata includes timestamps, sourceVersions, scope fingerprint,
`consistency=REVALIDATED_MULTI_READ`, `transactional=false`, record completeness,
field dataCompleteness, and warnings. This does **not** establish a point-in-time
transactional snapshot. Proposal conversion revalidates inside its transaction.

Missing/corrupt required location or entity data returns sanitized 422. Missing
optional capacity, vulnerability, resource categories or arrival timing remains
explicitly partial. Missing/inaccessible shelter IDs return 404. Broken or orphaned
commitments return 409 and require business review. No collection centres returns
422. Empty inventory is passed as empty; no recommendations are manufactured.

Engine bounds are 25 shelters, 50 centres, 300 inventory buckets and 10,000 work
records, with a 512 KiB serialized upstream request budget. Organization-wide
requests above supported bounds fail explicitly; they are never silently truncated.

## Recommendation conversion and approval

Each eligible CURRENT, non-planning line of at most 1,000,000 units receives a
server-signed `recommendationRef`, `proposalKey`, and two-minute expiry. The HMAC
binds the trusted user/organization, quantity/resource/source/destination,
priority/explanation, shelter/centre/inventory/requirement versions and relevant
allocation/delivery work fingerprint. A browser cannot supply replacement quantities.

```http
POST /api/v1/ai/allocation/create-proposal
Authorization: Bearer <current access token>
Idempotency-Key: <proposalKey returned with this line>
Content-Type: application/json

{"recommendationRef":"<fresh server-issued reference>"}
```

The key must exactly match that line's proposalKey. NGO_ADMIN authorization is
checked again. The existing AllocationService first checks its persistent replay
record, then checks expiry, current entity/requirement/work versions, stock status,
available quantity and net demand. The existing transaction includes an additional
read-only inventory condition, current parent and actor membership conditions,
work fence, allocation, audit and persistent idempotency result. A stock change
between preparation and commit causes a conflict and fresh validation. No stock
is reserved and no delivery is created until the existing separate approval.

Concurrent identical requests create one proposal. Successful retries return the
original stored result, including after expiry or later stock changes, when the
signing key is retained. Reusing a key with a different reference is rejected.
The normal manual proposal contract and approval behavior are unchanged.

Conversion accepts exactly one independent line per explicit action. There is no
multi-line mutation endpoint and no hidden partial multi-allocation commit. Other
lines need separate explicit actions; conversion changes the shelter work revision,
so another line for the same shelter requires a fresh recommendation. Oversized
bundles and planning-only recommendations receive no conversion reference.
Delivery reassignment continues exclusively through the existing Phase 07 API.

## Configuration, caching and resilience

| Variable | Default | Bounds / behavior |
| --- | --- | --- |
| AI_ENGINE_ENABLED | false | Explicit true/false; existing backend works disabled |
| AI_ENGINE_URL | http://127.0.0.1:8002 | Exact configured origin, no credentials/path/query/fragment |
| AI_ENGINE_TIMEOUT_MS | 15000 | 100..60000 ms; covers each call including retries/body reading |
| AI_ENGINE_MAX_RETRIES | 1 | 0..3, safe calculation/health operations only |
| AI_ENGINE_MAX_CONCURRENCY | 4 | 1..25 in-flight upstream calls per process; overflow fails immediately |
| AI_ENGINE_CACHE_TTL_SECONDS | 30 | 0..300, weather only |
| AI_ENGINE_MAX_RESPONSE_BYTES | 4194304 | 1024..8388608; declared and streamed size checked |
| AI_RATE_LIMIT_PER_MINUTE | 30 | 1..300 per authenticated organization/user per process |
| AI_ENGINE_APPROVED_ORIGIN | unset | Required exact approved remote HTTPS origin |
| AI_ENGINE_SERVICE_TOKEN | unset | Required remote gateway service token, 32..2048 safe characters |
| AI_RECOMMENDATION_SIGNING_KEY | process-random locally | 32..64 random bytes, canonical base64; required for enabled remote service |

The client uses predefined paths, rejects redirects and non-JSON/malformed/schema-
invalid responses, bounds concurrency and streams, forwards correlation IDs and
supports AbortController cancellation. Network/transient 502/503/504 failures use
bounded exponential backoff with jitter. Validation, schema errors and 429 are not
retried; explanations/assistant are never automatically retried. Request
disconnects cancel upstream reads. No public error contains an internal address,
upstream body or stack. Existing logging records only metadata/codes.

Weather cache keys bind organization/user/role, source versions, location identity,
configured origin, current/forecast mode and horizon. TTL is bounded by configured
TTL and upstream expiresAt. Stale/partial failures are not cached. It is limited
to 100 entries and 8 MiB and reports backendCacheHit separately from engine cache
metadata. Other analyses and conversations have no backend result cache.
Mutations use persistent workflow idempotency, not that cache. Browser responses
remain Cache-Control: no-store.

Generation first checks capabilities. If Bedrock is enabled it returns
AI_PAID_INFERENCE_DISABLED without invoking generation. Returned provider/mode/
execution must identify deterministic fallback with NOT_CALLED. Evidence subjects
must belong to the authoritative context. This phase performs no live inference.

| HTTP | Representative stable codes |
| --- | --- |
| 400 | INVALID_REQUEST, AI_INVALID_SCENARIO, AI_INVALID_RECOMMENDATION, IDEMPOTENCY_KEY_REQUIRED |
| 401 / 403 | Existing UNAUTHORIZED / FORBIDDEN |
| 404 | RESOURCE_UNAVAILABLE |
| 409 | AI_STALE_RECOMMENDATION, AI_SNAPSHOT_CHANGED, AI_COMMITMENT_INCONSISTENT, INSUFFICIENT_STOCK, INSUFFICIENT_DEMAND; existing workflow conflicts |
| 422 | AI_INSUFFICIENT_DATA, AI_SNAPSHOT_TOO_LARGE, AI_MISSING_ARRIVAL_TIME, AI_INPUT_REJECTED |
| 429 | RATE_LIMITED, AI_RATE_LIMITED |
| 499 | AI_CANCELLED, if the caller is still connected |
| 502 | AI_INVALID_RESPONSE, AI_RESPONSE_TOO_LARGE |
| 503 | AI_DISABLED, AI_UNAVAILABLE, AI_BUSY, AI_PAID_INFERENCE_DISABLED |
| 504 | AI_TIMEOUT |

Failure envelope remains
`{"success":false,"message":"...","error":{"code":"...","requestId":"..."}}`.
Batch weather preserves item success/error and partial counts with HTTP 200.

## Verification

Executed existing regression tests: **550 preserved and passing** (382 unit/HTTP,
168 database). The one existing config expectation adds the new explicit defaults;
no prior assertions or tests were removed. New tests cover the transport boundary,
scope, grounded assistant, trusted snapshots and proposal transactions.

At the recorded complete live smoke: **45 HTTP requests passed**, compiled
Express -> real FastAPI -> live Open-Meteo, using real isolated DynamoDB Local.
It covered all eight scenarios, ranking order, incoming=80 and net blanket demand
=100 for SH-101, read-only analysis hashes, three language fallbacks, reallocation
whole quantity, four concurrent conversions producing one PROPOSED allocation,
stale-reference rejection, and unchanged inventory/deliveries on conversion.
Table: `warmgrid-test-http-ai-5cda89de-a0ab-4c54-9785-9dc1528a61e9`.
Fresh live weather had source OPEN_METEO, isStale=false, isSynthetic=false.
No live AWS inference took place. The mocked HTTP/unit evidence is separate from
this real connectivity evidence. The database transaction tests use real local
tables, independently signed trusted calculation fixtures, not live weather.

Live Open-Meteo observations can become stale relative to the engine's 600-second
current freshness rule while its forecast cache remains populated. Earlier/later
checks correctly returned provisional scores and no actionable allocation. The
reusable smoke explicitly reports when conversion is unexercised for that reason;
it never fabricates a recommendation or labels a zero-conversion run as complete
conversion evidence. Missing original delivery arrival is separately tested.

Existing compiled smoke scripts passed: management **21**, donations **27**,
allocations **31**, deliveries **53** HTTP checks. Their data changes were confined
to their own generated tables. TypeScript checks, production build, SAM lint
validation and esbuild Lambda-compatible CJS bundle were executed successfully.
Final suite counts and any latest smoke observations are recorded in the final
verification addendum below.

### Demo preservation

Before/after read-only hashes of every active entity in the ten demo entity
partitions matched: **67 records**, SHA-256
`6d5d12db29a4b1e7ea431e2d5fb979655728db47101f130e7fe99a116f4ff9b8`.
Counts: Organization 1, User 11, Shelter 5, CollectionCentre 3, Inventory 18,
Donation 10, Volunteer 8, Allocation 4, Delivery 4, AuditLog 3.
Inventory: received 1270, available 1060, reserved 80, in transit 60,
distributed 70. Hash scope is active entities in those partitions, not a claim
about a transactionally scanned whole table or unrelated internal partitions.
`.tmp/phase09-demo-before.json` stores only IDs/hashes and verification totals.
No existing demo table was deleted, reset or reseeded. Test tables are retained.

## Exact PowerShell commands and frontend use

Start the existing engine separately using its documented launcher, retaining
WEATHER_ENABLED=true and BEDROCK_ENABLED=false. Do not stop a user's listener.

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
$env:WEATHER_ENABLED = 'true'
$env:BEDROCK_ENABLED = 'false'
$env:PYTHONDONTWRITEBYTECODE = '1'
& ./.venv/Scripts/python.exe -B -m app
```

From the backend directory, use an existing approved local authentication config
in private `.env`, or set it in the current shell:

```powershell
Set-Location C:\Users\pkpar\WarmGrid_Backend_Integration\backend
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
$env:AUTH_MODE = 'demo'
$env:LOCAL_DEMO_AUTH_ENABLED = 'true'
$env:AUTH_REQUIRED_SCOPES = ''
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$env:DEMO_TOKEN_SIGNING_KEY = [Convert]::ToBase64String($bytes)
$rng.GetBytes($bytes)
$env:AI_RECOMMENDATION_SIGNING_KEY = [Convert]::ToBase64String($bytes)
$rng.Dispose()
$env:AI_ENGINE_ENABLED = 'true'
$env:AI_ENGINE_URL = 'http://127.0.0.1:8002'
npm.cmd run build
npm.cmd start
```

Do not run any seed/setup command against the existing demo table. Demo login:

```powershell
$base = 'http://127.0.0.1:5000/api/v1'
$login = Invoke-RestMethod "$base/auth/demo-login" -Method Post -ContentType 'application/json' -Body '{"identityId":"ngo-admin"}'
$headers = @{ Authorization = "Bearer $($login.data.accessToken)" }
Invoke-RestMethod "$base/ai/capabilities" -Headers $headers
Invoke-RestMethod "$base/ai/risk/ranking" -Headers $headers
Invoke-RestMethod "$base/ai/demand/summary?forecastHours=24" -Headers $headers
Invoke-RestMethod "$base/ai/allocation/recommend" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"resourceTypes":["BLANKET"]}'
Invoke-RestMethod "$base/ai/assistant/chat" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body '{"question":"Hamare paas kitne blankets available hain?","language":"hinglish"}'
```

Demo data is intentionally planning-only and cannot exercise proposal conversion.
To exercise mutations safely, use the isolated automated integration/smoke scripts:

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
node scripts/demo-fingerprint.mjs
npm.cmd run smoke:ai
npm.cmd run smoke:management
npm.cmd run smoke:donations
npm.cmd run smoke:allocations
npm.cmd run smoke:deliveries
node scripts/demo-fingerprint.mjs compare
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
node_modules/.bin/esbuild.cmd ./src/lambda.ts --bundle --platform=node --target=es2024 --format=cjs --outfile=.tmp/phase09-lambda.cjs
```

For contract regeneration, save the reviewed engine's `/openapi.json` using UTF-8
Node fetch, then `node scripts/generate-ai-contracts.mjs .tmp/ai-engine.openapi.json`.
Swagger UI is the **local engine's** `/docs`; the backend has no Swagger UI.
Generated contracts describe upstream payloads. Public selectors/wrappers are
defined in `src/validators/ai.ts` and this report.

Frontend: set the existing Axios base URL to the Express origin plus `/api/v1`,
send the current access token, call `/ai/...`, and unwrap Axios `response.data.data`.
Analysis widgets use `.result` and `.snapshot`; assistant widgets display `.result.answer`
when present and the explicit generation/answer modes. Render null/partial/manual
review states, forecast assumptions, source times, weather staleness, pending
incoming, and advisory-only indicators. Never calculate available stock by adding
reserved/in-transit quantities. The old frontend `/recommendations` alias is not
an authorization-compatible AI API; replace its call with `/ai/allocation/recommend`.
Show an explicit create-proposal action only when canCreateProposal is true, pass
the unmodified fresh reference/key, and refresh after 409. Then use the existing
separate approval screen. Frontend implementation was not changed in this phase.

## Production prerequisites and remaining limits

Local frontend integration is supported. Production deployment is **not ready
without infrastructure work**: the existing Python service binds to loopback and
does not validate service tokens. Supply an explicitly approved HTTPS/private
gateway, TLS identity and validation of X-WarmGrid-Service-Token, private ingress,
egress controls and credential rotation. Never forward a browser token. Configure
a stable recommendation signing key shared across Lambda instances. Local random
keys intentionally invalidate old references on process restart unless configured.

Do not use Lambda localhost to reach a different service. The existing SAM
function has a 10-second timeout; AI calls default to 15 seconds individually and
some endpoints chain several calls. Before enabling AI in deployment, establish
end-to-end latency/deadline budgets, API Gateway/Lambda limits, service routing,
request-size budgets and distributed throttles. AI remains disabled by default;
no paid resources or deployment configuration was provisioned.

Caching, concurrency admission and AI rate buckets are process-local, bounded
prototype controls; distributed limits/load tests remain future work. Snapshot
validation costs two paginated scoped reads and has bounded size. Missing demo
capacity/vulnerability/requirements/arrival data is preserved rather than repaired.
Current demo records therefore legitimately produce partial/manual-review output
and planning-only allocations. No AI algorithm was changed to bypass these rules.
Future delivery ETA acquisition/editing is an authoritative workflow concern;
this phase only maps a legitimately persisted optional expectedArrivalAt.
Arbitrary stock chat intents/resources beyond the documented engine routing and
blanket inventory template retain explicit engine unsupported/missing-input output.
No live Cognito, cloud IAM execution, deployment, frontend implementation, live
Bedrock, GPS integration, automatic approval or delivery rerouting was performed.

## Complete deliverable manifest

Modified:
`.env.example`, `.gitignore`, `README.md`, `package.json`, `src/app.ts`,
`src/config/env.ts`, `src/models/entities.ts`,
`src/repositories/allocation-repository.ts`, `src/services/allocation-service.ts`,
`tests/config.test.ts`, `tests/setup.ts`.

Created:
`PHASE09_REPORT.md`, `src/config/ai.ts`, `src/integrations/ai/client.ts`,
`src/integrations/ai/contracts.ts`, `src/integrations/ai/recommendation.ts`,
`src/routes/ai.ts`, `src/services/ai-service.ts`, `src/services/ai-snapshot.ts`,
`src/validators/ai.ts`, `scripts/generate-ai-contracts.mjs`,
`scripts/demo-fingerprint.mjs`, `scripts/smoke-ai.mjs`,
`tests/ai-client.test.ts`, `tests/ai.test.ts`, `tests/helpers/ai.ts`,
`tests/fixtures/ai-engine.json`, `tests/integration/ai.test.ts`,
`examples/ai/README.md`, and nine response JSON files listed there.

No dependency/lock changes were needed. Generated build/bundle outputs, raw local
OpenAPI/evidence, hash manifests and helper files remain ignored under dist/.tmp.
No credentials, local environment files, node_modules or coverage are deliverables.

## Final verification addendum

| Final check | Executed result |
| --- | --- |
| npm.cmd run typecheck | Passed |
| npm.cmd test | 449 passed, 11 files, zero failed/skipped |
| npm.cmd run test:integration | 179 passed, 7 files, zero failed/skipped |
| Existing regression cases within those counts | All 550 passed |
| New unit/HTTP cases | 67 passed |
| New real DynamoDB cases | 11 passed |
| Total automated cases | 628 passed |
| npm.cmd run build | Passed |
| Lambda esbuild CJS bundle | Passed, approximately 3.6 MiB, ignored .tmp output |
| sam validate --lint, ap-south-1 | Valid SAM template |
| Existing smoke: management / donations / allocations / deliveries | Passed, 21 / 27 / 31 / 53 HTTP requests |
| Complete fresh-weather smoke:ai | Passed, 45 requests, 4 concurrent conversions -> 1 proposal |
| Latest smoke:ai with stale weather | Passed 40 read-only checks; proposal conversion explicitly NOT_EXECUTED_NO_ELIGIBLE_LIVE_RECOMMENDATION |
| Demo record hashes and inventory verification | Unchanged, all 67 records and expected totals |
| git diff --check | Passed; only an informational existing Windows line-ending normalization warning |
| Final branch | feature/backend-ai-integration |
| Sibling ai-engine tracked changes | None |

The latest live table is
`warmgrid-test-http-ai-342874eb-9678-43a1-aadc-a4ce9860e848`; its weather was honestly
reported as stale. Proposal transaction races passed independently in the final
real database suite. Both temporary engine processes created for verification were
closed after matching their recorded process IDs and exact commands; the user's
engine and Docker containers were not stopped. All smoke backend listeners closed.

Earlier failed live attempts exposed the missing arrival field, risk-vs-demand
incoming shape, language projection and natural stale-weather behavior; these were
corrected or explicitly preserved as described above, without changing AI algorithms.
All changes remain unstaged. No commit, push, merge, deployment, paid AWS resource,
live Bedrock inference, frontend edit, demo reset or demo reseed occurred.
