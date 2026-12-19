# AI Engine Phase 05 — Intelligent Resource Allocation and Optimization

Status: **complete — all final checks passed**. Verification results appear below.
Branch: `feature/ai-engine` (verified without switching). Scope: `ai-engine/`
only. Previous uncommitted Phase 01–04 work was retained. No commits, pushes,
merges, deployments, DynamoDB access, resource creation, backend changes or
actual inventory/allocation mutations were performed.

## 1. Files created and modified

Created application files:

- `app/algorithms/allocation.py`: pure eligibility, copied integer ledgers,
  two-pass simulation, balances, metrics and canonical output.
- `app/algorithms/priority_queue.py`: full-precision deterministic heap keys,
  priority breakdown and generation-tagged candidates.
- `app/algorithms/fair_share.py`: ceiling targets and Hamilton apportionment.
- `app/algorithms/distance.py`: validated Haversine and proximity normalization.
- `app/core/allocation_config.py`: frozen, validated server policy and version.
- `app/core/allocation_errors.py`: safe configured-limit error.
- `app/schemas/allocation.py`: scoped camelCase requests and typed output.
- `app/services/allocation_service.py`: existing risk/demand reuse, trusted
  snapshot recomputation, freshness and aggregate proposal validation.
- `app/api/routes/allocation.py`: four advisory endpoints.
- `app/utils/allocation_explanations.py`: deterministic calculated explanations.

Created verification/documentation files:

- `tests/test_allocation_math.py`, `tests/test_allocation_api.py`.
- `scripts/allocation_fixture.py`, `scripts/benchmark_allocation.py`,
  `scripts/smoke_allocation_http.py`.
- `AI_PHASE05_REPORT.md` (this file).

Modified integration files: `.env.example`, `README.md`, `app/main.py`,
`app/core/config.py`, `app/core/exceptions.py`, `app/api/routes/health.py`,
`tests/test_app.py` and `scripts/smoke_http.py`. The old OpenAPI assertions now
include the four implemented routes; readiness no longer calls allocation
unimplemented. Existing test cases were retained. Prior risk, weather and
demand algorithm/service/schema files were not changed for this phase.

Local ignored `.tmp/phase05-*` artifacts retain verification output, measured
benchmarks, full fictional request/response examples and a SHA-256 manifest of
pre-existing files captured before Phase 05 edits. These are generated evidence,
not application dependencies.

## 2. Implemented endpoints and contracts

| Method | Path | Data |
|---|---|---|
| POST | `/api/v1/allocation/recommend` | Single resource, many shelters/centres |
| POST | `/api/v1/allocation/batch` | Multiple independent resources |
| POST | `/api/v1/allocation/validate` | Aggregate supplied proposal validity |
| GET | `/api/v1/allocation/config` | Public frozen policy and version |

All use existing success/error envelopes, request IDs, no-store responses, safe
validation errors and lifespan-managed services. No endpoint persists a result.
The main response contains recommendations, resourceSummaries,
unfulfilledDemand, unusedInventory, manualReview, warnings, algorithmVersion,
generatedAt, snapshotMetadata, planningOnly, advisoryOnly, demandContext and
step/heap counters. Algorithm version is `resource-allocation-v1.0.0`.

Request caps are 25 shelters, 50 centres, 300 inventory buckets, 10,000 incoming
records, 25 risk snapshots/plans, six unique resources and 1,500 proposal lines.
Server settings may lower entity/proposal caps. Shared backend contracts validate
quantities as strict safe integers, tenant scope, stock accounting, occupancy
aliases and canonical `centre_resource` inventory IDs. Additional validators
reject duplicate centres, buckets, risk snapshots/plans and selections; scope
checks reject foreign or missing input references and repeated incoming IDs.
Missing/null coordinates return 422, not distance zero.

## 3. Architecture and hard constraints

