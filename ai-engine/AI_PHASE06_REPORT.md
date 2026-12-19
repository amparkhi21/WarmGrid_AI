# AI Engine Phase 06 — What-If Simulation and Scenario Comparison

**Status: complete. All required final checks passed.**

Implemented on `feature/ai-engine`, using Python 3.13.14 and the existing venv.
All changes are inside `ai-engine/`. No branch switch, commit, push, merge,
deployment, backend/frontend/infrastructure modification, DynamoDB access,
actual inventory mutation or delivery reassignment was performed.

## 1. Files created and modified

Created application modules:

| File | Responsibility |
|---|---|
| app/algorithms/simulation.py | Immutable baseline, canonical hashes, affected-shelter reuse and calculation pipeline |
| app/algorithms/scenario_modifications.py | Typed changes, semantic validation, canonical ordering and independent copies |
| app/services/simulation_service.py | One-time weather capture, run/compare/validate orchestration and partial outcomes |
| app/schemas/simulation.py | Scoped camelCase scenarios, inputs, metrics, differences and responses |
| app/api/routes/simulation.py | Four simulation endpoints |
| app/core/simulation_config.py | Frozen server policy and computational bounds |
| app/core/simulation_errors.py | Typed scenario rejection and safe API errors |
| app/utils/scenario_comparison.py | Resource/shelter/allocation deltas and conditional objective preferences |
| app/utils/simulation_metrics.py | Per-resource metrics and explicit conservation guards |
| app/utils/simulation_explanations.py | Deterministic explanations from calculated values |

Created verification/demonstration files:

- `tests/test_simulation_math.py`, `tests/test_simulation_api.py`.
- `scripts/simulation_fixture.py`, `scripts/smoke_simulation_http.py`,
  `scripts/benchmark_simulation.py`.
- Eight JSON files and a README under `examples/simulation/` (section 13).
- `AI_PHASE06_REPORT.md` (this report).

Modified nine existing files: `app/main.py`, `app/core/config.py`,
`app/core/exceptions.py`, `app/api/routes/health.py`,
`app/algorithms/allocation.py`, `tests/test_app.py`, `scripts/smoke_http.py`,
`.env.example` and `README.md`.

The allocation change is a private, default-off simulation planning argument.
Only simulation may use complete synthetic-weather scores, while preserving
their provenance/provisional/manual-review flags and enforcing planning-only
output. Its capture-time skew allowance is also simulation-only. Existing
allocation HTTP schemas and stricter eligibility behavior remain unchanged.
Readiness/OpenAPI assertions were updated for the four added endpoints; no
previous test cases were removed. Existing risk/weather/demand source files,
shared entity contracts, dependency files and all five earlier reports were
preserved. A pre-edit SHA-256 manifest contains 85 existing files; generated
verification evidence is retained under ignored `.tmp/phase06-*` paths.

## 2. Implemented endpoints

| Method | Endpoint | Input and result |
|---|---|---|
| POST | /api/v1/simulation/run | baseline + scenario; baseline/scenario points and comparison |
| POST | /api/v1/simulation/compare | baseline + 1..5 scenarios; independent outcomes and optional objective preference |
| POST | /api/v1/simulation/validate | baseline + scenario; validity/issues without weather fetch or calculation pipeline |
| GET | /api/v1/simulation/config | Types, objectives, bounds, versions and configured planning capabilities |

All preserve the existing success/message/data envelope, camelCase fields,
request IDs, no-store behavior, safe errors and managed lifespan. Results have
simulationId, baseline, scenario/scenarios, comparison information, resource and
shelter metrics, allocationChanges, explanations, warnings, assumptions,
snapshotVersion, weatherSnapshotVersion, configurationVersion, algorithmVersion
and generatedAt. Every result is `simulationOnly=true`, `planningOnly=true`.
Version: `what-if-simulation-v1.0.0`.

