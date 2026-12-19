# AI Engine Phase 03 — Intelligent Winter Risk Scoring Engine

Completed and verified on 2026-12-18, Windows PowerShell, Python 3.13.14, using
the retained `ai-engine/.venv`. Branch remained `feature/ai-engine`.

## Scope and files

Implemented deterministic, explainable, rule-based winter risk recommendations.
All writes were confined to ai-engine/. Existing uncommitted Phase 02 work and
both previous reports were retained. No files were deleted/reset. Backend,
frontend, infrastructure, unrelated untracked files and folder permissions were
not modified. No branch switch, commit, push, merge, deployment, DynamoDB access
or AWS resource creation occurred. Dependencies and the existing lock are unchanged.

Created for Phase 03:

| File | Purpose |
| --- | --- |
| app/core/risk_config.py | Frozen validated server-owned weights, boundaries and thresholds |
| app/schemas/risk.py | Request wrappers reusing shared entities and scoped validation; outputs |
| app/algorithms/risk_scoring.py | Pure component calculations, assessment and ranking |
| app/utils/risk_explanations.py | Deterministic value-based explanations and actions |
| app/services/risk_service.py | Bounded batch orchestration using the existing weather service |
| app/api/routes/risk.py | Four advisory/config endpoints |
| scripts/risk_fixture.py | Explicit fictional aggregate shelter/weather fixtures |
| scripts/smoke_risk_live.py | Optional real-weather-backed check with fictional shelter counts |
| tests/test_risk_math.py | 87 mathematical/configuration/data-quality test cases |
| tests/test_risk_api.py | 47 API/service/weather-integration test cases |
| AI_PHASE03_REPORT.md | This report |

Updated for Phase 03: app/main.py, app/core/config.py, app/api/routes/health.py,
.env.example, tests/test_app.py, scripts/smoke_http.py and README.md. Existing
regression test cases remain; only readiness/OpenAPI expectations changed for the
new feature. The pre-existing uncommitted Phase 02 changes remain in the Git diff,
so the cumulative diff also contains Phase 02 files not changed by this phase.

The existing weather integration/cache, shared resource/entity models, dependency
files and Phase 01/02 reports were not rewritten. No new package was required.

## APIs and architecture

| Endpoint | Behavior |
| --- | --- |
| POST /api/v1/risk/assess | One scoped shelter snapshot, incoming provenance/summaries, 24/48h |
| POST /api/v1/risk/batch | Up to 25 unique shelters; ordered assessments and counts |
| POST /api/v1/risk/rank | Numerical priority list plus separate manual-review/exclusion lists |
| GET /api/v1/risk/config | Public immutable prototype parameters and version |

Requests and responses use camelCase and the existing standardized envelope.
Request examples and a labelled response excerpt are in [README.md](README.md).
The single wrapper uses shelter; batch/rank use shelters. All carry organizationId,
optional confirmedIncoming and hours (24 default, 48 supported). No caller-supplied
configuration or weather override is accepted. Invalid shapes/quantities/scope use
400/422 safe errors; expected missing/provider inputs yield a 200 incomplete
assessment with null final score and explicit review metadata.

Routes -> RiskService -> shared WeatherService/cache -> existing fixed Open-Meteo
adapter. The pure scoring layer has no I/O or persistence. One injected clock
supports deterministic tests and UTC calculation timestamps. Risk processing has
a shared bounded semaphore, default five, configurable 1..25. Existing weather
pooling, single-flight refreshes, retries, deadlines and concurrency bounds remain
in force. Matching locations/windows reuse weather data across weather/risk routes.

Health response JSON/application version 1.0.0 is preserved. Readiness now marks
risk configured/implemented; operational weather-backed scoring requires recent
valid real weather. Disabled weather still permits configuration, health, pure
math and explicit incomplete assessments without network/AWS credentials.

## Mathematics, classification and explanations

Default components/weights:

```text
temperatureScore = clamp(100 × (20 - forecastTemperature) / (20 - (-5)), 0, 100)
physicalShortage[r] = max(0, required[r] - available[r])
netUnmetDemand[r] = max(0, physicalShortage[r] - confirmedIncoming[r])
shortageRatio[r] = netUnmetDemand[r] / required[r], for positive requirements
shortageScore = 100 × normalized weighted mean of applicable shortage ratios
vulnerabilityScore = 100 × vulnerablePopulation / currentOccupancy
occupancyPercentage = 100 × currentOccupancy / maxCapacity
occupancyScore = clamp(occupancyPercentage, 0, 100)
RiskScore = clamp(0.35×temperatureScore + 0.35×shortageScore
                + 0.20×vulnerabilityScore + 0.10×occupancyScore, 0, 100)
```