Routes delegate to AllocationService. It reuses existing RiskService, the
existing risk assessment algorithm and Phase 04 `estimate_demand`. Algorithms
perform no I/O. Only the existing optional Open-Meteo integration may fetch
weather. The allocator copies local per-resource stock/demand ledgers; none of
the input models are mutated. Tests verify input immutability.

For each resource, supply is exactly the inventory bucket's availableQuantity.
Reserved, in-transit and distributed stock remain outside the ledger. A transfer
is a strictly positive integer bounded by both source stock and destination
demand. Only ACTIVE occupied shelters, ACTIVE centres and ACTIVE versioned
inventory can contribute. Versions are mandatory for actionable lines. No
resource substitution is possible; every ledger, line and metric retains its
resource type. Duplicate centre/shelter/resource lines are combined only after
the per-step trace is recorded.

Current demand is the existing engine's verified net unmet demand. Incoming
provenance is credited once; it is never added to source stock. Already stocked
or terminal delivered/cancelled/returned records recognized by the Phase 04
contract are excluded. Node must first apply its stronger linked-delivery
integrity checks (including orphan/reassignment/quantity mismatch and other
terminal/inconsistent records). AI does not infer missing delivery relationships.
An omitted incoming list is unknown unless a compatible backend summary supplies
it; `[]` explicitly attests there are no eligible incoming commitments.

Eligibility requires a complete nonprovisional risk assessment, fresh unexpired
real-provider weather evidence with complete coverage, a relevant forecast
window and known selected demand. Missing risk stays unknown and requires review;
it never becomes a low/zero priority. HIGH/CRITICAL risks can be eligible, while
every line still requires NGO approval. Empty shelters follow prior-phase review
rules and receive no allocations.

`snapshotGeneratedAt` is the caller's last-read attestation, default TTL 900s and
future clock skew at most 30s. Risk must have a matching fresh calculation time.
Weather checks include analyzed/fetched/observed times, expiry, full horizon and
coverage; observation age cannot exceed two hours. A forecast beginning at the
next whole hour is accepted. Entity update times indicate last modification,
not fresh retrieval; Node must not redate old snapshots.

Risk snapshots are disabled by default (`allowTrustedRiskSnapshots=false`).
When a secured Node deployment enables them, server policy recomputes score,
components, shortages, classification and versions from the supplied shelter,
incoming and weather, then compares the snapshot and checks weather location.
Supplied invalid snapshots are held for review rather than silently replaced
with a different score. Supplied weather remains caller-attested evidence;
this service does not authenticate/sign snapshots or independently re-fetch them.
The default compute path uses the existing managed provider service instead.

PROJECTED uses weather-adjusted Phase 04 projected net demand and is planning
only. Demo entities or synthetic weather also label results planning-only;
synthetic weather remains ineligible for actionable allocation. Validation
rejects demo/projected proposals. `totalVerifiedNetDemand` remains a current
total; `totalPlanDemand` and `demandBasis` explicitly identify planning quantities.

## 4. Priority formula and geographical distance

```text
D = clamp(100 * remaining demand / verified requirement, 0, 100)
D = 0 when requirement is zero
P = clamp(100 * (1 - distanceKm / 500), 0, 100)
Priority = 0.60 * riskScore + 0.25 * D + 0.15 * P
```

For projected plans the denominator is the corresponding projected requirement,
never presented as verified current need. Weights are configurable server policy,
finite and in 0..1, with sum within 1e-9 of one. The fairness ratio must be in
0..1 and distance scale strictly positive (default 500 km). Policy is frozen;
API bodies cannot override it. These weights/thresholds are prototype policy
assumptions, not empirically validated humanitarian decision rules.

Example: risk 80, remaining 50, requirement 100, distance 100 km:
`D=50`, `P=80`, weighted contributions `48 + 12.5 + 12 = 72.5`.

Haversine converts coordinates to radians and computes:

```text
a = sin²((lat2-lat1)/2) + cos(lat1)*cos(lat2)*sin²((lng2-lng1)/2)
distanceKm = 2 * 6371 * asin(sqrt(clamp(a, 0, 1)))
```

This is approximate spherical great-circle distance, not driving distance,
transport duration, terrain passability or route availability. Missing, boolean,
nonfinite or out-of-range coordinates are explicitly rejected. Tests cover equal
points, equatorial one-degree distance, poles, antipodes and the date line.

The heap uses the unrounded weighted Decimal score; displayed components and
scores round to two decimals. Remaining demand priorities are refreshed after
transfers. Tie order is priority descending, winter risk descending, remaining
demand ratio descending, raw distance ascending, shelter ID, centre ID.
The generation tag is an internal final discriminator, not a policy tie-break.

## 5. Fairness strategy

For eligible shelter s with initial net demand d[s]:

```text
target[s] = ceil(fairnessTargetRatio * d[s])
```

Default ratio is 0.20. If available eligible stock covers the sum of targets,
the fair-share pass budgets those targets. Otherwise it assigns the floor of
`supply * target[s] / totalTargets`, then awards remaining indivisible units by
largest integer remainder; equal remainders use shelter ID ascending. Integer
numerators avoid floating point apportionment drift. Zero demand gets target 0.

The pass selects feasible pairs by the same priority heap while respecting each
shelter's budget. The second pass uses remaining demand as quota. All eligible
centres are considered feasible for this phase; no geographic/route restrictions
are invented. Thus available stock can meet all quotas whenever total supply is
sufficient under these assumptions. Missing/inactive/frozen sources cannot fund
quotas. Scarcity does not guarantee minimum coverage; missed targets and manual
review exclusions are exposed explicitly. Deterministic IDs can disadvantage
later IDs in indivisible ties; no rotation/history policy exists.

With ten demands of 100 and supply 3, integer targets are 20 each. Hamilton
budgets give one unit each to the first three IDs. Every shelter remains below
its 20-unit target; all ten missed targets are reported. No fractional goods or
unsupported fairness guarantees appear.

## 6. Heap algorithm, pseudocode and complexity

```text
validate scope, identity, quantities, coordinates, policy and input limits
obtain/recompute existing risk assessments and demand estimates
check freshness, versions, risk quality and eligibility
precompute Haversine distances for all shelter/centre pairs
for resource in canonical enum order:
    copy eligible available stock and net demand into integer ledgers
    targets, fairBudgets = Hamilton(targets, total eligible stock)
    for phase in FAIR_SHARE, GREEDY_PRIORITY:
        quota = fairBudgets or remaining demand
        generation[s] = 0
        heap = all positive-stock / positive-quota feasible pairs
        while heap is not empty:
            candidate = pop highest priority (deterministic ties)
            skip if generation changed, source depleted or demand/quota zero
            quantity = min(source stock, shelter remaining, phase quota)
            subtract quantity from all three simulated balances
            record actual priority, phase, quantity and after-transfer balances
            increment that shelter's generation
            refresh that shelter's candidates against remaining positive sources
    combine pair/resource traces, retain first decision score and all later steps
    emit balances, independent resource metrics, exclusions and warnings
```

Each successful transfer exhausts a source or a shelter's phase quota. Each
phase therefore has at most S+C successful steps; two phases have at most
2(S+C) per resource. Quantity magnitudes do not control loop counts. Stale
candidates cannot transfer goods: generation and positive balances are checked
again before every transfer. No locks, repositories or network calls occur in
the pure allocator.

Let S be shelter count, C centre count and R selected resources. Distance setup
is O(S*C) time/space. Each phase seeds O(S*C) candidates. A refreshed shelter
with positive quota can only remain after a source is exhausted, at most C
times, so refresh insertion is O(C²). With K=O(S*C+C²), queue time is
O(R*K*log(K+1)) and transient heap space O(K). Stored traces/lines and balances
add O(R*(S+C)); distances add O(S*C). Input risk/demand context is separate.
This bound includes stale entries; it does not assume they disappear eagerly.
Scope/schema validation and current orchestration also scan incoming lists by
shelter, bounded O(S*M) for M<=10,000 incoming records. Existing weather analysis
and provider latency are excluded from the pure-engine bound and benchmarks.