Structural/tenant errors and computational-limit violations return safe 422
envelopes; malformed JSON returns 400. Semantic single-run errors return 422;
validate returns `valid=false` with codes. Compare retains an INVALID outcome
with issues and no fabricated result while valid siblings continue. PARTIAL
means incomplete/uncertain source calculations; COMPLETED means numerically
complete, never authorized or operationally feasible. Single partial runs retain
known quantities, null unknown values, warnings and manual-review indicators.

## 3. Supported types, constraints and ordering

| Type | Fields / behavior |
|---|---|
| TEMPERATURE_CHANGE | temperatureDeltaCelsius, optional shelterIds; equal air/apparent shift |
| ADDITIONAL_DONATION | centreId, resourceType, quantity; assumed hypothetical centre receipt |
| INVENTORY_REDUCTION | centreId, resourceType, quantity; available stock only |
| OCCUPANCY_CHANGE | shelterId; exactly one newOccupancy, occupancyDelta or occupancyChangePercent; optional newVulnerablePopulation |
| REQUIREMENT_CHANGE | shelterId, resourceType, newRequiredQuantity; projected override only |
| COLLECTION_CENTRE_UNAVAILABLE | centreId; exclude from new recommendations |
| DELIVERY_DELAY | allocationId, newExpectedArrivalAt; later than known active ETA |
| COMBINED_SCENARIO | 2..20 compatible typed modifications |

Definition shape: id, name, type, modifications. Single types require exactly one
matching operation. BASELINE is reserved. Canonical operation order is temperature,
centre availability, donation, reduction, occupancy, requirement, delay. Duplicate
or opposing bucket changes, repeated population/requirement/centre/shipment edits
and overlapping temperature scopes are rejected. Different resources remain
independent. There is no arbitrary expression or dynamic code evaluation.

Bounds: 25 shelters, 25 centres by default (server-configurable up to 50), five
comparison scenarios, 20 modifications per scenario, 300 inventory buckets,
10,000 incoming records, six resources and 25 weather/plan records. Server policy
may lower caps. The request compute budget is
`S * C * R * (scenarioCount + 1) <= 45000`. All entities remain tenant-scoped;
unknown references, duplicate IDs, invalid coordinates, nonfinite numbers,
fractional/negative/boolean stock quantities and invalid horizons are rejected.

Temperature adjustment is finite within +/-30 Celsius, with a lower server cap
available. Changed measurements must remain within -150..100 Celsius. Current
air/apparent and forecast minimum/maximum/mean air/minimum apparent temperatures
receive the same delta. Uniform shifts preserve temperature drop, coldest time,
wind, precipitation, coverage and timestamps. Nulls stay null. Equal apparent
and air shifts are an explicit hypothesis, not recomputed physiological wind chill.

Occupancy changes are relative to baseline projected occupancy, or verified
occupancy when no projection exists. Decimal HALF_UP gives 100+30%=130 and
2+25%=3. Vulnerability scales from the known verified proportion using exact
integer ceiling and is capped at the new population. Unknown vulnerability
stays unknown; zero-to-positive occupancy without evidence requires review.
An explicit count must fit the new population.

Occupancy projection uses only explicit Phase 04 server policies. Its per-person
requirement remains `max(verifiedRequired, ceil(projectedPeople * rate))`; a
population decrease cannot silently erase verified need. An explicit hypothetical
requirement update may replace projected need and uses source
HYPOTHETICAL_SIMULATION with authorizationReference SIMULATION_ONLY. The reused
Phase 04 row calls explicit future updates AUTHORIZED_UPDATE; the simulation
marker is not real authorization. Verified current requirement fields remain
unchanged. No per-person rates, arrivals, trends or weather buffers are invented.

Donation requires an existing bucket, including an explicit zero bucket. It
assumes receipt into simulated available/accounted stock, never real pending
donations. Reductions leave reserved/in-transit/distributed categories intact.
The adjustment ledger preserves:

```text
sourceReceived + hypotheticalReceived
    = simulatedAccountedReceived + unavailableQuantity
```

Centre unavailability retains all physical stock and commitments. It does not
cancel shipments, change deliveries or reassign custody. Delays retain a current
commitment once per allocation but recalculate projected eligibility against the
shared inclusive [snapshot time, horizon end] interval. Unknown, late, overdue
and already-stocked/terminal incoming follow existing Phase 04 rules. Node must
still apply authoritative linked-delivery integrity before supplying a baseline.

