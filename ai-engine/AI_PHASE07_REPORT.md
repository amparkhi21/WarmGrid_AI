# AI Engine Phase 07 - Dynamic Resource Reallocation

**Status: complete. Required implementation and verification passed.**

Implemented on `feature/ai-engine` with Python 3.13.14 and the existing `.venv`.
Changes are confined to `ai-engine/`. No branch switch, commit, push, merge,
deployment, backend/frontend/infrastructure edit, DynamoDB access, operational
inventory mutation or delivery reassignment was performed. Bedrock is not implemented.

## 1. Files created and modified

Created application modules:

| File | Responsibility |
|---|---|
| app/core/reallocation_config.py | Frozen server policy, weights and bounds |
| app/core/reallocation_errors.py | Typed safe input error |
| app/schemas/reallocation.py | Whitelisted scoped DTOs, strict proposals and advisory results |
| app/algorithms/reallocation_commitments.py | Allocation-keyed commitment ledger and integrity checks |
| app/algorithms/rerouting_priority.py | Distance origin, shared priority components and deterministic ordering |
| app/algorithms/reallocation.py | Frozen snapshots, original review, whole-bundle selection, validation and simulation |
| app/services/reallocation_service.py | One-time weather capture, policy bounds and orchestration |
| app/api/routes/reallocation.py | Five routes and existing response envelopes |
| app/utils/reallocation_explanations.py | Deterministic explanations, uncertainty and original-destination trade-offs |

Other created files: `tests/test_reallocation_math.py`,
`tests/test_reallocation_api.py`, `scripts/reallocation_fixture.py`,
`scripts/smoke_reallocation_http.py`, `scripts/benchmark_reallocation.py`,
eight JSON examples and `examples/reallocation/README.md`, plus this report.
There are 24 new deliverable files.

Modified eight existing files: `app/main.py`, `app/core/config.py`,
`app/core/exceptions.py`, `app/api/routes/health.py`, `tests/test_app.py`,
`scripts/smoke_http.py`, `.env.example`, `README.md`.
These register service/lifespan/error/readiness/OpenAPI behavior and document it.
The pre-edit SHA-256 manifest contains 112 files: eight changed, 104 unchanged,
zero missing. All earlier reports, dependencies and existing allocation/simulation
algorithms are unchanged. Test-ID comparison finds every prior case present.
Ignored execution evidence is retained in `.tmp/phase07-*`.

Architecture: trusted Node snapshot -> validation and one weather capture ->
canonical frozen snapshot/configuration -> allocation-keyed ledger -> existing
risk and current demand calculations -> whole-bundle eligibility/ranking ->
temporary simulation -> advisory response. Node retains persistence, identity,
authorization, custody, approval, concurrency guards, audit and transactions.

## 2. Implemented endpoints and output contracts

| Method | Path | Behavior |
|---|---|---|
| POST | /api/v1/reallocation/recommend | One delivery and ranked alternatives |
| POST | /api/v1/reallocation/batch | 1..25 unique delivery IDs; ascending order and shared temporary ledger |
| POST | /api/v1/reallocation/validate | Explicit proposal feasibility against supplied snapshot, no weather fetch |
| POST | /api/v1/reallocation/simulate | Validate, then compare hypothetical commitment changes |
| GET | /api/v1/reallocation/config | Policy, supported states, backend fields and reference commit |

Existing `success/message/data` envelopes, camelCase fields, request IDs, safe
errors and no-store behavior are retained. Invalid structure/tenant/caps returns
422; malformed JSON returns 400. Semantic validate/simulate failures return
`valid=false` with reasons; no fabricated simulation is attached.

Outcomes are `KEEP_CURRENT_DESTINATION`, `RECONFIRM_CURRENT_DESTINATION`,
`REASSIGNMENT_RECOMMENDED`, `MANUAL_REVIEW_REQUIRED`, `NO_ELIGIBLE_DESTINATION`
and `INSUFFICIENT_DATA`. Results include original requirement history/current
need, ranked/excluded/manual-review candidates, distance origin, priority
breakdown, reasons, explanations, warnings, trade-offs, versions, provenance,
algorithm version and generated time. Unknown historical requirement stays null.
Algorithm version is `delivery-reallocation-v1.0.0`.