This greedy policy optimizes its next priority decision subject to quotas; it
does not prove a globally optimal total utility, fairness or transport solution.

## 7. Complete manually traceable example

The maintained fictional fixture generates three shelters SH-000/001/002 with
verified blanket net demands 100/80/60, no shelter stock or incoming and one
centre CC-000 with available 150. All are active/version 1, have the same
coordinates (distance 0), complete test risk 90.5 and current requirements equal
to those demands. The test risk comes from the existing engine, not a typed-in
priority. These offline provider-shaped inputs are fictional; HTTP examples
retain demo flags and every resulting line is planning-only.

Risk contribution is 0.60*90.5=54.3. Proximity contribution is 15. Initial
remaining demand score is 100, contribution 25, so first priority is 94.3.
Targets are ceil(20%), namely 20/16/12, total 48. Supply 150 covers the targets,
so no Hamilton reduction is needed.

| Step | Phase | Shelter | Before demand | Priority | Quantity | Centre after | Shelter after |
|---|---|---|---:|---:|---:|---:|---:|
| 1 | Fair share | SH-000 | 100 | 94.3 | 20 | 130 | 80 |
| 2 | Fair share | SH-001 | 80 | 94.3 | 16 | 114 | 64 |
| 3 | Fair share | SH-002 | 60 | 94.3 | 12 | 102 | 48 |
| 4 | Greedy | SH-000 | 80 | 89.3 | 80 | 22 | 0 |
| 5 | Greedy | SH-001 | 64 | 89.3 | 22 | 0 | 42 |

After each fair allocation its remaining ratio is 0.8, demand score 80,
contribution 20 and recalculated priority 54.3+20+15=89.3. Still untouched
shelters at 94.3 precede it. At the start of greedy all ratios are 0.8, so ID
ties select SH-000 then SH-001. Source exhaustion ends allocation.

Combined lines are 100 (20 fair + 80 greedy), 38 (16+22) and 12 (12+0).
Initial source 150 = allocated 150 + remaining 0. Demand conservation is
100=100+0, 80=38+42, 60=12+48. Total remaining demand is 90, coverage is 62.5%,
utilization 100%, fair-share total 48 and all three minimum targets are met.
Source inventoryVersion and shelter requirementVersion are 1 on every line.
Each line retains its first priority 94.3 and every step's actual later priority.

## 8. Metrics, explanations and API examples

All balance rows are included, even zero/ineligible ones. For every known demand
row: initial = recommended + remaining. For every supplied inventory bucket:
initialAvailable = recommended + remainingAvailable. Unknown values are null,
never implicitly zero. Known and eligible totals are distinct. If an active
centre lacks a selected bucket, total supply is null and its known subtotal is
still reported. Projected aggregate overflow yields manual review and null
aggregate demand, without unsafe JSON integer quantities or over-allocation.

Coverage is allocation/total known plan demand, or 100% for zero demand;
unknown total means null coverage. Utilization is allocation/all known supplied
available stock, or 0% for zero stock. Thus inactive supply still appears in raw
totals but not eligibleSupply. Reported remaining demand includes known
ineligible shelters, so it cannot imply all need has been addressed merely
because an actionable subset was served. Fairness achievement counts eligible
shelters (including a zero-demand zero-target shelter); excluded shelters have
their own reasons. Critical shelters supported, unmet IDs and manual-review
IDs are retained per resource, without adding unlike resource units.