## 4. Calculation pipeline and immutable weather capture

1. Validate the full tenant-scoped baseline and request budget.
2. Capture source weather once. SNAPSHOT_ONLY performs no I/O; explicit FETCH_ONCE
   obtains omitted locations through the existing managed WeatherService/cache.
   Identical coordinates coalesce. Explicit null weather remains missing.
3. Recalculate baseline current-state risk with existing `assess_shelter`.
4. Call existing Phase 04 `estimate_demand` for 24/48-hour planning.
5. Calculate separately labelled planning risk from projected population,
   vulnerability, requirements, unchanged shelter stock and horizon incoming.
   Weather buffers were already evaluated once; no circular feedback occurs.
6. Run existing Phase 05 fair-share/heap allocation and verify both conservation
   equations. Allocations never update shelter stock or feed back into risk.
7. Freeze source JSON, captured weather, complete baseline results and all
   configuration as immutable bytes in a frozen dataclass, with SHA-256 hashes.
8. Decode independent copies for each scenario. Apply its validated changes;
   reuse unaffected risk/demand calculations and recalculate only affected shelters.
9. Independently rerun allocation, conservation, metrics and comparisons.

Frozen baseline contains full source shelters/requirements/stocks, centre
inventory, incoming, weather, versions, read time, risk, current/projected demand,
recommendations and configuration. It has no nested mutable model references.
Copies returned by source()/weather()/result() cannot modify its bytes.

Stock-only and centre-unavailability scenarios reuse all shelter calculations.
Temperature targets, occupancy/requirement targets and the destination of a
delayed shipment are recalculated. Response fields recalculatedShelterIds and
reusedShelterIds expose this behavior. Current-state risk is retained separately;
planning risk is explicitly HYPOTHETICAL_BEFORE_ALLOCATION. Source donation or
recommended allocation cannot appear to lower shelter risk through receipt.

Numerical scores in optional input riskSnapshots are not trusted: only their
weather context may seed the source capture, and all scores are recomputed.
Supplying both direct weather and risk weather for one shelter is ambiguous and
rejected. Source weather remains caller-attested planning input; no signature,
service authentication or live-provider verification is implied by supplying it.

Capture follows the source read. Simulation-only freshness validation permits
the configured small clock skew (default 30s) without redating input or weather.
A test advances the clock during capture and checks the unchanged read time,
later analyzed time and single shared fetch. Larger timing disagreement stays
partial. Operational allocation keeps its original stricter weather checks.

Calculations use the frozen snapshot time and allow explicit historical replay.
sourceSnapshotStaleAtExecution and weatherStaleAtExecutionShelterIds separately
flag wall-clock age; historical data is not relabelled current. Explicitly stale
or incomplete weather at the reference time remains uncertain. Complete synthetic
weather can support labelled hypothetical planning only, retaining synthetic,
provisional and manual-review flags. Existing allocation APIs still exclude it.

## 5. All twenty mandatory mathematical scenarios

All passed in `tests/test_simulation_math.py`; related tests include parameters.