Every result has `recommendationOnly=true`, `requiresAdminApproval=true`,
`grantsExecutionPermission=false`. A proposal preview or `valid=true` grants no
execution permission. Synthetic sources require explicit `demonstrationOnly=true`;
their outputs retain planning-only/provisional provenance. Historical demo runs
use source capture time; ordinary runs use the server clock and freshness rules.

Requests use `snapshot` plus `deliveryId`; batch uses `deliveryIds`.
Validate/simulate add `proposedReassignment`. The complete ready-to-use request
examples are listed in section 13. Representative response fields, abridged:

```json
{
  "success": true,
  "message": "Whole-bundle recommendation calculated",
  "data": {
    "deliveryId": "DL-000",
    "recommendationStatus": "REASSIGNMENT_RECOMMENDED",
    "quantity": 50,
    "recommendedShelterId": "SH-001",
    "recommendationOnly": true,
    "requiresAdminApproval": true,
    "grantsExecutionPermission": false,
    "planningOnly": true
  }
}
```

The example above illustrates a response subset; actual responses include the
full typed fields and generated explanation rather than this abbreviated body.

## 3. Ranking, eligibility and conservation

For a resource, current net demand is
`max(0, currentRequired - shelterAvailable - confirmedIncomingExcludingReviewed)`.
The reviewed allocation's own commitment is excluded exactly once when examining
its current location. Other allocations count once each. Requirement rows must
be known; absent records are not interpreted as confirmed zero requirements.
`commitmentSnapshotComplete` defaults false: incomplete work is unknown incoming.

Eligible destinations must be same-organization, ACTIVE, with compatible current
requirement metadata, consistent commitments and enough current net need for the
**entire bundle of the same resource**. Invalid candidates and unknown/manual
candidates are separate lists. Risk must be complete, fresh and compatible with
existing policy; cached risk numbers are recomputed from source inputs. Forecast
hours 24/48 inform weather risk; destination quantity fitness uses current demand
(`hours=0`), never projected future need. ETA does not erase backend commitments.

Original destination policy:

- Full bundle still needed, unchanged requirement revision: keep destination.
- Full bundle still needed, changed revision: same-shelter reconfirmation preview.
- Only part still needed: manual review with explicit harm/trade-off; no automatic
  target or proposal. Alternatives remain visible, but no splitting occurs.
- Zero need: choose the highest-ranked eligible whole-bundle alternative.
- No target: explicit no-eligible outcome; unknown source/risk stays uncertain.

An inactive original with zero need may be rerouted; remaining original need
requires review. Existing transit/reserved bundles do not need new warehouse
available stock, an active source centre or an unfrozen source inventory bucket.
Those would incorrectly reject backend-supported reassignment of an existing bundle.

Ranking components are all 0..100:

```text
R = current compatible winter risk score
D = clamp(100 * netDemandExcludingReviewed / currentRequired, 0, 100)
P = clamp(100 * (1 - distanceKm / 500), 0, 100)
priority = 0.50*R + 0.30*D + 0.20*P
```

Weights/scale are frozen server policy, not caller-supplied request settings.
Ties use unrounded weighted score descending, risk descending, demand ratio
descending, distance ascending, shelter ID ascending. Decimal weighted keys
avoid sorting on rounded display scores. Weights are prototype policy, not an
empirically validated prediction or global optimization objective.

Distance preference: valid fresh supplied delivery coordinates; collection
centre only before pickup; labelled approximate reference; unavailable.
Defaults: fix TTL 300s, tolerated future skew 30s, maximum supplied accuracy
radius 1000m. Missing accuracy is disclosed. Invalid/stale/future fixes are not
silently treated as current GPS. Mid-route warehouse coordinates never stand in
for current position. With no origin, every candidate gets zero proximity and
null distance; weights are not renormalized. Haversine is great-circle distance,
not driving distance, travel time, route safety or volunteer tracking.

Simulation moves the allocation's full commitment between shelter ledgers:
released quantity equals added quantity; per-resource global quantity remains
constant; totals cannot become negative. Same-shelter reconfirmation releases/adds
zero. Warehouse fingerprints, pickup, custody and delivery state remain unchanged.
Before/after show physical shortage, incoming, net need and risk. Risk changes
are explicitly `HYPOTHETICAL_COMMITMENT_ADJUSTED_NOT_PHYSICAL_RECEIPT`.
No shelter stock receipt or delivered status is simulated.

Batch processes ascending delivery IDs and applies successful moves to one
temporary ledger. Later deliveries see earlier hypothetical commitments; no
reservations are created. Immutable input bytes and configuration fingerprints,
deep copied source data, generation-based demand caches and simulation rollback
preserve baseline objects and deterministic results.