Explanations contain actual IDs, resource, quantity, risk/classification,
verified current and plan net demand, initial available source stock, approximate
distance, first priority contribution breakdown, both phase contributions,
final balances, source/requirement versions, algorithm and approval requirements.
No generative model is invoked. Repeated source-stock metadata across lines is
not additive; source balances provide authoritative totals for this simulation.

A complete fictional request is reproducible through:

```python
from scripts.allocation_fixture import fixture_request
body = fixture_request(demands=(100, 80, 60), supplies=(150,), demo=True)
# POST body to /api/v1/allocation/batch (CURRENT, resourceTypes=["BLANKET"])
# Production snapshots must instead come from authenticated fresh Node reads.
```

The fixture includes all six requirement rows, coordinates, tenant IDs, versions,
inventory accounting and risk snapshots. Its weather is an offline stand-in for
the trusted Node boundary, never live evidence. Trust is disabled on ordinary
servers; temporary smoke applications explicitly enable this test seam.

Selected fields of the actual generated response (inside success/message/data):

```json
{
  "algorithmVersion":"resource-allocation-v1.0.0",
  "planningOnly":true,
  "allocationSteps":5,
  "recommendations":[
    {"shelterId":"SH-000","collectionCentreId":"CC-000","resourceType":"BLANKET","quantity":100,"riskScore":90.5,"priorityScore":94.3,"fairShareContribution":20,"priorityAllocationContribution":80,"inventoryVersion":1,"requirementVersion":1,"planningOnly":true},
    {"shelterId":"SH-001","collectionCentreId":"CC-000","resourceType":"BLANKET","quantity":38},
    {"shelterId":"SH-002","collectionCentreId":"CC-000","resourceType":"BLANKET","quantity":12}
  ]
}
```

This is explicitly a field excerpt, not the full typed schema. The retained
`.tmp/phase05-example-request.json` and `phase05-example-response.json` contain
the full generated example; README explains request construction and HTTP calls.

Validate adds the following to a full batch request:

```json
{"proposedAllocations":[{"shelterId":"SH-000","collectionCentreId":"CC-000","resourceType":"BLANKET","quantity":30,"requirementVersion":1,"inventoryVersion":1}]}
```

Validation sums shared-source and shared-destination lines, including duplicate
proposals. It checks eligibility, references, selected resources, current demand,
available stock and versions. Unknown references return structured violations;
negative/fractional/boolean/zero/over-1,000,000 proposal quantities return 422.
Validation does not require that a valid proposal match the heuristic's selected
priority plan. It checks supplied-snapshot feasibility, not approval or optimality.

## 9. All twenty mandatory scenarios

All passed in `test_allocation_math.py` (some related scenarios share a test).

| # | Scenario | Verified result |
|---:|---|---|
| 1 | Demand 100/80/60, stock 150 | 150 allocated, 90 unmet, stock 0 |
| 2 | Demand 150, stock 300 | 150 allocated, stock 150 |
| 3 | Demand 200, stock 200 | 200 allocated, 100% coverage |
| 4 | Zero supply | No allocation, all demand retained |
| 5 | Zero demand | No allocation, all stock retained, coverage 100% |
| 6 | Higher/critical risk at equal demand/distance | Fair 20 each, remaining 30 to higher risk: 20/50 |
| 7 | Equal priorities | Canonical ID ordering, repeated equal results |
| 8 | Multiple resource types | All six independently conserved; differing stock tested too |
| 9 | Multiple centres | Individual source bounds and multiple source usage |
| 10 | Geographic proximity | Equal-risk/demand allocation selects nearer centre |
| 11 | Inactive shelter | No allocations; explicit exclusion/review |
| 12 | Inactive centre | No source allocation; frozen inventory tested too |
| 13 | Required 100, shelter available 20, incoming 50 | Maximum recommendation 30 |
| 14 | Missing vulnerable population/risk | Null risk and manual review, no invented zero |
| 15 | Ten demands 100, stock 3 | First three IDs receive one; all ten missed targets visible |
| 16 | Million-unit quantities | 2,000,001 in two steps; split metadata says three backend parts |
| 17 | Repeated identical requests | Identical output under fixed clock; real timestamp metadata excluded as appropriate |
| 18 | Input order independence | Reversed/shuffled shelters, centres, inventory/resources preserve results |
| 19 | Inventory conservation | Every bucket initial = recommended + remaining |
| 20 | Demand conservation | Every known shelter/resource initial net = recommended + remaining |