| # | Scenario | Verified result |
|---:|---|---|
| 1 | Donation +100; demand 240, stock 150 | Baseline allocated150/unmet90/coverage62.5%; scenario stock250/allocated240/unmet0/unused10/coverage100%; +37.5 percentage points |
| 2 | Stock100, reduce40, demand100 | Remaining demand40; reserved10/in-transit20/distributed30 preserved |
| 3 | Temperature -5 | Cold severity never decreases; scores bounded 0..100 |
| 4 | Temperature +5 | Cold severity never increases; source weather remains frozen |
| 5 | People100 +30%, explicit one-blanket policy | Projected people130, requirement130, verified requirement100; vulnerable75 becomes98 |
| 6 | People100 -30% | Projected people70; verified/projected requirement floor remains100 |
| 7 | Centre unavailable | No recommendation uses that centre; physical stock and incoming20 remain |
| 8 | Incoming50 ETA12h ->36h | At24h eligible0/net100; at48h eligible50/net50; current commitment unchanged |
| 9 | Requirement50 ->100 | Verified50 retained; projected physical/net shortage100 |
| 10 | Multiple resources | Blanket donation clears blanket shortage; jacket metrics/shortage remain unchanged |
| 11 | Exact supply coverage | Allocation100, unused0, coverage100% |
| 12 | Zero stock | Allocation0, all known demand retained, no division error |
| 13 | Zero demand | Allocation0, stock100 unused, coverage100% |
| 14 | Cold + occupancy + donation | Projected people130/need130, source stock200, allocation130; dependent calculations consistent |
| 15 | Baseline immutability | Caller inputs and all frozen bytes unchanged after successful and rejected scenarios |
| 16 | Five-scenario isolation | Independent source stocks150/175/200/225/250; mutating one returned view does not alter siblings/baseline |
| 17 | Deterministic execution | Exact repeated points and fixed-clock API responses match |
| 18 | Invalid reduction | 101 removed from100 rejected with REDUCTION_EXCEEDS_AVAILABLE |
| 19 | Missing weather | Known demand100 retained, allocation0, risk null and manual review |
| 20 | Conservation | Every source and shelter/resource balances; no duplicate recommendation keys |

## 6. Randomized simulation invariant checks

Exactly **500** separately collected cases use `random.Random(260618 + seed)`
for seeds 0..499. Cases vary 1..3 shelters/centres, 1..3 resources, 24/48-hour
horizons, quantities up to100 or1,000,000, inactive sources/destinations, frozen
buckets, donation size, temperature delta and occupancy changes. Every bucket
includes reserved10/in-transit20/distributed30 to prove those are not allocated.
The existing 1,000 randomized Phase 05 cases also remain in the regression suite.

For every new case the baseline and scenario verify:

```text
eligible source stock = recommended allocation + eligible unused stock
known shelter/resource net demand = recommendation + remaining demand
source received + hypothetical receipt = accounted receipt + excluded stock
```

Checks additionally verify integer positive recommendation lines, no duplicate
keys, nonnegative stocks/population, valid vulnerability bounds, resource
independence, identical repeated output, one source-weather hash, caller-input
immutability and unchanged frozen bytes. No randomized test accesses a database
or provider. Offline normalized-weather fixtures exercise calculation boundaries,
not real-world accuracy or live provider availability.

## 7. Baseline immutability and regression preservation

The baseline stores only immutable bytes/strings; nested Pydantic models are
decoded for each operation. Tests attempt assignment to the frozen dataclass,
mutate a returned scenario view, reject an invalid reduction and compare all
original bytes/input dictionaries afterward. Five independent results and
repeated identical calculations remain equal as expected.

A comparison test counts baseline construction and provider transport calls:
one baseline computation, one coalesced capture for three equal locations, zero
per-scenario fetches. Validation patches risk/demand/allocation/weather functions
to fail if called and still succeeds. Stock-only tests similarly forbid shelter
recalculation. AWS client factories are blocked in a simulation integration test.

The Phase 05 verbose test log was compared with the Phase 06 log: all **1,579
original test IDs** were retained, with **zero missing**. Earlier test/source
files were not overwritten; only documented integration expectations changed.

Final SHA-256 audit: **85 pre-existing files checked, 9 intended modifications,
76 byte-identical files, zero missing files**. The five previous reports and
unchanged calculation/service contracts remain intact. Evidence is retained in
`.tmp/phase06-preservation.json`. Final `git diff --check` passed and the branch
remained `feature/ai-engine`.

## 8. Comparison metrics and explanations

Each resource has before/after/delta values for available/eligible inventory,
verified current and projected requirements, physical shortage, net demand,
recommended allocation, remaining demand, unused/eligible-unused stock, coverage,
utilization, critical/high/unscored counts, maximum risk, unmet/manual-review
shelter counts/IDs, fair-share quantity/coverage and minimum/critical coverage.
Shelter differences include population, vulnerability, current/projected need,
incoming, allocation, remainder, fairness, coverage, risk and review state.
Allocation changes compare centre/shelter/resource recommendation keys only.

