# AI Engine Phase 04 — Intelligent Resource Demand Estimation

Completed and verified on 2026-12-18, Windows PowerShell, Python 3.13.14, using
the existing ai-engine/.venv. Branch remained feature/ai-engine throughout.

## Scope and file preservation

All writes were confined to ai-engine/. No branch switch, commit, push, merge,
deployment, AWS resource creation or DynamoDB access occurred. Backend, frontend,
infrastructure, root ignore rules and unrelated untracked files were not modified.
No existing file was deleted/reset and the virtual environment was retained.
Dependencies and the existing 44-package lock remain unchanged.

A SHA-256 baseline was recorded for 58 existing public source/test/script/config/
documentation files at the start of this phase. Final comparison found **8 intended
updates, 50 byte-identical files and no missing files**. All prior phase reports,
weather/risk implementations, shared resource contracts and dependency files are
among the unchanged files. The local manifest is .tmp/phase04-baseline.json.
Existing uncommitted Phase 02/03 work remains in the cumulative Git status.

Created:

| File | Purpose |
| --- | --- |
| app/core/demand_config.py | Frozen explicit resource policies, buffers and severity thresholds |
| app/core/demand_errors.py | Safe clock-dependent planning validation error |
| app/schemas/demand.py | Shared-contract wrappers, timing/plans and demand/summary outputs |
| app/algorithms/demand_estimation.py | Pure projections, timing, buffers, classifications and totals |
| app/utils/demand_explanations.py | Deterministic explanations using calculated values |
| app/services/demand_service.py | Downstream orchestration reusing risk/weather services |
| app/api/routes/demand.py | Five read-only/advisory endpoints |
| scripts/demand_fixture.py | Explicit fictional aggregate planning inputs |
| scripts/smoke_demand_live.py | Separate real-weather demonstration with synthetic shelter plans |
| tests/test_demand_math.py | 73 mathematical/configuration/edge-case tests |
| tests/test_demand_api.py | 46 API/service/integration tests |
| AI_PHASE04_REPORT.md | This report |

Updated: app/main.py, app/core/config.py, app/core/exceptions.py,
app/api/routes/health.py, tests/test_app.py, scripts/smoke_http.py, .env.example and
README.md. Regression expectations only changed for readiness/OpenAPI additions;
all previous test cases remain. No package installation or upgrade was necessary.

## Endpoints and architecture

| Endpoint | Behavior |
| --- | --- |
| POST /api/v1/demand/estimate | Single current/24/48-hour estimate; current by default |
| POST /api/v1/demand/forecast | Single 24/48-hour projection; 24 by default |
| POST /api/v1/demand/batch | At most 25 ordered scoped shelter estimates |
| POST /api/v1/demand/summary | Resource-wise totals with missing-data coverage |
| GET /api/v1/demand/config | Public server-owned planning policies and version |

The standardized envelope, camelCase JSON, safe validation/errors and CORS remain
in use. Health JSON/application version 1.0.0 is preserved. Readiness marks demand
implemented/configured/operational for current demand without requiring weather.
Weather-buffer availability is assessed separately per projection.

DemandService calls the existing RiskService once per batch. Risk provides the
existing current shortage breakdown and contextual assessment, fetching weather
through the same managed client/cache. Demand planning then runs downstream of
risk and never feeds projected quantities back into scoring. There is no new
provider client, persistence path or circular risk/demand dependency. Risk is
context only and never multiplies requirements.

## Formulas and planning rules

Each resource is calculated independently:

```text
physicalShortage = max(0, currentRequired - availableQuantity)
currentNetDemand = max(0, physicalShortage - confirmedIncoming)
surplusQuantity = max(0, availableQuantity - currentRequired)
projectedOccupancy = currentOccupancy + expectedArrivals - expectedDepartures
policySuggestedRequired = ceil(projectedOccupancy × configuredPerPerson)
projectedRequired = max(currentRequired, policySuggestedRequired)
projectedAvailable = availableQuantity
projectedPhysicalShortage = max(0, projectedRequired - projectedAvailable)
projectedNetDemand = max(0, projectedPhysicalShortage - eligibleIncomingQuantity)
additionalProjectedDemand = max(0, projectedNetDemand - currentNetDemand)
```