## 4. Backend compatibility findings

Read-only inspection used `git show origin/feature/backend:<path>` at commit
`71f3eb3fddc3e1029025e7c79f0ce449cfa7751a`. Inspected README, Phase 06/07
reports, delivery validators/routes/service/calculations, allocation/management
calculations, entity models, delivery/allocation/workflow repositories and work
fences. No checkout or backend edit was needed.

The existing NGO_ADMIN route is `POST /api/v1/deliveries/:id/reassign`.
Its strict body contains exactly:

```json
{
  "version": 1,
  "destinationRevision": 1,
  "allocationVersion": 1,
  "shelterId": "SH-001",
  "requirementVersion": 1,
  "reason": "Synthetic NGO review preview; no real action authorized"
}
```

There is no quantity, split, actor or inventory field. Versions are positive
JavaScript-safe integers; reason is trimmed, 1..1000 characters. AI previews use
that exact six-field shape and reject extra proposal fields.

`PENDING`/`CLAIMED` require APPROVED or legacy RESERVED allocation;
`PICKED_UP`/`IN_TRANSIT` require IN_TRANSIT allocation. DELIVERED, CANCELLED,
RETURNED are excluded; a reviewed FAILED delivery requires the existing physical
return workflow. Legacy Pending/In transit/Delivered states normalize with
assignment metadata where needed. Delivery/allocation IDs, organization, source,
destination, resource and whole quantity must agree. Reviewed work needs one
unique matching link. Version/custody inconsistencies require review.

Current commitments are allocation-keyed APPROVED/RESERVED/IN_TRANSIT records,
not allocations plus duplicate delivery quantities. Corroborating terminal or
dimension-mismatched tasks trigger integrity review. Other FAILED tasks retain
their IN_TRANSIT commitment until physical return. Orphan active work requires
review. Optional `confirmedIncoming` corroborates the same ledger; it never adds
another quantity. Backend legacy shelter requirement version falls back to
`shelter.version`. AI conservatively holds missing resource requirements for
review rather than relying on the backend's legacy zero fallback.

Backend supports same-shelter reconfirmation even though alternative discovery
omits the original shelter. Actual reassignment atomically changes delivery and
allocation destination, increments versions/destination revision, updates the
captured requirement revision and clears pending pickup/completion request
metadata. It preserves inventory and custody/transit state. Node must reload
current records and enforce tenant/NGO_ADMIN, version, destination, active target,
whole demand, assignment/custody, work-fence, audit/history and idempotency guards.
This service neither invokes nor replaces that transaction. Caller-supplied
latest-version observations detect staleness but are not independent proof.

## 5. All twenty required scenario results

All twenty passed in the mathematical tests and relevant API coverage.

| # | Scenario | Verified behavior |
|---|---|---|
| 1 | Original requirement removed | Zero original need; complete 50-unit reroute |
| 2 | Target need 30, bundle 50 | Ineligible, no partial recommendation |
| 3 | Multiple eligible shelters | Weighted deterministic ranking |
| 4 | Equal priorities | Risk/ratio/distance/ID tie order; repeatability |
| 5 | Inactive target | Explicit exclusion |
| 6 | Foreign organization target | Explicit exclusion, no weather fetch for foreign shelter |
| 7 | Completed delivery | Reassignment blocked, terminal states covered |
| 8 | Failed delivery | Existing return workflow required |
| 9 | Partial original need | Manual trade-off, no automatic proposal |
| 10 | Original full need unchanged | Keep current destination |
| 11 | Competing deliveries | Shared temporary ledger prevents over-allocation |
| 12 | No eligible alternatives | Explicit no-eligible/manual handling; two 25s cannot split 50 |
| 13 | Missing coordinates | Null distance, zero proximity, no fabricated travel time |
| 14 | Missing risk | Unknown/manual candidate, not low-risk zero |
| 15 | New destination revision | Stale snapshot held against newer observation |
| 16 | Different resources | No resource substitution |
| 17 | Inventory conservation | Before/after inventory hashes equal |
| 18 | Commitment conservation | Source release equals target increase |
| 19 | Baseline immutability | Caller and frozen snapshots unchanged |
| 20 | Same shelter reconfirmation | Explicit revision-aware backend-shaped proposal |

## 6. Randomized invariant results