Unlike units are never added. Percentage changes are percentage points; score
changes are score points. Zero demand/zero fairness target gives100% coverage;
zero stock gives0% utilization. Unknowns and unsafe aggregate totals remain null,
not fabricated zero. Maximum risk is null if any active planning shelter is
unscored. Raw supplied stock and eligible stock remain separate. Risk counts
repeat the active planning cohort per resource as context, not additive totals.

Optional objectives rank one selected resource: MINIMIZE_UNMET_DEMAND,
IMPROVE_CRITICAL_SHELTER_COVERAGE or IMPROVE_MINIMUM_SHELTER_COVERAGE. Only complete
calculated scenarios participate; ties use scenario ID ascending. Critical
preference uses the fixed baseline active critical cohort, while displayed
scenario critical coverage uses its own cohort. Changed demand/cohorts and
assumed receipt/availability are disclosed as trade-offs. Preference is
conditional among supplied scenarios, not universal and not necessarily better
than the baseline. No preference is returned without an explicit objective.

Deterministic text uses actual values; for the mandatory example it reports
62.5% ->100% coverage (+37.5 percentage points) and remaining demand90 ->0.
Explanations name affected shelters, resources still insufficient, projected
requirement changes, assumptions and manual-review limitations. No Bedrock call
or generative explanation is used.

## 9. Performance benchmarks

Measured final environment: Python **3.13.14**, Windows 11
`Windows-11-10.0.26300-SP0`, processor
`Intel64 Family 6 Model 186 Stepping 2, GenuineIntel`, 16 logical CPUs.
No test suite or coverage instrumentation ran concurrently with these measurements.

| Mode | Shelters × centres × resources | Min ms | Median ms | Max ms | Response bytes |
|---|---|---:|---:|---:|---:|
| Single scenario |3 × 2 × 2|21.820|23.045|32.714|230,057|
| Five scenarios |3 × 2 × 2|66.501|81.143|89.761|719,199|
| Single scenario |10 × 10 × 3|105.076|110.240|160.196|903,857|
| Five scenarios |10 × 10 × 3|291.068|314.859|332.192|2,823,022|
| Single scenario |25 × 25 × 6|674.043|755.446|766.064|3,170,713|
| Five scenarios |25 × 25 × 6|2,090.190|2,203.471|2,468.242|10,040,515|

These are the final observed values in `.tmp/phase06-benchmark.json`, rounded to
three decimal places here. They supersede interim measurements taken before the
capture-time fix. Small-run timing variation is not a production performance claim.

`scripts/benchmark_simulation.py` uses perf_counter, one warm-up and seven timed
iterations per mode/size. Timing includes complete service orchestration,
baseline capture from supplied snapshots, immutable serialization/copying,
affected-risk/demand work, allocation, comparisons and response JSON encoding.
Fixture generation and request-model parsing occur outside timing; HTTP/network
latency is excluded. Weather/provider/database calls are zero.

Inputs use million-unit shelter requirements,250,000 stock per bucket and an
explicit one-blanket-per-person policy. The five-scenario request covers donation,
cold weather, occupancy, requirement and source-unavailability changes. The
largest case reaches the default25-shelter/25-centre limits with six resources.
Measurements are observed single-process values, not an SLA or concurrency/load
guarantee. Full JSON traces can produce multi-megabyte responses; this is disclosed
in measured responseBytes rather than hidden from timing.

For N scenarios, allocation is executed N+1 times, with N<=5. With S shelters,
C centres, R resources and K=O(S*C+C²) heap entries including refreshes/stale
entries, allocation time is O((N+1)*R*K*log(K+1)). Baseline risk/demand processes
all shelters; each scenario processes only affected ones. Grouping incoming is
bounded by10,000 records. Snapshot and response serialization add linear work
in their byte size. Weather I/O is captured once per request/location and
remains under existing provider concurrency/deadline limits.

## 10. Existing regression and new automated tests