## 10. Randomized invariants and new testing

Exactly 1,000 separately collected deterministic randomized scenarios use
`random.Random(20261218 + seed)` for seeds 0..999. Each varies 1..5 shelters,
1..4 centres, 1..6 resources, quantities 0..20 or up to 1,000,000, inactive
shelters/centres, frozen buckets, global coordinates and fairness ratios
0/0.2/0.5/1. Every source also contains nonavailable reserved/in-transit/
distributed quantities to prove they are not allocated.

Every scenario verifies integer positive lines, no source or demand excess,
both conservation equations, line uniqueness, phase/step quantity sums,
priority range, version presence, tenant/active/occupancy constraints and
per-resource totals. Each is rerun with shuffled input and reversed prepared
estimates and must produce exactly equal output. Quantities of 1,000,000 and
2,000,001 are exercised without per-unit loops. Random fixtures are offline
provider-boundary stand-ins, not weather validation or field experiments.

Additional tests cover all four APIs, disabled/computed/synthetic/mixed/trusted
risk paths, freshness and location mismatch, malformed entities, duplicate
incoming/plans/buckets, coordinates, strict quantities, invalid weights,
source/demand overflow, current/projected/demo separation, unavailable demand,
resource independence, delivered incoming credit, source versions, stale
proposals, aggregate split-proposal validation and configured request limits.

## 11. Automated verification and coverage

| Final check | Result |
|---|---|
| `python -m pytest -v --tb=short` | **1,579 passed**, 47.30s |
| Existing regression cases | **471 preserved and passed** |
| New algorithm cases | **1,036 passed**, including 1,000 fixed-seed scenarios |
| New API/integration cases | **72 passed** |
| Total new cases | **1,108 passed** |
| `python -m pytest --cov=app --cov-report=term-missing` | **1,579 passed**, 90.83s |
| Combined statement/branch coverage | **98.77%** (90% required) |
| Pure allocation/distance/priority queue coverage | **100% each** |
| `python -m ruff check .` | **Passed** |
| `python -m mypy app` | **Passed**, 52 source files, strict configuration |
| `python -m pip check` | **Passed**, no broken requirements |
| Actual localhost HTTP checks | **106 passed** |
| `git diff --check` | **Passed**; only Git LF/CRLF normalization notices |
| Final failed / skipped / blocked automated tests | **0 / 0 / 0** |

The pre-edit SHA-256 manifest comparison found exactly the eight integration/
documentation changes listed in section 1 and no missing pre-existing files.
All earlier weather/risk/demand source and test files and all four previous
phase reports remained byte-for-byte unchanged. The Git branch remained
`feature/ai-engine`. Earlier development failures (annotation import, proposal
limit validation and the HTTP probe Content-Type) were fixed and rerun; none
remain in the final results. An earlier coverage run overlapped a host/tool
interruption and took 2,434.07 seconds; the final completed run above is the
recorded verification, and neither duration is an allocator benchmark.

Detailed logs are retained in `.tmp/phase05-pytest-v.txt`,
`.tmp/phase05-new-tests.txt`, `.tmp/phase05-coverage.txt` and
`.tmp/phase05-coverage.json`. Warnings are treated as errors by the existing
pytest configuration; coverage measures branches as well as statements.
No new dependency was required; the existing virtual environment and lockfiles
were retained. The existing baseline had 471 tests; none were removed.

## 12. Measured performance