**500 passed**, with `random.Random(270718 + seed)` for seeds 0..499.
Cases vary 1..5 deliveries and targets, all six resource types, four eligible
delivery states, small and million-unit bundles, inactive and foreign candidates.
They verify whole quantities, no splitting/substitution/cross-tenant selection,
nonnegative remaining need, no double booking, one recommendation per delivery,
equal commitment release/addition, global conservation, unchanged inventory and
input objects, and deterministic results under delivery-order reversal.

## 7. Existing regression results

All **2,192 previous test IDs** remain present and passed. No previous cases
were deleted or skipped. The only prior test edit updates the expected OpenAPI
path list. All previous 132 real HTTP smoke checks also passed.

## 8. New automated results

**610 new cases passed**: 525 mathematical/invariant cases, including the 500
randomized cases, plus 85 API/service cases. Coverage includes all five routes,
strict payload/version bounds, lifecycle/readiness, legacy compatibility,
allocation/task state pairing, complete-work attestation, own commitment exclusion,
other incoming, duplicate/mismatched/orphan work, stale/future/unknown inputs,
partial original demand, cold-risk reuse, one weather capture, no weather on
validate, no foreign fetch, coordinate fallback, server limits and no AWS client
creation. No external weather call is needed to pass the suite.

`python -m pytest -v --tb=short`: **2,802 passed in 79.37s**.
**Failed: 0. Skipped: 0. Blocked: 0.**

Eight generated JSON bodies separately passed actual in-process API checks;
these are not counted among the 2,802 tests or real port-8002 HTTP checks.

## 9. Coverage

Full coverage run: **2,802 passed in 136.11s**; combined statement/branch coverage
**97.46%**, exceeding the configured 90% threshold. Totals: 4,464 statements,
69 missed, 1,120 branches, 71 partial branches. Ten empty files skipped by the
coverage display are not skipped test cases.
New routes/service/config/explanation modules have 100% measured coverage;
core reallocation algorithm has 90%, commitment ledger 98%, priority 96%, schema
93%. See `.tmp/phase07-coverage.txt` and `.tmp/phase07-coverage.json`.

## 10. Static and dependency checks

Ruff: **All checks passed**. Strict mypy: **Success, no issues in 71 source files**.
`pip check`: **No broken requirements found**. Dependency files and the existing
virtual environment were preserved; no package install/upgrade was required.

## 11. Actual local HTTP results

Real Uvicorn listener at `127.0.0.1:8002`, sequential smoke scripts:

| Suite | Passed checks |
|---|---:|
| Existing, weather disabled | 43 |
| Existing, synthetic weather | 43 |
| Existing allocation | 20 |
| Existing simulation | 26 |
| New reallocation: snapshots | 14 |
| New reallocation: FETCH_ONCE with synthetic provider | 14 |
| Total | **160** |

New coverage exercises all endpoints, whole quantity/payload shape, absent GPS,
simulation immutability, competing demand, no split, reconfirmation, partial
original need, FAILED, version rejection, malformed JSON and strict 422 handling.
FETCH_ONCE made exactly one synthetic provider call for the request; external
calls and actual inventory changes were zero. Scripts bind exclusively, leave
an existing owner untouched and close their listeners in finally blocks.
No HTTP check failed, skipped or was blocked.

## 12. Performance measurements and complexity

Measured locally: Python 3.13.14, Windows-11-10.0.26300-SP0, Intel64 Family 6
Model 186 Stepping 2, GenuineIntel, 16 logical CPUs. One warm-up plus seven
measurements per case. Full reallocation service and JSON serialization are
included; input parsing/setup, transport and provider network latency are excluded.
Weather is synthetic with zero external calls; each delivery bundle has one
million units, demonstrating that runtime does not iterate per donated item.

| Mode | Shelters | Selected deliveries | Work deliveries | Min / median / max ms | Response bytes |
|---|---:|---:|---:|---|---:|
| Single | 4 | 1 | 3 | 5.81 / 6.37 / 7.97 | 7,630 |
| Batch | 4 | 3 | 3 | 11.74 / 12.91 / 15.20 | 24,543 |
| Single | 12 | 1 | 10 | 13.95 / 15.95 / 16.86 | 13,336 |
| Batch | 12 | 10 | 10 | 46.05 / 56.32 / 74.98 | 135,324 |
| Single | 25 | 1 | 25 | 31.66 / 34.99 / 43.91 | 22,608 |
| Batch | 25 | 25 | 25 | 139.49 / 151.57 / 175.15 | 566,345 |