| Final verification | Result |
|---|---|
| Full `pytest -v --tb=short` | **2,192 passed**, 63.03s |
| Preserved Phase 01–05 cases | **1,579 passed**; zero old test IDs missing |
| New mathematical/unit cases | **532 passed**, including 500 randomized cases |
| New API/service-integration cases | **81 passed** |
| Total new cases | **613 passed** |
| Targeted capture-timing/allocation API regression | **153 passed**, 11.14s |
| Full coverage test run | **2,192 passed**, 102.94s |
| Final failed / skipped / blocked automated tests | **0 / 0 / 0** |

New tests cover all types, mathematical examples, projection policies, temperature
buffers, fixed weather, affected-shelter reuse, isolation, immutable baselines,
current/projected distinction, combined conflicts, strict quantities, finite
temperature values, unknown IDs, organization scope, duplicate entities, missing
weather/buckets, historical snapshots, capture-time skew, delayed/terminal/untimed
shipments, safe aggregate overflow, objective ties, configured budgets and
unavailable lifecycle services. Warnings are errors under the unchanged pytest
configuration. No dependency was installed or upgraded.

## 11. Coverage, lint, typing and dependency checks

| Check | Final result |
|---|---|
| Combined statement/branch coverage | **98.50%**, configured threshold 90% |
| `python -m ruff check .` | **All checks passed** |
| `python -m mypy app` | **Success**, no issues in 62 source files, strict configuration |
| `python -m pip check` | **No broken requirements found** |
| Existing APIs | **1,579 regression cases preserved and passed** |
| Real localhost HTTP | **132 checks passed**, including 26 new simulation checks |
| Frontend fixture API verification | **7 complete JSON requests passed**; baseline schema also valid |

Exact logs are retained in `.tmp/phase06-pytest-v.txt`,
`.tmp/phase06-coverage.txt`, `.tmp/phase06-coverage.json`,
`.tmp/phase06-timing-regression.txt` and `.tmp/phase06-new-tests.txt`. Earlier
intermediate formatting/type findings were corrected. Final failed/skipped/
blocked statuses are recorded with the final results, not inferred from an
unfinished command. The existing virtual environment, pinned requirements and
lockfile were retained.

## 12. Actual HTTP verification

All requests used real temporary Uvicorn sockets on **127.0.0.1:8002**, with
sequential scripts and clean shutdown. An occupied port aborts without stopping
its owner. No real backend, provider or cloud calls were made.

| Mode | Passed real HTTP checks |
|---|---:|
| Existing smoke, weather disabled |43|
| Existing smoke, synthetic provider |43|
| Existing allocation smoke, trust disabled/enabled isolated test seam |20|
| Simulation, supplied synthetic snapshots |13|
| Simulation, FETCH_ONCE synthetic transport |13|
| Total |132|

The new smoke exercises all four routes, the exact donation example, five
independent scenarios, objective metadata, frozen source versions, unaffected
calculation reuse, no-fetch validation, invalid reductions/duplicate IDs/null
coordinates, malformed JSON and partial missing-weather data. The fetch mode
records exactly one synthetic provider-transport call shared across scenarios.
It is not live weather verification.

Generated frontend examples were also checked separately through the in-process
API: baseline schema valid, seven complete run/compare/validate JSON requests
returned200 with expected simulation labels/invalid-reduction result. These seven
checks are not counted as real-port HTTP checks. Evidence:
`.tmp/phase06-example-checks.json` and `.tmp/phase06-http-*.txt`.

## 13. Frontend demonstration fixtures and integration

Ready JSON files, all under `ai-engine/examples/simulation/`:

- `baseline.json` — embed as baseline; three shelters, two centres, two resources.
- `compare-five-scenarios.json` — complete comparison request.
- `run-additional-donation.json`.
- `run-cold-weather.json`.
- `run-occupancy-increase.json`.
- `run-delivery-delay.json`.
- `run-centre-unavailable.json`.
- `validate-invalid-reduction.json` — expected valid=false.