No per-person policy is configured by default. Unconfigured resources retain their
verified requirements; occupancy changes without an applicable resource policy
produce a visible planning limitation. Policies never reduce verified requirements.
An explicit future requirement may replace them only with an authorizationReference,
source and in-horizon effectiveAt. Those metadata are returned. Node must actually
authorize the reference; Python validates input shape/timing and never changes the
current requirement or any database record.

Indivisible resources use decimal ceiling rounding. Occupancy above capacity is
retained, and zero occupancy does not erase explicit requirements. Available stock
is held constant: no consumption trend is invented and incoming is never added
to stock as well as credited against demand. Missing information is not zero.

forecastHours accepts 0/24/48. One aware asOf timestamp anchors incoming eligibility
for a batch; horizonEnd is asOf plus the selected duration. Explicit occupancy and
flow inputs must agree, remain safe non-negative integers and match the snapshot/
requested horizon. generatedAt cannot exceed asOf. Missing future evidence produces
a labelled current-occupancy BASELINE_SCENARIO, not fabricated arrivals or trends.

Current net demand follows Node's commitment-based rules, including eligible active
incoming regardless of ETA; physical shortage stays separate. Future coverage only
credits arrivals within [asOf, horizonEnd], inclusive. Late, overdue and unknown
arrivals are separately reported and excluded from the conservative future scenario.
Thus projected net demand may increase even with unchanged occupancy. Current
horizon 0 mirrors current values in the projected fields.

Incoming extends the existing active allocation contract with optional aware ETA,
alreadyIncludedInAvailable and linked deliveryStatus. Delivered/cancelled/returned
or already-credited records are excluded. Allocation IDs are unique. A complete
explicit list, including [], establishes current commitments; omitted incoming
can use an explicit backend summary for current calculations, but timing remains
unknown. Matching summary/provenance values are used once, never added together.
Unquantified missing incoming stays unknown; future zero-credit values are clearly
conservative. Node must still apply full destination/linked-delivery eligibility.

## Weather buffers, quality, classification and summaries

Default weather buffer is zero. An explicitly enabled nonzero policy may add
ceil(projectedRequired × ratio) once if any configured cold, wind or temperature-
drop threshold is met. Cold uses the risk engine's complete minimum apparent/air
forecast choice. Unknown inputs yield unavailable adjustment unless another known
trigger proves the condition. Reference time tolerance defaults to 3600 seconds;
no historical or future weather is fabricated for a mismatching snapshot.

weatherBufferQuantity, weatherAdjustedRequired and weatherAdjustedNetDemand stay
separate from verified/current and base projected quantities. Stale/synthetic
buffer outputs are provisional. Missing weather/configured inputs produce null
adjusted values with an issue while valid current/base math survives. Weather
multipliers and severity thresholds are **unvalidated prototype planning assumptions,
not scientifically validated shelter requirements**. No statistical confidence
percentages are generated.

Demand classifications: NO_SHORTAGE, CURRENT_SHORTAGE, PROJECTED_SHORTAGE,
CURRENT_AND_PROJECTED_SHORTAGE and INSUFFICIENT_DATA. Missing required quantities
never become NO_SHORTAGE. Net/required severity defaults to NONE at zero, LOW
below 0.25, MODERATE from 0.25, HIGH from 0.50, CRITICAL from 0.80, UNKNOWN when
inputs are missing. Thresholds are finite, increasing and configurable.

Quality states are VERIFIED for valid current calculations, BASELINE_SCENARIO
for unchanged future-occupancy baseline, PROJECTED for explicit plans, PARTIAL
for missing/uncertain quantities/timing/adjustments, and INSUFFICIENT_DATA when no
current/projected net value is available. Risk/weather limitations remain visible
in riskContext even when current demand is VERIFIED. Metadata includes source,
asOf/horizon/calculation time, projection provenance, incoming timing, planning
assumptions, missing-input issues and manual-review flags. Explanations use actual
inputs and calculated results. Every estimate is advisoryOnly=true.

Batch preserves input order and reports complete/incomplete base-estimate counts;
partial denotes a mixture of those outcomes. Optional planning limitations remain
visible in each estimate independently of that count. Summary returns six separate
resource totals. A missing contributor makes that total null, with known subtotals
and missing shelter IDs shown separately. Unsafe aggregate integers are flagged.
No surplus or shortage is netted across unrelated resources or automatically moved
between shelters. Summary includes all submitted shelters; selection belongs to Node.

## Backend compatibility findings