Final measured environment: **Python 3.13.14**, Windows 11
`Windows-11-10.0.26300-SP0`, CPU string
`Intel64 Family 6 Model 186 Stepping 2, GenuineIntel`, 16 logical CPUs.
The existing venv and dependency lock were used, with no coverage instrumentation
or concurrent test suite during this final measurement.

| Shelters | Centres | Resources | Pair/resource candidates | Min ms | Median ms | Max ms | Successful steps | Heap pops | Stale skipped |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 5 | 3 | 1 | 15 | 1.022 | 1.247 | 2.403 | 7 | 18 | 11 |
| 15 | 15 | 3 | 675 | 41.649 | 54.663 | 79.860 | 72 | 849 | 777 |
| 25 | 50 | 6 | 7,500 | 1,131.498 | 1,321.717 | 1,596.770 | 444 | 18,306 | 17,862 |

These are the final observed values in `.tmp/phase05-benchmark.json`, rounded
to three decimals here. Candidate counts describe S*C*R possible pair/resource
combinations, not all initial and refreshed heap insertions. Stale entries are
included in the reported heap work rather than hidden from performance claims.

The benchmark uses `time.perf_counter`, one warm-up, 15 measured calls per size,
million-unit demands, 200,000 stock per source/resource and fixture preparation
outside timing. It includes eligibility, distances, heap work, typed output,
metrics and explanations; it excludes risk/demand preparation, JSON/HTTP and
network latency. Measurements are observations on this machine, not an SLA or
production concurrency guarantee. The largest case reaches the configured
25-shelter/50-centre/300-inventory-bucket limit. Large per-bucket quantities do
not increase successful transfer counts.

## 13. Actual localhost HTTP verification

Passed, sequentially on **127.0.0.1:8002**:

| Script/mode | Actual HTTP checks | External calls |
|---|---:|---:|
| Existing `smoke_http.py`, weather disabled | 43 | 0 |
| Existing `smoke_http.py --weather-fixture` | 43 | 0 |
| New allocation smoke, trusted snapshots disabled | 10 | 0 |
| New allocation smoke, isolated trusted test seam enabled | 10 | 0 |
| Total | 106 | 0 |

The new smoke uses real temporary Uvicorn sockets, all four allocation endpoints,
planning labels, positive batch/single agreement, aggregate over-allocation,
stale snapshots, null coordinates, duplicate inventory, missing fields and
malformed JSON. Positive fictional recommendations remain planning-only.
All temporary servers stop; occupied ports abort without touching their owner.
An initial smoke assertion omitted Content-Type for malformed JSON and therefore
received a legitimate 422 body-type error; the probe was corrected to send
`application/json` and the complete smoke reran successfully. No live provider
verification was attempted or claimed in this phase.

## 14. Backend compatibility findings and integration instructions

Read-only inspection used `git show origin/feature/backend:<path>` at commit
`71f3eb3fddc3e1029025e7c79f0ce449cfa7751a`, without checking out the branch.
Reviewed backend README, PHASE05/06/07 reports, entity models,
allocation-calculations, allocation-service, allocation validators and frontend
DTO projections. Existing AI_PHASE01–04 reports and current AI contracts were
read before implementation.

- Resources match all six backend resource names. Backend risk labels are
  TitleCase; the reused risk assessment retains riskLevel as well as its
  uppercase classification. Inventory identity is `centre_resource`.
- Available, reserved, in-transit and distributed inventories are separate;
  received equals their sum. Only available stock is simulated here.
- Active commitments include APPROVED, legacy RESERVED and IN_TRANSIT once per
  allocation. Linked delivery consistency is authoritative in Node; the AI
  wrapper cannot reconstruct omitted linked state.
- Full management shelter data is necessary; frontend projections omit important
  capacity/vulnerability/requirement/version fields.