Verified occupancy/vulnerable 0/0 returns zero vulnerability safely. Capacity must
be positive; overcrowding remains valid, with uncapped percentage and excess count.
Temperature uses complete minimum forecast apparent temperature, then complete
minimum air temperature with an explicit fallback reason. Legacy shelter temp/risk
and current weather are never substituted for forecast minima. Forecast duration,
coverage, source, units, UTC timestamps and freshness remain in the weather context.

Resource weights default to one each and normalize only over positive requirements
with positive configured weights. Per-resource ratios prevent surplus stock from
creating negative demand that cancels another resource's shortage. Zero requirements
do not dilute positive requirements. All six explicitly verified zeros yield zero
shortage; missing records do not. No applicable positive resource weight yields an
incomplete shortage component.

Decimal arithmetic retains precision until display; HALF_UP rounds scores and
contributions to two places. Classification uses the displayed score. Ranking uses
displayed final/shortage/vulnerability scores. Main weights are not silently
renormalized: they must be finite, non-negative and sum to one within 1e-9. The
final clamp handles numerical tolerance. Separately rounded contributions can
differ from the rounded total by a cent. Warm boundary must exceed cold boundary;
classification thresholds must strictly increase.

| Score interval | Classification / backend label | Recommended action |
| --- | --- | --- |
| [0, 30) | LOW / Low | Normal monitoring |
| [30, 60) | MODERATE / Moderate | Prepare resources |
| [60, 80) | HIGH / High | Prioritized NGO review |
| [80, 100] | CRITICAL / Critical | Immediate NGO review |

79.995 displays 80.00 and classifies CRITICAL. Algorithm version:
`winter-risk-v1.0.0`. Configurable defaults are prototype assumptions, **not validated
medical or humanitarian standards**. Only aggregate counts are used.

Responses include each component score, weight and contribution; per-resource
calculations; weather and data quality; recommended action; primary factors;
deterministic explanations; input version metadata; and calculation timestamp.
Positive factors sort by displayed contribution descending, with fixed component
order for ties. Explanations contain calculated values and do not invent causes.

## Data quality and ranking policies

- COMPLETE: all four required scoring components are available. Other forecast
  metric warnings remain visible; COMPLETE does not override weather coverage.
- PARTIAL: some required components are missing, or weather is explicitly synthetic.
- STALE: all components are available using eligible stale weather.
- INSUFFICIENT_DATA: no component can be computed.

Any missing required component suppresses the final score/classification/label,
even if its configured weight is zero. There is no reweighting of available
components and no missing-weather-to-LOW conversion. Stale weather preserves age,
isStale, source and fallbackReason; its score is provisional and requires review.
Synthetic weather can demonstrate a labelled provisional score, but never enters
operational rankings. Fallbacks/incomplete non-selected metrics require review too.
HIGH/CRITICAL actions require manual review even with complete fresh data. Empty
and inactive shelters also require review. Every result is advisoryOnly=true.

All six resource records must be explicit, including verified zeros. Legacy
needed/received only establish blanket quantities. An explicit empty incoming list
means a complete snapshot with no eligible commitments. Missing/null incoming stays
unknown unless an explicit backend confirmedIncomingQuantity summary is supplied.
When physical shortage is zero, net unmet demand is provably zero irrespective of
unknown incoming, without fabricating an incoming quantity. Supplied summaries
must agree with provenance/calculations. Inconsistent or unsafe totals suppress
the shortage component and report review issues.

Ranking order: score descending, shortage descending, vulnerability descending,
shelter ID ascending. Ranked entries include position and tie-break explanation.
Incomplete/synthetic results are returned separately in manualReview, sorted by ID.
Other inactive/empty results go to excluded with a reason. Review grouping takes
precedence for incomplete inactive/empty records, whose flags remain explicit.
Complete stale scores may enter the advisory ranking with provisional/manual-review
flags; they are never presented as fresh. No stock distribution is recommended for
empty shelters and no allocation is executed.

## Backend compatibility and boundaries

Read-only git show inspection used origin/feature/backend at
`71f3eb3fddc3e1029025e7c79f0ce449cfa7751a`, including models/entities.ts,
services/management-calculations.ts and integrations/frontend-dto.ts.