Read-only git show inspection used origin/feature/backend at
71f3eb3fddc3e1029025e7c79f0ce449cfa7751a: models/entities.ts,
services/management-calculations.ts and integrations/frontend-dto.ts.

Reused the existing Shelter, ResourceRequirement, ConfirmedIncomingResource,
ResourceType and scoped RiskAssessmentInput validation. All six resource names,
safe integer quantities, population/blanket aliases and active incoming states are
preserved. Current physical/net calculations come from the same risk utility that
matches Node's formulas. Full management projections are needed; frontend legacy
display projections omit requirements/profile metadata. Node must supply verified
zeros rather than treating missing resource records as zero.

Backend incoming eligibility includes terminal/reassigned delivery checks; Node
must apply those authoritative rules before sending snapshots. AI additionally
excludes explicitly terminal/already-credited records. Delivery quantities are
not another source of incoming stock. Node retains authentication, authorization,
tenant isolation, reads, persistence, inventory transactions, approval and audit.
No actual Node-to-AI persistence integration or backend test run was performed.

## All fifteen mandatory mathematical scenarios

Each scenario passed in the deterministic offline suite:

| # | Scenario | Observed result |
| --- | --- | --- |
| 1 | Required 100, available 40, incoming 20 | Physical **60**, net **40** |
| 2 | Required 100, available 150, incoming 0 | Net **0**, surplus **50** |
| 3 | Required 100, available 50, incoming 50 | Net **0** |
| 4 | Required 100, available 40, incoming 100 | Net **0**, no invented surplus/inventory |
| 5 | Occupancy 100→120, blanket/person 1, available 40, eligible incoming 20 | Current **40**, projected **60**, additional **20** |
| 6 | Zero occupancy with explicit requirement 20, available 5 | Requirement retained; net **15**; no division error |
| 7 | Independent blankets/jackets/sweaters | Net **0/30/15**; blanket surplus **50** does not cancel others |
| 8 | Capacity 100, occupancy 130 | Occupancy **130** retained; overcapacity true |
| 9 | ETA after 36h, horizon 24h | Eligible incoming **0**; late quantity reported |
| 10 | Unknown ETA | Unknown quantity **20**, conservative eligible **0**, partial/review metadata |
| 11 | Missing weather with enabled optional buffer | Current **40** and base projected **60** retained; adjusted demand null/unavailable |
| 12 | No occupancy projection | Current occupancy **100** retained as BASELINE_SCENARIO |
| 13 | Three people × 0.5 policy | Ceiling gives **2** indivisible units |
| 14 | Increasing available stock 0..150 | Current and projected demand never increase |
| 15 | Resource-wise summary across two shelters | Blanket net **60**, jacket net **10**, sweater net **0**, no mixed-unit total |

Additional tests cover exact arrival boundaries, overdue/terminal/credited records,
summary/provenance handling, authorized reductions, immutable configuration, missing
data, safe overflow, weather triggers, deterministic explanations and risk isolation.

## Final verification results

All commands used the retained virtual environment:

| Check | Observed result |
| --- | --- |
| Existing regressions | **352 passed**, none removed |
| New demand mathematics/configuration tests | **73 passed** |
| New demand API/service/integration tests | **46 passed** |
| python -m pytest -v | **471 passed**, 0 failed, 0 skipped |
| python -m pytest --cov=app --cov-report=term-missing | **471 passed**, **98.45%** combined statement/branch coverage |
| python -m ruff check . | **Passed**, all checks passed |
| python -m mypy app | **Passed**, no issues in 42 source files |
| python -m pip check | **Passed**, no broken requirements |
| Actual HTTP smoke, weather disabled | **43 passed** on 127.0.0.1:8002, zero external calls |
| Actual HTTP smoke, synthetic weather | **43 passed** on 127.0.0.1:8002, zero external calls |
| Optional real weather-backed demand demo | **Passed**, Delhi 24h and Jaipur 48h |

Coverage includes 2011 statements, 444 branches and 20 uncovered statements. Demand
math has 99% combined coverage; demand routes/configuration/explanations have 100%.
The existing 90% threshold and warnings-as-errors remain. The standalone launcher
and limited defensive branches remain outside pytest coverage. Verbose test output
is retained locally in .tmp/phase04-pytest-v.log.