`examples/simulation/README.md` explains all files and the optional explicit
population policy. Inputs are clearly synthetic with isDemo=true entities and
SYNTHETIC_FIXTURE/isSynthetic weather. Capture timestamps remain visible and
support historical replay; files are not automatically redated. The maintained
generator can deliberately create a new synthetic capture.

The demonstration baseline has blanket requirements100/80/60, stock90/60 and
incoming20 due in12 hours, giving projected net demand220 versus stock150.
Jacket requirements40/30/20 versus stock30/15 remain independent. The mandatory
240-demand mathematical example intentionally uses no incoming shipment.

Frontend developers should consume success/message/data, render simulation and
planning labels, source/version/timestamp metadata, nullable quantities, manual
review, assumptions and per-scenario outcomes. Use comparison resourceMetrics,
shelterMetrics and allocationChanges; preserve percentage-point units. Never
post these results to real allocation proposal/approval APIs. Production browser
traffic must go through an authenticated Node adapter; none was implemented.
Swagger/local testing may use the complete JSON requests directly.

## 14. Exact local PowerShell commands

From `C:\Users\pkpar\WarmGrid_AI\ai-engine`:

```powershell
git branch --show-current
& .\.venv\Scripts\python.exe -m pytest -v --tb=short
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing --cov-report=json:.tmp/phase06-coverage.json
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
& .\.venv\Scripts\python.exe -m scripts.smoke_allocation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_simulation_http
& .\.venv\Scripts\python.exe -m scripts.benchmark_simulation
# Optional new explicitly synthetic capture:
& .\.venv\Scripts\python.exe -m scripts.simulation_fixture
```

Start the service and test a request:

```powershell
# Optional explicit population policy, before starting the server:
$env:DEMAND_CONFIG='{"policies":[{"resourceType":"BLANKET","perPerson":1.0}]}'
& .\.venv\Scripts\python.exe -m app
# Another terminal, same working directory:
$simulationBody = Get-Content -LiteralPath examples/simulation/compare-five-scenarios.json -Raw
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8002/api/v1/simulation/compare -ContentType application/json -Body $simulationBody
$simulationBody = Get-Content -LiteralPath examples/simulation/validate-invalid-reduction.json -Raw
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8002/api/v1/simulation/validate -ContentType application/json -Body $simulationBody
```

Do not run smoke scripts while another server owns8002. This session used the
existing venv through sandbox-approved Python execution; no environment recreation
or package installation was needed. Optional server policy is SIMULATION_CONFIG
JSON, for example `{"maxScenarios":5,"maxCollectionCentres":25,"maxModifications":20}`.
Policy belongs to the server, never caller request expressions.

## 15. Assumptions, limitations and blockers

This is deterministic hypothetical planning with prototype risk, demand and
allocation policies, not a validated humanitarian forecast or globally optimal
allocation solver. Equal air/apparent temperature shifts and proportional
vulnerability scaling are explicit assumptions. There is no inferred trend,
unconfigured resource-consumption policy, inferred future arrival or physical
shelter receipt from an allocation recommendation.

Supplied source data is an attestation, not an atomic database snapshot or
cryptographically verified input. Node owns authentication, authorization,
delivery/commitment integrity, fresh reads, approval and actual transactions.
Known inactive/frozen stock is ineligible, and uncertain weather/data stays
partial. Historical calculations remain historical. Forecasts beginning beyond
the accepted reference window or capture skew remain partial rather than being
silently aligned or fabricated.

The existing loopback/authentication boundary remains. CPU simulation and rich
JSON serialization run in-process; production concurrency, payload-size tuning,
worker isolation and load testing are not claimed. Response sizes are reported
in benchmarks. Objective preference is conditional, resource-specific and may
not improve the baseline; compare explicit deltas and trade-offs.

No implementation blockers remain. Final automated failures, skips and blocked
checks are all zero. Not performed:
new live-provider verification, backend tests/changes, actual proposals or stock
updates, dynamic delivery reassignment, Bedrock, frontend implementation,
production load testing or cloud deployment. These are outside AI Phase06.
Stop point: AI Engine Phase06 only.