Reused Phase 01 Shelter, ResourceRequirement, ConfirmedIncomingResource, ResourceType,
RiskLevel and RiskAssessmentInput scoping validation. All six resource types,
JavaScript-safe integer quantities, people/currentOccupancy aliases, blanket
needed/received aliases, tenant references and active incoming states are retained.
Backend title-case risk labels are returned as riskLevel; uppercase classification
is the new algorithm code. Existing allocation priorityScore bounds remain intact;
no risk output mutates allocation state.

Physical/net shortages match the backend formulas. Node must apply its eligibility
filters before supplying allocations/summaries, including terminal or reassigned
linked delivery handling. Delivery rows are not additional incoming quantities.
When both a summary and provenance exist, matching quantities are used once.

The frontend projection only includes legacy display fields. Node must supply full
management data with explicit requirements/capacity/vulnerable counts. Unknown
legacy metadata remains unknown. Node owns authentication, authorization, tenant
isolation, database reads, persistence, allocation approval, inventory transactions
and audits. The Python service computes read-only advice and preserves snapshot
versions for later authoritative review. No Node tests were rerun in this AI-only
phase; Python regression/compatibility tests passed.

## Twelve mandatory mathematical scenarios

All twelve scenarios passed in the deterministic offline suite:

| # | Scenario | Observed result |
| --- | --- | --- |
| 1 | Components 90/80/75/90 | 31.50 + 28.00 + 15.00 + 9.00 = **83.50**, CRITICAL; NGO review required |
| 2 | All components zero | **0**, LOW |
| 3 | All components 100 | **100**, CRITICAL |
| 4 | Exact boundaries | 29.99 LOW; 30/59.99 MODERATE; 60/79.99 HIGH; 80/100 CRITICAL |
| 5 | Required 100, available 20, incoming 30 | Physical shortage **80**, net unmet **50**, shortage score **50** |
| 6 | Capacity 100, occupancy 120 | Percentage **120**, score **100**, excess **20** |
| 7 | Occupancy 0, vulnerable 0 | Vulnerability **0**, occupancy score **0**, no division error; empty excluded |
| 8 | Missing weather | Null final score/classification; manual review; no numerical rank |
| 9 | Decreasing temperature | Severity never decreases across tested integer temperatures 40 through -40 |
| 10 | Increasing available inventory | Shortage never increases across tested available quantities 0 through 150 |
| 11 | Increasing vulnerable population | Score never decreases across tested vulnerable counts 0 through 100 at occupancy 100 |
| 12 | Identical scoring inputs | Equal scores/explanations and deterministic ranking; only calculation timestamp differs |

Additional checks cover negative temperatures, HALF_UP transitions, missing
requirements/incoming/capacity/vulnerability, overflow, normalized custom weights,
inactive/empty shelters, ties, stale/synthetic weather, safe failures, immutable
configuration, batching/concurrency and backend JSON compatibility.

## Final automated and HTTP verification

All required commands ran in the retained virtual environment:

| Check | Observed final result |
| --- | --- |
| Existing regression cases | **218 passed**, none removed |
| New mathematical/configuration cases | **87 passed** |
| New API/service/integration cases | **47 passed** |
| python -m pytest -v | **352 passed**, 0 failed, 0 skipped |
| python -m pytest --cov=app --cov-report=term-missing | **352 passed**, **98.25%** combined statement/branch coverage |
| python -m ruff check . | **Passed**, all checks passed |
| python -m mypy app | **Passed**, no issues in 35 source files |
| python -m pip check | **Passed**, no broken requirements |
| Local HTTP smoke, weather disabled | **34 passed**, actual 127.0.0.1:8002, zero external calls |
| Local HTTP smoke, explicitly synthetic weather | **34 passed**, actual 127.0.0.1:8002, zero external calls |

Coverage includes 1475 statements and 296 branches, with 18 uncovered statements.
Risk mathematics has 99% combined coverage; risk routes/configuration/schemas have
100%. The standalone launcher and limited defensive branches remain uncovered by
pytest. Existing 90% coverage threshold and warnings-as-errors remain enabled.

Standard tests use deterministic clocks and mocked HTTP, with no live dependency.
Integration checks proved one shared upstream fetch served a weather request and
25 same-coordinate risk assessments. Partial provider failures preserved other
results/order. Local smoke exercises all new endpoints, the 83.50 synthetic
scenario, incomplete disabled responses, safe validation, config immutability,
batch/rank grouping and existing weather/health/error behavior. Temporary Uvicorn
listeners were closed sequentially; no existing listener was stopped or port 8001 used.