Integration checks proved weather/risk/demand share one upstream response across
25 same-coordinate demand estimates. Current/base demand survived simulated
timeout, unavailable, malformed and rate-limit failures. Valid batch entries and
per-resource summary coverage survived missing records in another shelter. Both
HTTP modes started and closed temporary Uvicorn listeners sequentially; no existing
listener was stopped and port 8001 was unused. Initial lint style findings were
fixed before the final passing checks. No final check failed, was skipped or blocked.

## Actual optional live demonstration

Only weather was real. All shelter counts, arrivals, commitments and planning
policies were explicitly synthetic demonstration inputs. Outputs label
shelterDataSource=SYNTHETIC_AGGREGATE_FIXTURE,
occupancyPlanSource=SYNTHETIC_APPROVED_PLAN and operationalEstimate=false.
The demo explicitly enabled blanket/person=1 and a prototype 10% buffer below
20 Celsius; these are not default or validated operational requirements.

| Observed field | Delhi | Jaipur |
| --- | --- | --- |
| Coordinates / horizon | 28.6139, 77.2090 / 24h | 26.9124, 75.7873 / 48h |
| Fetch time UTC | 2026-12-18 05:34:39.995466 | 2026-12-18 05:34:41.929690 |
| Observation UTC | 2026-12-18 05:30:00 | 2026-12-18 05:30:00 |
| Provider / synthetic weather flag | OPEN_METEO / false | OPEN_METEO / false |
| Coverage / stale | Complete / false | Complete / false |
| Fictional occupancy | 100→120 | 100→120 |
| Current/base projected/additional demand | **40 / 60 / 20** | **40 / 60 / 20** |
| Separate weather buffer / adjusted demand | **12 / 72**, APPLIED | **12 / 72**, APPLIED |
| Demand quality | PROJECTED | PROJECTED |
| Contextual prototype risk score | 56.64 | 52.02 |

No synthetic weather fallback was used. These values are request-time integration
observations, not operational estimates of actual shelter populations. Raw local
evidence is in ignored .tmp/live-demand-delhi-24.json and
.tmp/live-demand-jaipur-48.json. Live tests are separate from the normal offline suite.

## Exact PowerShell verification and startup

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Optional explicit planning policy; otherwise no per-person policies are assumed:
$env:DEMAND_CONFIG = '{"policies":[{"resourceType":"BLANKET","perPerson":1}]}'
$env:WEATHER_ENABLED = 'true'
& .\.venv\Scripts\python.exe -m app
```

Default host/port remain 127.0.0.1:8002. Omit the weather flag for offline current
demand; valid current quantities still work. Activation is optional; using the
interpreter path avoids execution-policy changes or environment recreation.

From ai-engine, with port 8002 free for local smoke:

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
# Optional live weather, with explicitly fictional planning inputs:
& .\.venv\Scripts\python.exe scripts/smoke_demand_live.py --hours 24 --output .tmp/live-demand-delhi-24.json
& .\.venv\Scripts\python.exe scripts/smoke_demand_live.py `
  --latitude 26.9124 --longitude 75.7873 --hours 48 --output .tmp/live-demand-jaipur-48.json
```

Occupied listeners are left untouched; --port 0 is an explicit alternative. Live
exit codes distinguish passed (0), invalid/insufficient weather (1) and provider
connectivity/rate-limit/timeout blockage (2). README contains request/response
examples, policy fields, assumptions and backend mapping instructions.

## Complexity, limitations and blockers

With N≤25 shelters, R=6 resources and M≤10,000 incoming records, indexing/current
risk processing takes O(M+N×R). Planning and resource summaries use bounded linear
policy/update/resource lookups, O(M+N×R²) time and O(M+N×R) auxiliary space. Shared
weather analysis adds bounded O(N×H) work plus provider I/O/cache behavior.

No functional Phase 04 blockers remain. Policies are unvalidated deterministic
assumptions; no historical trend, statistical confidence or consumption forecast
is invented. Future stock is held constant and uncertain incoming is conservative.
Actual authorization, snapshot quality and persistence belong to Node. Authentication,
production load testing and end-to-end Node persistence remain outside this phase;
keep unauthenticated routes on loopback or an independently secured internal boundary.
Weather caches/quotas remain process-local, and provider availability can change.

No stock allocation, What-If simulation, dynamic rerouting, Bedrock inference or
cloud deployment was implemented. Work stops after AI Phase 04.