- Proposal HTTP validation is strict: only shelterId, collectionCentreId,
  resourceType, quantity (1..1,000,000), priorityScore and explanation (<=2,000
  characters) are accepted. It rejects recommendationSource, actor and source
  version metadata. The HTTP creation path is MANUAL; internal trusted
  `AllocationService.propose(..., source='AI')` is the future AI adapter seam.
- A proposal creates PROPOSED state and reserves no stock. Approval requires
  NGO_ADMIN, allocation version, fresh requirement revision, changed-requirement
  acknowledgement when applicable, commitment integrity, no linked delivery on
  a proposal, enough fresh net demand and enough active available source stock.
  Only the backend approval transaction moves available into reserved and
  creates pending delivery/audit/movement records with its own fences.
- Requirement revision falls back to shelter version in the backend. AI requires
  explicit requirementVersion for actionable lines; the future adapter should
  fill it from that authoritative fallback if the old entity lacks the field,
  and preserve the original shelter version too.

Future Node adapter sequence:

1. Authenticate/authorize the NGO actor and derive the tenant; reload full active
   shelters, source buckets and eligible commitment/delivery relationships.
2. Populate versions and actual fresh-read time; obtain current risk or enable
   trusted snapshots only behind this authenticated boundary.
3. Reject planningOnly/demo/manual-review-ineligible lines. Reload and compare
   source inventoryVersion and requirementVersion; do not trust AI stock as
   persisted state. Check current active status and commitment integrity again.
4. Split combined lines above one million into bounded proposal parts (count
   returned as backendProposalPartCount). Validate all parts together; do not
   validate each independently against the same unchanged snapshot.
5. Select only allowed proposal fields, and call the backend internal trusted AI
   source seam. Do not post the raw recommendation to the public HTTP create
   route. Keep version/trace evidence in the adapter's intended audit context.
6. Obtain explicit NGO approval through Node's existing workflow. Let its
   authoritative fresh, conditional transaction reserve inventory and create
   delivery work. Concurrent proposals are not reservations or guarantees.

No Node adapter, backend API modification or integration deployment was added.

## 15. Exact local verification commands

From `C:\Users\pkpar\WarmGrid_AI\ai-engine`, using the existing venv:

```powershell
git branch --show-current
& .\.venv\Scripts\python.exe -m pytest -v --tb=short
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing --cov-report=json:.tmp/phase05-coverage.json
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
& .\.venv\Scripts\python.exe -m scripts.smoke_allocation_http
& .\.venv\Scripts\python.exe -m scripts.benchmark_allocation
```

The existing environment's Python launcher required sandbox escalation in this
session; it ran in place, without reinstalling dependencies. Run HTTP scripts
sequentially because they deliberately use port 8002. No backend/cloud credentials
are required. Benchmark JSON records environment and raw measured timing range.

## 16. Limitations and blockers

The policy is a deterministic greedy prototype, not a proven global optimum,
validated humanitarian policy, road-route planner or forecast model. Fairness
is limited by known eligible supply and indivisible resources. There is no
historical rotation policy for equal-ID ties. Configured request sizes are
bounded; production concurrency/load testing has not been done. CPU allocation
runs within the application process and can delay other work at the largest
permitted sizes; production worker/concurrency design remains future work.

Freshness and snapshot trust remain an authenticated Node responsibility. The
service has no service-to-service authentication implementation or persistence;
keep the existing loopback binding. The trusted-snapshot switch is false by
default and should not be enabled on an untrusted interface. Complete live
weather is required for current actionable risk; offline fixtures prove logic,
not provider availability or field accuracy. Demo/projected outputs are not
approvable. Validation never replaces Node's latest conditional approval checks.

No implementation blockers remain. All final automated checks passed. Skipped or
not-performed work: new live weather tests (not required for this phase), backend
test execution, authenticated Node adapter, real proposal creation/approval,
production load testing, What-If simulation, dynamic rerouting, Bedrock, frontend
integration and cloud deployment. These are deliberately outside AI Phase 05.