Intermediate checks found a constant typing issue and long explanation strings;
both were fixed. Final review aligned HIGH/CRITICAL manual-review flags with the
NGO action, followed by a complete passing recheck. No final tests/checks failed,
were skipped or remained blocked.

## Optional live weather-backed verification

Two final optional invocations passed against the existing real Open-Meteo adapter.
**Shelter population/resource inputs were fictional aggregate fixtures**, labelled
`shelterDataSource=SYNTHETIC_AGGREGATE_FIXTURE` and `operationalAssessment=false`.
Only weather was real. These are integration checks, not assessments of actual
shelter populations or operational priority recommendations.

| Observed field | Delhi | Jaipur |
| --- | --- | --- |
| Requested coordinates | 28.6139, 77.2090 | 26.9124, 75.7873 |
| Forecast duration | 24h | 48h |
| Fetched at UTC | 2026-12-18 05:10:41.148464 | 2026-12-18 05:10:45.872813 |
| Current observation UTC | 2026-12-18 05:00:00 | 2026-12-18 05:00:00 |
| Selected minimum apparent temperature | 7.4 Celsius | 10.7 Celsius |
| Forecast coverage | Complete | Complete |
| Prototype score with fictional shelter counts | **69.64 / HIGH** | **65.02 / HIGH** |
| Weather source / synthetic flag | OPEN_METEO / false | OPEN_METEO / false |
| Quality / stale / provisional | STALE / true / true | STALE / true / true |
| Manual review | Required | Required |

The approximately eleven-minute-old observations correctly triggered the existing
ten-minute freshness policy. No cached fallback or synthetic weather was substituted.
Raw evidence is retained locally in ignored `.tmp/live-risk-delhi-24.json` and
`.tmp/live-risk-jaipur-48.json`. Values are request-time observations, not current
weather guarantees. Live tests remain separate from pytest; none were blocked.

## Exact local PowerShell commands

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
$env:WEATHER_ENABLED = 'true'
& .\.venv\Scripts\python.exe -m app
```

Default binding is 127.0.0.1:8002. Omit the weather override for disabled-provider
operation with structured incomplete risk assessments. Optional activation is
`.\.venv\Scripts\Activate.ps1`; no environment recreation/policy change is needed.
RISK_CONFIG JSON changes only server-owned prototype parameters at startup;
RISK_BATCH_CONCURRENCY defaults to 5 and accepts 1..25. README gives the full JSON
configuration and request/response examples.

Run from ai-engine with port 8002 free for smoke:

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
# Optional real weather with labelled fictional aggregate shelter inputs
& .\.venv\Scripts\python.exe scripts/smoke_risk_live.py --hours 24 --output .tmp/live-risk-delhi-24.json
& .\.venv\Scripts\python.exe scripts/smoke_risk_live.py `
  --latitude 26.9124 --longitude 75.7873 --hours 48 --output .tmp/live-risk-jaipur-48.json
```

Smoke leaves an occupied listener untouched; --port 0 is an explicit alternative.
Live exit codes distinguish passed (0), insufficient/invalid data (1) and provider
connectivity/rate-limit/timeout blockage (2). The existing Phase 02 optional live
weather script remains available too.

## Complexity, limitations and blockers

Pure scoring is O(R) time/space per shelter, R=6. Batch incoming aggregation and
scoring take O(M + N×R) time and O(N×R) auxiliary space beyond the validated input.
Ranking adds O(N log N) time/O(N) space. Existing weather analysis adds O(N×H)
bounded-hour work; provider I/O and cache behavior are separate. N≤25, M≤10,000.

No functional Phase 03 blockers remain. The rules are unvalidated prototype
assumptions; stale/fallback inputs need review and complete management data must
come from Node. Service authentication, production load testing and end-to-end
Node persistence were not implemented/tested. Weather caches/concurrency quotas
remain per process. Keep unauthenticated routes on loopback or behind an
independently secured internal boundary. Provider/model resolution and availability
can change; the observed live scores used fictional shelter counts.

No demand forecasting, intelligent resource allocation, What-If simulation,
dynamic reassignment or Bedrock inference was implemented. No stock, delivery,
allocation or shelter state is mutated. Work stops after AI Phase 03.