Raw evidence: `.tmp/phase07-benchmark.json`. These are local CPU measurements,
not production latency guarantees or concurrent load measurements.

Let B be selected deliveries, S shelters, W work records, R=6 resources and H
bounded weather samples. Indexing is linear in work/entity size; canonicalization
adds sorting. Candidate ranking costs O(B*S*log S). Uncached demand assessments
scan work records, so a conservative pipeline bound is
O(B*S*(W + R^2 + H) + B*S*log S), plus canonical sorting/serialization. This
does not claim an ideal O(B*S) implementation. Generation caches reuse unchanged
shelter demand. Memory includes frozen inputs, indexes, cached demand and output:
O(W + B*S*R + S*H), with serialization proportional to output bytes.

Defaults/caps: 25 shelters, 25 selected deliveries, 625 pair evaluations,
10,000 allocation records and 10,000 delivery records, 50 centres, 300 inventory
buckets. Server policy can lower work/pair/selection limits. Source TTL 900s,
clock skew 30s, coordinate TTL 300s, accuracy threshold 1000m. Invalid bounds
fail safely. CPU work runs in-process; production concurrency remains unmeasured.

## 13. Demonstration fixture paths

All are explicitly synthetic and planning-only under `examples/reallocation/`:

- `mid-route-cancellation.json`: recommend; original need zero, 50-unit bundle.
- `whole-bundle-alternatives.json`: recommend; three alternatives, complete fit ranking.
- `no-eligible-destination.json`: recommend; no whole-bundle fit.
- `competing-deliveries.json`: batch; deterministic demand competition.
- `same-shelter-reconfirmation.json`: recommend; new requirement revision.
- `partial-original-requirement.json`: recommend; original still needs 20 of 50.
- `simulate-reassignment.json`: simulate; hypothetical commitment transfer.
- `validate-reassignment.json`: validate; snapshot feasibility only.

The example README supplies Swagger and PowerShell instructions. All eight
JSON bodies returned 200 with their expected semantic results in separate
in-process checks. `.tmp/phase07-example-checks.json` records this evidence.

## 14. Exact verification commands

From the repository root, using the existing environment:

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
git branch --show-current
& .\.venv\Scripts\python.exe -m pytest -v --tb=short
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing --cov-report=json:.tmp/phase07-coverage.json
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe -m scripts.smoke_http
& .\.venv\Scripts\python.exe -m scripts.smoke_http --weather-fixture
& .\.venv\Scripts\python.exe -m scripts.smoke_allocation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_simulation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_reallocation_http
& .\.venv\Scripts\python.exe -m scripts.reallocation_fixture
& .\.venv\Scripts\python.exe -m scripts.benchmark_reallocation
& .\.venv\Scripts\python.exe .tmp/verify_phase07_examples.py
git -c core.safecrlf=false diff --check
```

Run the HTTP scripts sequentially with port 8002 free; they manage temporary
listeners. Do not run a separate development server during those checks. The
last Python helper is retained locally under ignored `.tmp/`; reusable public
verification is provided by the test suite, smoke scripts and fixture generator.
Execution logs and the SHA-256/test-ID preservation audit are also in `.tmp/`.

## 15. Remaining limitations and blockers

There are **no blockers for this local advisory phase**. Backend/front-end
integration, authenticated service transport, cloud deployment and Bedrock are
outside the requested scope and were not attempted or represented as passed tests.

Node must provide a complete whitelisted snapshot, authoritative tenant and
versions, and perform fresh transactional validation after NGO_ADMIN approval.
The AI does not query DynamoDB, verify a signed snapshot, observe a live volunteer,
reserve resources, clear backend requests or enact reassignment. Actual backend
transaction execution was inspected, not integration-tested against a live backend.

No splitting, multi-stop route optimization, driving ETA, continuous GPS,
volunteer availability or global multi-delivery optimization is implemented.
Greedy delivery-ID order is deterministic and may differ from a fair/global
optimum. Unknown requirements, risk, completeness and incompatible revisions
can prevent automatic recommendations. Snapshot-only runs need no network;
optional live weather retains existing provider availability/freshness limits.
Explicit demonstrations evaluate historical data as planning scenarios, never
as proof of present conditions. Quantitative risk changes represent commitment
coverage, not completed delivery, physical receipt or measured health outcomes.
