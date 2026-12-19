# WarmGrid AI Engine â€” AI Phase 08

Phase 11.5A fixes weather cache freshness without changing API shapes. See
[AI_PHASE11_5A_REPORT.md](../docs/reports/ai-engine/AI_PHASE11_5A_REPORT.md) for diagnosis, verification,
required backend risk fields and restart instructions.

Stateless FastAPI service with Open-Meteo weather intelligence, health/readiness,
validated configuration, safe logging/errors and reusable backend-compatible
contracts. Current weather, 24/48-hour forecasts and deterministic explainable winter
risk scoring, resource demand estimation and deterministic advisory resource
allocation, immutable What-If scenario comparison and whole-bundle delivery
reallocation recommendations are implemented. Delivery changes require backend
NGO_ADMIN approval. Grounded English, Hindi and Hinglish explanations, an NGO
assistant and a lazy Amazon Bedrock Converse adapter are implemented. Bedrock
is disabled by default; all Bedrock verification used mocks, with no live inference.

The service binds to **127.0.0.1:8002** by default. Backend Express remains on
5000 and DynamoDB Local on 8001; this service does not connect to either at startup.

## Architecture and boundaries

```text
Browser -> Node backend: authentication, authorization and trusted tenant context
                         |
                         +-> AI request using a validated read-only snapshot
                         |        |
                         |        +-> stateless advisory result
                         |
                         +-> authoritative validation, approval and transactions
```

Node owns database persistence, inventory conservation/reservations, allocation
approval, delivery/custody management and business audit logging. The AI engine
has no DynamoDB writer, repository or backend client. Its managed HTTPX
client accesses only the fixed Open-Meteo forecast endpoint when weather is enabled.
boto3 is used only by the explicitly enabled, lazy Bedrock adapter; startup and
default fallback need no AWS client or credentials. NumPy remains reserved.
Weather and advisory risk routes are available on loopback. Exposure beyond local
development requires an agreed backend-to-backend authentication boundary.
CORS is a browser policy, not authentication.

## Installation and existing virtual environment

Tested with **Python 3.13.14 on Windows**, using the pre-existing `.venv`.
Do not recreate it or install packages globally. From the repository root:

```powershell
Set-Location ai-engine
& .\.venv\Scripts\Activate.ps1
python --version
python -m pip install -r requirements.lock
```

If PowerShell policy prevents activation, use the existing interpreter directly;
changing execution policy is unnecessary:

```powershell
& .\.venv\Scripts\python.exe -m pip install -r requirements.lock
& .\.venv\Scripts\python.exe -m app
```

requirements.txt pins the seven direct runtime dependencies. requirements-dev.txt
includes those and the development tools. requirements.lock pins the complete
tested environment, including transitive/development packages, for reproducibility.
Use the lock for the exact tested Windows/Python 3.13 environment.
scripts/record_dependencies.py records versions from this `.venv` and refuses
to record a global interpreter; it does not install or upgrade anything.

Current Starlette's test client prefers HTTPX2, so httpx2 is an additional
development dependency. The requested HTTPX runtime package remains installed.
See [Starlette TestClient](https://starlette.dev/testclient/) and the
[HTTPX2 package](https://pypi.org/project/httpx2/) for that compatibility boundary.
Dependency versions remain unchanged from [AI_PHASE01_REPORT.md](../docs/reports/ai-engine/AI_PHASE01_REPORT.md).
Historical weather results are in [AI_PHASE02_REPORT.md](../docs/reports/ai-engine/AI_PHASE02_REPORT.md).
Historical risk results are in [AI_PHASE03_REPORT.md](../docs/reports/ai-engine/AI_PHASE03_REPORT.md).
Latest results are in [AI_PHASE08_REPORT.md](../docs/reports/ai-engine/AI_PHASE08_REPORT.md).

## Configuration and development

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
& .\.venv\Scripts\python.exe -m app
```

The launcher respects validated HOST/PORT settings and disables Uvicorn access
logs, which otherwise include URLs. Optional development reload command:

```powershell
& .\.venv\Scripts\python.exe -m uvicorn app.main:app `
  --host 127.0.0.1 --port 8002 --reload --no-access-log
```

Uvicorn CLI host/port flags override the launcher's binding behavior. Use only
loopback in this foundation. Application factory: `app.main.create_app(settings)`;
ASGI application: `app.main:app`. Lifespan marks foundation readiness during startup
and clears it at shutdown. Startup requires no credentials, SDK initialization,
internet, database, weather access or running backend. Configuration validation
does not perform URL reachability checks.

| Setting | Default | Validation/meaning |
| --- | --- | --- |
| APP_NAME | WarmGrid AI Engine | Nonempty, at most 100 characters |
| APP_ENV | development | development, test, production |
| APP_VERSION | 1.0.0 | Semantic-version-shaped string |
| HOST | 127.0.0.1 | Loopback IP or localhost |
| PORT | 8002 | Integer 1..65535 |
| LOG_LEVEL | INFO | DEBUG, INFO, WARNING, ERROR, CRITICAL; case normalized |
| BACKEND_URL | http://127.0.0.1:5000 | HTTP(S), no credentials, query or fragment; not contacted |
| AWS_REGION | ap-south-1 | Region-shaped string; no AWS client created |
| BEDROCK_ENABLED | false | Configuration intent only; inference remains unimplemented |
| WEATHER_ENABLED | false | Opt in to Open-Meteo requests; startup still requires no network |
| CORS_ORIGINS | [] | Up to 20 exact origins; JSON array or comma-separated values |

The project-local .env is loaded independently of the caller's working directory;
environment variables take precedence. Unrelated .env keys are ignored rather
than printed. Invalid startup configuration reports field names without values.
No credentials are required or checked into examples. Keep private .env files local.

Backend-to-backend calls normally omit Origin and need no CORS configuration.
If explicitly needed locally, set CORS_ORIGINS to `["http://localhost:5173"]`.
Wildcards, credential-bearing origins, paths, queries and fragments are rejected.
Requests from disallowed origins return a safe 403 envelope. Allowed preflight is
GET/POST only; invalid method/header preflight returns a 400 envelope. Credentials are
disabled. Request IDs are exposed to permitted browser origins.

## Implemented APIs

| Method/path | Behavior |
| --- | --- |
| GET / | Health alias |
| GET /api/v1/health | Process liveness; no downstream calls |
| GET /api/v1/ready | Foundation readiness and honest capability state |
| GET /api/v1/weather/current | Current weather for latitude/longitude |
| GET /api/v1/weather/forecast | 24/48-hour weather intelligence |
| POST /api/v1/weather/batch | Up to 25 shelter locations with per-location results |
| POST /api/v1/risk/assess | Explainable assessment of one shelter snapshot |
| POST /api/v1/risk/batch | Up to 25 ordered shelter assessments |
| POST /api/v1/risk/rank | Advisory priority order with separate review/exclusion lists |
| GET /api/v1/risk/config | Public server-owned prototype scoring parameters |
| POST /api/v1/demand/estimate | Current or projected resource-specific demand |
| POST /api/v1/demand/forecast | 24/48-hour planning estimate |
| POST /api/v1/demand/batch | Up to 25 ordered shelter estimates |
| POST /api/v1/demand/summary | Per-resource totals with explicit missing-data coverage |
| GET /api/v1/demand/config | Public read-only planning policies |
| GET /docs | Swagger UI in development/test only |
| GET /redoc | ReDoc in development/test only |
| GET /openapi.json | OpenAPI in development/test only |

```json
{"success":true,"message":"WarmGrid AI Engine is running","data":{"service":"warmgrid-ai-engine","status":"healthy","version":"1.0.0"}}
```

Readiness uses scope=foundation and dependenciesChecked=false. HTTP foundation
and shared contracts are operational. Weather reports implemented=true and its
configured flag. weatherProviderStatus is disabled, unchecked, available,
unavailable or synthetic. Weather becomes operational only after a recent valid
real provider response; neither startup nor synthetic fixtures claim live provider
availability. Risk is implemented and configured; its operational capability also
requires recent valid real weather. Risk routes still return structured incomplete
assessments when weather is unavailable. Demand is implemented and its current
calculation capability works without weather; inspect each projection's quality
and optional weather-buffer status. Allocation is implemented as a read-only CPU
capability; its operational flag does not attest to input eligibility, provider
availability or approval readiness. Simulation is implemented as a planning-only
CPU capability; inspect each result's source quality and manual-review indicators.
Bedrock inference is implemented but disabled by default. Its operational flag
remains false because live AWS inference has not been verified. See
`/api/v1/ai/capabilities` for provider configuration and fallback availability.
If lifespan has not started/is stopped, readiness returns 503 NOT_READY.
Production disables documentation and OpenAPI routes. Browser Swagger/ReDoc
assets use FastAPI's default CDN; the server and raw OpenAPI require no external I/O.

Errors use the backend envelope:

```json
{"success":false,"message":"Endpoint not found","error":{"code":"NOT_FOUND","requestId":"generated-or-validated-id"}}
```

400 INVALID_REQUEST/INVALID_JSON/INVALID_PREFLIGHT, 403 CORS_ORIGIN_DENIED,
404 NOT_FOUND, 405 METHOD_NOT_ALLOWED, 422 VALIDATION_ERROR and
500 INTERNAL_SERVER_ERROR have safe messages. 405 preserves Allow. Validation
inputs, exception details, stack traces, headers and configuration values are
never serialized into errors. Every response, including CORS/errors, has
X-Request-ID, no-store and nosniff. IDs accept 1..128 ASCII letters/digits/dot/
underscore/hyphen, starting with a letter/digit; invalid/duplicate IDs become UUIDs.
JSON logs contain event/time/level/service and allowlisted request ID/method/
status/duration metadata. Do not put secrets into correlation IDs.

## Shared backend contracts

`app.schemas.resources` contains Shelter, ResourceRequirement, ResourceInventory,
CollectionCentre, ConfirmedIncomingResource and WeatherObservation.
`app.schemas.recommendations` contains RiskAssessmentInput,
AllocationRecommendationInput, SimulationInput and its hypothetical scenario.
These are validation/serialization contracts, not implemented algorithm endpoints.
All use camelCase JSON and reject unknown fields; Python field names are snake_case.

- Resources: BLANKET, JACKET, SWEATER, GLOVES, SOCKS, OTHER. Risk label casing
  remains Critical, High, Moderate, Low; it is accepted metadata, not a new score.
- Quantities are strict integers in 0..9,007,199,254,740,991, with positive values
  where required. Booleans and numeric strings cannot masquerade as quantities.
- Latitude/longitude and weather/scenario numbers must be finite and bounded.
- Preserve people/currentOccupancy and BLANKET needed/received aliases. Vulnerable
  count cannot exceed occupancy; emergency occupancy above capacity remains valid.
  Unknown legacy capacity/profile metadata remains null rather than guessed.
- Inventory identity remains centre_resource. receivedQuantity must equal
  available + reserved + inTransit + distributed; totalReceivedQuantity is an alias,
  not additional stock. Frozen status is preserved for the backend to interpret.
- Snapshots reject duplicate shelter/centre/inventory IDs, duplicate resources,
  foreign organizations, invalid references and duplicate incoming allocation IDs.
  Incoming accepts APPROVED, legacy RESERVED and IN_TRANSIT only. Delivery rows
  must never be added again as another incoming quantity.
- When supplied, backend incoming summaries must agree with allocation provenance.
  No shortage, score, allocation or simulation is calculated by these models.
- Bounds: 1,000 shelters, 1,000 centres, 6,000 inventory rows, 10,000 incoming
  commitments, 1,000 weather observations and six resource types per request.

Read-only inspection used git ls-tree/git show on local origin/feature/backend
`71f3eb3fddc3e1029025e7c79f0ce449cfa7751a` (README, Phase 06/07 reports, models,
shortage calculations, projections/envelopes), and origin/feature/frontend
`d6103cf06c87169159d2361abe0a4732729c3ee4` (api.ts/data.ts/main.tsx).
No checkout/fetch or edits to those trees were performed. The curated test snapshot
is derived from those contracts/demo values; it is not a new live database read.

The frontend currently uses local state and title-case delivery projections.
It must continue integrating through Node, not call the AI engine directly.
Node must unwrap envelope data, traverse every cursor (including empty filtered
pages), build a tenant-scoped snapshot with current requirement/inventory versions,
and include confirmed incoming once per allocation. Backend reports are not one
atomic point-in-time snapshot. Future AI results must remain advisory and undergo
backend authorization, fresh demand/stock validation, NGO approval and transactions.
Raw database fields such as creationRequestHash are not part of this HTTP contract.

## Verification and troubleshooting

From ai-engine with the existing interpreter:

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
```

Smoke starts an actual temporary loopback Uvicorn server on 8002, performs HTTP
checks and closes it afterward. An injected error probe exists only in that test
instance. It never calls Node/AWS/weather/DynamoDB. If 8002 is occupied, it leaves
the existing listener untouched; use `--port 0` for an explicitly reported
ephemeral fallback. Do not stop unrelated processes or change port 8001.

If the Microsoft Store launcher is inaccessible in a restricted runner, execute
the same existing .venv interpreter in a normal authorized PowerShell session;
do not recreate the environment or install globally. If imports fail, confirm
`python -c "import sys; print(sys.executable)"` points into this .venv and reinstall
the lock there. If validation fails, inspect field names locally; do not expose
private values in shared logs. Backend tests were inspected via their report,
not rerun or modified in this AI-only phase.

Future phases may add statistical forecasting
and authenticated production integration. Phase 08 adds grounded explanations below. Cloud/IAM
deployment, service authentication and production load testing remain outside
this phase. Keep these unauthenticated weather routes on loopback or a separately
secured internal boundary; CORS does not authenticate backend callers.

## Weather architecture and provider

```text
weather routes -> WeatherService -> bounded TTL/LRU cache of provider snapshots
                       |                       |
                       |                       +-> fresh analysis for each UTC window
                       +-> shared refresh task -> global concurrency semaphore
                                                  -> OpenMeteoClient -> managed HTTPX pool
```

`app/integrations/open_meteo.py` handles transport, retry policy, units and strict
provider decoding. `app/services/weather_service.py` coordinates caching, shared
refresh tasks and ordered batches. `app/utils/weather_analysis.py` performs pure
weather calculations. Routes use a FastAPI dependency; tests inject an HTTPX
MockTransport and clock through create_app. No request is made during startup.
The lifespan closes refresh tasks before closing its HTTP client.

Weather data attribution: [Open-Meteo](https://open-meteo.com/).
The [official Forecast API documentation](https://open-meteo.com/en/docs) defines
the variables, units and timestamp semantics. The fixed endpoint is
`https://api.open-meteo.com/v1/forecast`. URLs are not configurable by callers;
redirects and environment proxy inheritance are disabled. No API key is required
by this integration. Review the provider's current usage terms before deployment.

## Weather requests and response semantics

```powershell
$env:WEATHER_ENABLED = 'true'
& .\.venv\Scripts\python.exe -m app
```

In another terminal:

```powershell
Invoke-RestMethod 'http://127.0.0.1:8002/api/v1/weather/current?latitude=28.6139&longitude=77.2090'
Invoke-RestMethod 'http://127.0.0.1:8002/api/v1/weather/forecast?latitude=28.6139&longitude=77.2090&hours=48'
$weatherBatch = @{
  locations = @(
    @{ shelterId = 'SH-101'; latitude = 28.6139; longitude = 77.2090 },
    @{ shelterId = 'SH-102'; latitude = 26.9124; longitude = 75.7873 }
  )
  hours = 24
} | ConvertTo-Json -Depth 5
Invoke-RestMethod 'http://127.0.0.1:8002/api/v1/weather/batch' `
  -Method Post -ContentType 'application/json' -Body $weatherBatch
```

Coordinates must be finite WGS84 values within Â±90/Â±180. `hours` defaults to 24
and accepts only 24 or 48. Batch accepts 1..25 locations with unique, unchanged
backend shelter IDs. Numeric strings and booleans are rejected in JSON coordinates.
Unknown request fields, duplicate IDs and invalid requests return safe 422 errors.

Every operation uses the existing success/error envelope and correlation ID.
Weather data includes requested coordinates, separate provider grid coordinates,
observedAt, fetchedAt, analyzedAt, expiresAt, sourceMetadata, units,
cacheAgeSeconds, observationAgeSeconds, currentMissingValues and freshness flags.
Provider grid coordinates may differ from the requested shelter position.

Current fields are currentTemperature, apparentTemperature, humidity,
currentWindSpeed, currentPrecipitation and weatherCode. The current provider
interval is recorded separately; current precipitation is not an hourly total.
Forecast fields are minimumTemperature, maximumTemperature, averageTemperature,
minimumApparentTemperature, maximumWindSpeed, averageHumidity,
totalPrecipitation, maximumPrecipitationProbability, totalSnowfall,
coldestTimestamp and temperatureDrop. The last equals
`max(0, currentTemperature - minimumTemperature)` when both inputs are available.

Internally, provider Unix seconds become aware UTC datetimes. The exact forecast
window starts at the next complete UTC hour, or now if exactly hour-aligned, and
ends 24/48 hours later. windowStart/windowEnd expose this choice: a 10:30 UTC
request uses 11:00 UTC onwards. Instantaneous statistics use [start, end);
precipitation/snow/probability use interval endpoints (start, end] because those
measurements refer to the preceding hour. Past temperatures and partial past
precipitation intervals are excluded. Ties for coldestTimestamp choose the first.
Extra provider points cover this alignment, the final interval and stale reuse.

Units: Â°C, wind km/h, precipitation mm, humidity/probability %, snowfall **cm**.
Snow depth is not water-equivalent precipitation and is never silently relabelled.
No temperature rounding or invented missing measurements are applied.

Each aggregate requires complete non-null measurements for its own window;
otherwise that aggregate is null. Other complete metrics remain available.
coverage reports expectedHours, presentHours, missingTimestamps, completeness and
per-metric available/missing counts. Its metric keys are camelCase. If no future
temperature measurement exists, the service returns INSUFFICIENT_FORECAST_DATA.
Null current values are reported individually; wholly absent current data fails.

Batch returns results in input order, each with shelterId, success, data or error,
plus successfulCount, failedCount and partial. HTTP 200 means the batch was
processed, including when all items failed; inspect each result. Disabled weather
returns a single 503 WEATHER_DISABLED envelope for all operations.

## Weather cache, freshness and failure policy

| Setting | Default | Accepted range |
| --- | --- | --- |
| WEATHER_TIMEOUT_SECONDS | 8 | 0.1..60; total budget including queue/retries/backoff |
| WEATHER_MAX_RETRIES | 2 | 0..4 retries after the first attempt |
| WEATHER_CURRENT_CACHE_TTL | 600 | 1..7200 seconds |
| WEATHER_FORECAST_CACHE_TTL | 1800 | 1..7200 seconds |
| WEATHER_MAX_STALE_SECONDS | 7200 | 1..86400 seconds; absolute age since successful fetch |
| WEATHER_MAX_CACHE_ENTRIES | 500 | 1..5000 |
| WEATHER_BATCH_CONCURRENCY | 5 | 1..25; shared across all weather requests in this process |

Both TTLs must be at most the maximum stale age. The process-local LRU cache stores
validated snapshots under exact coordinate, operation, duration and measurement
option keys. It does not round nearby coordinates together. Fresh hits avoid
network access; expired entries trigger refresh. Identical simultaneous misses
share one task, even if a waiting client disconnects. Cache entries and distinct
in-flight refresh keys are bounded; overflow returns a structured unavailable error.
Each worker has an independent cache and concurrency limit; no distributed cache
or cross-worker rate limiter is implemented.

Every reuse recalculates the window from the injected/current UTC clock. Invalid
or unusable provider data is never inserted. LRU eviction and absolute expiration
remove old entries. Eligible stale data is used only after a refresh failure and
is labelled isCached=true, isStale=true with fallbackReason; it never resets age.
Stale snapshots must still contain usable current data and future forecast points.
Current observation age is also capped by the maximum stale age.

isStale can also be true for a newly fetched response when the current observation
is older than the current TTL. A fresh HTTP response does not make an old
observation fresh. expiresAt describes the cache TTL, while observationAgeSeconds
and isStale describe measurement freshness too. The conservative default can mark
a valid observation from a 15-minute provider interval as stale after ten minutes.

Transient connection/timeouts and HTTP 408/425/429/500/502/503/504 use bounded
exponential backoff with jitter. Retry-After seconds or HTTP dates are honoured
within the total request deadline; the service never retries early when the
requested wait exceeds that deadline. Permanent errors, redirects and malformed
successful responses are not retried. Provider bodies and exception details are
never included in public errors.

| Error code | HTTP status |
| --- | --- |
| WEATHER_DISABLED | 503 |
| WEATHER_PROVIDER_UNAVAILABLE | 503 |
| WEATHER_TIMEOUT | 504 |
| WEATHER_RATE_LIMITED | 503 |
| INVALID_WEATHER_RESPONSE | 502 |
| INSUFFICIENT_FORECAST_DATA | 502 |

## Node integration and weather verification

Node maps each trusted shelter `{ id, lat, lng }` to a weather batch location
`{ shelterId: id, latitude: lat, longitude: lng }`. Send at most 25 per batch and
preserve tenant context in Node. Retain source, units, timestamps, coverage,
isCached/isStale and per-item errors. An absent temperature must not become zero or
a risk classification; stale weather requires provisional review. Weather alone
must never trigger an automatic inventory decision. The existing
Shelter.temp remains current Celsius metadata; this service does not update it.
The risk routes fetch the forecast through this same weather service/cache;
current observations can still be mapped to the shared WeatherObservation contract
for other future consumers after checking completeness, freshness and validity.
Shortage calculations, resource types, occupancy and risk labels are unchanged.

The ordinary pytest suite is fully offline. All synthetic fixtures are explicitly
labelled in source and outputs. Only an explicitly injected test transport enables
synthetic API output (`source=SYNTHETIC_FIXTURE`, `isSynthetic=true`); there is no
automatic fake-data fallback or demo-mode environment switch in production.

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
# Optional REAL provider calls, separate from pytest and local synthetic smoke:
& .\.venv\Scripts\python.exe scripts/smoke_weather_live.py --hours 24 --output .tmp/live-delhi-24.json
& .\.venv\Scripts\python.exe scripts/smoke_weather_live.py `
  --latitude 26.9124 --longitude 75.7873 --hours 48 --output .tmp/live-jaipur-48.json
```

Local smoke uses actual HTTP on port 8002 and closes its temporary listener. Run
the two modes sequentially; they never contact the provider or replace an existing
listener. Live smoke uses only the real fixed provider with no fixtures or stale
fallback. Its exit status is 0 passed, 1 invalid/insufficient data, or 2 blocked by
connectivity, timeout or rate limiting. Raw live outputs are local ignored artifacts;
the implementation report records the observed results and timestamps.

## Winter risk engine and prototype assumptions

Phase 03 is a deterministic rule-based advisory engine, not a trained predictor.
Its weights and thresholds are **configurable prototype assumptions, not validated
medical or humanitarian standards**. No individual medical information is collected.
Only aggregate vulnerable-population counts are used. NGO review and authoritative
Node validation remain necessary before operational decisions.

```text
risk routes -> RiskService -> existing WeatherService/cache -> Open-Meteo
                   |
                   +-> pure risk_scoring -> deterministic explanations/ranking
```

`app/core/risk_config.py` owns immutable configuration. `app/schemas/risk.py`
wraps the existing Shelter and ConfirmedIncomingResource models and reuses the
Phase 01 tenant/reference validators. `app/algorithms/risk_scoring.py` implements
pure mathematics and ranking; `app/utils/risk_explanations.py` builds explanations.
`app/services/risk_service.py` bounds batches and reuses the managed weather service.
There are no additional provider clients, database reads or persistence paths.

| Component | Formula/default | Weight |
| --- | --- | --- |
| Cold severity | clamp(100 Ã— (20 âˆ’ temperature) / (20 âˆ’ (âˆ’5)), 0, 100) | 0.35 |
| Resource shortage | 100 Ã— weighted mean of per-resource net-unmet/required ratios | 0.35 |
| Vulnerability | 100 Ã— vulnerablePopulation/currentOccupancy; verified 0/0 â†’ 0 | 0.20 |
| Occupancy pressure | clamp(100 Ã— currentOccupancy/maxCapacity, 0, 100) | 0.10 |

The final score is the clamped sum of score Ã— weight. Decimal arithmetic retains
precision until display. Scores/contributions display with decimal HALF_UP to two
places; classification and ranking use displayed values. Final weighting uses
unrounded components, so rounded contributions may differ from the rounded total
by a cent. Main weights must be finite, non-negative and sum to 1 within 1e-9.
Warm boundary must exceed cold boundary. Thresholds must strictly increase.

| Displayed score | Classification / backend riskLevel | Recommended action |
| --- | --- | --- |
| 0 â‰¤ score < 30 | LOW / Low | Normal monitoring |
| 30 â‰¤ score < 60 | MODERATE / Moderate | Prepare resources |
| 60 â‰¤ score < 80 | HIGH / High | Prioritized NGO review |
| 80 â‰¤ score â‰¤ 100 | CRITICAL / Critical | Immediate NGO review |

For example, 79.995 displays as 80.00 and classifies CRITICAL. The required
90/80/75/90 component example yields 31.50 + 28.00 + 15.00 + 9.00 = **83.50**.
The algorithm version is `winter-risk-v1.0.0`; this is separate from the preserved
health API application version 1.0.0.

## Risk resources, weather and data quality

For each of BLANKET/JACKET/SWEATER/GLOVES/SOCKS/OTHER:

```text
physicalShortage = max(0, requiredQuantity - availableQuantity)
netUnmetDemand = max(0, physicalShortage - confirmedIncomingQuantity)
shortageRatio = netUnmetDemand / requiredQuantity, when requiredQuantity > 0
```

Resource weights default to one each. Only positive requirements with positive
configured weights enter the normalized weighted mean. Each ratio is calculated
separately; surplus stock never creates a negative shortage that cancels another
resource's unmet demand. Zero requirements do not dilute positive requirements.
If all six verified requirements are zero, shortage score is zero. If all positive
requirements have zero configured weight, the shortage component is unavailable.

Send all six resource records, including verified zeros. Missing records are not
invented as zero; legacy needed/received describe blankets only. Missing capacity
or vulnerable population also stays unknown. Capacity must be positive; emergency
overcapacity is valid and reports unclamped occupancy percentage and excess people.
The people/currentOccupancy alias is validated by the existing Shelter model.

`confirmedIncoming: []` explicitly means a complete snapshot with no active
commitments. When the field is omitted/null, incoming is unknown unless an explicit
backend `confirmedIncomingQuantity` summary is supplied for that resource. If
physical shortage is already zero, net unmet demand is zero regardless of unknown
incoming, without reporting that incoming quantity as zero. When both summaries
and allocation provenance exist they must agree; they are never added together.
Inconsistent physical/net summaries or unsafe aggregate quantities require review
and suppress the shortage component. Node must apply its existing eligibility
filters, including linked terminal/reassigned deliveries, before supplying incoming.

Temperature scoring prefers the complete minimum forecast apparent temperature
over 24 hours (48 supported), then complete minimum air temperature with a visible
fallback reason. Current weather and the shelter's legacy temp/risk label are not
substitutes for forecast minima. The existing UTC windows, coverage, units, source,
cache/stale flags and ages are returned under weather. Incomplete non-selected
weather metrics and air-temperature fallback remain visible and require review.

| Data-quality state | Meaning |
| --- | --- |
| COMPLETE | All four scoring components available; inspect weather warnings separately |
| PARTIAL | Some required components missing, or an explicitly synthetic demonstration |
| STALE | All components available using eligible stale weather; provisional score |
| INSUFFICIENT_DATA | No scoring component is available |

Any missing required component produces null riskScore/classification/riskLevel,
including when its configured weight is zero. We never reweight the other
components. Weather disabled, timeout, unavailable, malformed or incomplete
forecast data produces a structured incomplete assessment with manual review,
rather than LOW risk or fabricated weather. Valid requests return HTTP 200 even
when no score can be computed; inspect dataQuality and manualReviewRequired.
Malformed requests still use the existing 400/422 safe error envelopes.

Eligible stale forecasts may produce scores with provisional=true, ages and
manualReviewRequired=true. Synthetic weather can demonstrate the calculations but
is labelled in weather, marked PARTIAL/provisional and excluded from operational
rankings. There is no request parameter to supply weather or enable fake live data.
HIGH/CRITICAL recommendations require manual NGO review even with complete fresh
data. Missing/fallback/partial/stale inputs, inactive status and empty occupancy
also require review. All responses remain advisoryOnly=true.

## Risk requests, ranking and backend integration

Single request example (all counts are fictional aggregate demonstration inputs):

```json
{
  "organizationId": "NGO-DEMO-001",
  "hours": 24,
  "confirmedIncoming": [],
  "shelter": {
    "id": "SH-101", "organizationId": "NGO-DEMO-001",
    "name": "Demo Shelter", "area": "Delhi", "lat": 28.6139, "lng": 77.209,
    "people": 180, "currentOccupancy": 180, "maxCapacity": 200,
    "vulnerablePopulation": 135, "needed": 100, "received": 20,
    "temp": 10, "risk": "Low", "status": "ACTIVE",
    "requirements": [
      {"resourceType": "BLANKET", "requiredQuantity": 100, "availableQuantity": 20},
      {"resourceType": "JACKET", "requiredQuantity": 0, "availableQuantity": 0},
      {"resourceType": "SWEATER", "requiredQuantity": 0, "availableQuantity": 0},
      {"resourceType": "GLOVES", "requiredQuantity": 0, "availableQuantity": 0},
      {"resourceType": "SOCKS", "requiredQuantity": 0, "availableQuantity": 0},
      {"resourceType": "OTHER", "requiredQuantity": 0, "availableQuantity": 0}
    ]
  }
}
```

POST that object to `/api/v1/risk/assess`. Batch/rank replace shelter with
`shelters: [...]`; maximum 25 unique IDs, one organization and one forecast window.
Existing shared schemas validate finite coordinates, strict integer quantities,
population aliases, resource names, duplicate allocations and tenant references.
Only supported request fields are accepted: caller weights/configuration or
weather overrides are rejected. Response data contains component scores, weights,
contributions, per-resource calculations, weather, quality, NGO action, version,
timestamps and deterministic explanations. Primary factors sort by contribution
descending, with temperature/shortage/vulnerability/occupancy order for ties.

Selected response fields for the explicit synthetic 90/80/75/90 test fixture:

```json
{
  "success": true,
  "message": "Advisory risk assessment calculated",
  "data": {
    "shelterId": "SH-101", "riskScore": 83.5,
    "classification": "CRITICAL", "riskLevel": "Critical",
    "recommendedAction": "Immediate NGO review",
    "manualReviewRequired": true, "provisional": true,
    "eligibleForRanking": false, "advisoryOnly": true,
    "algorithmVersion": "winter-risk-v1.0.0"
  }
}
```

Batch preserves request order and reports scoredCount, unscoredCount,
manualReviewCount and partial (a mixture of scored/unscored items). Expected
weather/data-quality failures do not discard successful locations. Invalid input
shape/scope rejects the request as a whole. Programming errors retain safe 500
handling rather than being disguised as successful assessments.

Ranking returns ranked, manualReview and excluded collections. Eligible scores
sort descending, then shortage score descending, vulnerability score descending,
and shelter ID ascending; numeric ties use the displayed two-decimal values.
Each ranked item has position and a deterministic explanation. Incomplete and
synthetic assessments go to manualReview, sorted by ID, never the bottom of a
numerical ranking. Other inactive/empty shelters go to excluded with a reason.
Review classification takes precedence for incomplete inactive/empty records;
their status/empty flags remain explicit. Stale complete scores may be ranked as
provisional, requiring review. Empty shelters never become distribution advice.

Node remains responsible for authentication, authorization, organization isolation,
database reads and persistence. It must obtain a complete tenant-scoped snapshot,
retain input version metadata, submit batches, inspect quality/freshness, and
revalidate before persisting a risk label or making operational decisions. Uppercase
classification is the algorithm code; title-case riskLevel preserves backend
labels. The current frontend shelter projection omits capacity/vulnerability/
requirements, so the backend must send the full management projection instead.
This service never updates shelter entities, allocation states or stock.

## Server risk configuration and verification

`GET /api/v1/risk/config` exposes only the prototype scoring parameters and
assumptions. Operators may set RISK_CONFIG JSON at startup, for example:

```powershell
$env:RISK_CONFIG = '{"weights":{"temperature":0.35,"shortage":0.35,"vulnerability":0.2,"occupancy":0.1},"temperature":{"warmBoundary":20,"coldBoundary":-5},"thresholds":{"moderate":30,"high":60,"critical":80},"resourceWeights":{"BLANKET":1,"JACKET":1,"SWEATER":1,"GLOVES":1,"SOCKS":1,"OTHER":1}}'
$env:RISK_BATCH_CONCURRENCY = '5'
$env:WEATHER_ENABLED = 'true'
& .\.venv\Scripts\python.exe -m app
```

RISK_BATCH_CONCURRENCY accepts 1..25 and limits risk processing across batches;
the separate existing weather semaphore still limits provider calls. Configuration
is frozen, validated and cannot be modified through an assessment/config endpoint.
No new dependency or credential is required. Weather disabled still allows config,
health, deterministic mathematical testing and structured incomplete assessments.

From ai-engine, with the existing environment and port 8002 free for smoke tests:

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
# Optional real weather, with explicitly fictional aggregate shelter inputs:
& .\.venv\Scripts\python.exe scripts/smoke_risk_live.py --hours 24 --output .tmp/live-risk-delhi-24.json
& .\.venv\Scripts\python.exe scripts/smoke_risk_live.py `
  --latitude 26.9124 --longitude 75.7873 --hours 48 --output .tmp/live-risk-jaipur-48.json
```

The normal suite is entirely offline. Live risk smoke labels shelterDataSource as
SYNTHETIC_AGGREGATE_FIXTURE and operationalAssessment=false; only its weather is
real, and it never falls back to synthetic weather. Exit codes are 0 passed,
1 insufficient/invalid data and 2 weather connectivity/rate-limit/timeout blockage.

Pure scoring takes O(R) time/space per shelter, R=6 resource types. Batch incoming
aggregation plus scoring is O(M + NÃ—R) time, O(NÃ—R) auxiliary space beyond the
validated incoming input, for N shelters and M incoming allocations. Ranking adds
O(N log N) time and O(N) space. Weather analysis adds O(NÃ—H) work for bounded hourly
windows; provider I/O, retries and the existing process-local cache are separate.
Nâ‰¤25 and Mâ‰¤10,000. Prototype rules, process-local quotas, service authentication,
production load testing and end-to-end Node persistence remain limitations.

## Resource demand estimation

Phase 04 estimates demand; it never allocates stock, approves deliveries, changes
inventory or persists shelter requirements. All quantities remain independent for
BLANKET, JACKET, SWEATER, GLOVES, SOCKS and OTHER. Demand is deterministic planning,
not an invented historical trend or statistical confidence model.

```text
trusted snapshot + arrival timing + optional approved plan
  -> DemandService -> existing RiskService -> shared WeatherService/cache
         |
         +-> existing risk/current-shortage breakdown
                  -> pure demand_estimation -> per-resource summaries
```

Risk is upstream contextual information. Its score never multiplies requirements
and projected demand never feeds back into risk. The existing risk/current-shortage
utility supplies validated current quantities; no new provider client is created.
Demand batches inherit the shared risk/weather concurrency limits and accept at
most 25 shelters. New wrappers reuse Shelter, ConfirmedIncomingResource and the
existing organization/reference validation.

For each resource independently:

```text
physicalShortage = max(0, currentRequired - availableQuantity)
currentNetDemand = max(0, physicalShortage - confirmedIncoming)
surplusQuantity = max(0, availableQuantity - currentRequired)
projectedOccupancy = currentOccupancy + expectedArrivals - expectedDepartures
policySuggestedRequired = ceil(projectedOccupancy Ã— explicitlyConfiguredPerPerson)
projectedRequired = max(currentRequired, policySuggestedRequired)
projectedAvailable = availableQuantity  # explicit constant-stock baseline
projectedPhysicalShortage = max(0, projectedRequired - projectedAvailable)
projectedNetDemand = max(0, projectedPhysicalShortage - eligibleIncomingQuantity)
additionalProjectedDemand = max(0, projectedNetDemand - currentNetDemand)
```

No per-person resource policy is enabled by default. An unconfigured resource
retains its verified requirement, with a warning if changed occupancy cannot be
translated into resource needs. A configured policy never reduces existing
requirements. An explicit authorized future requirement can replace them, including
a decrease; its source, effective time and authorization reference are returned.
Node must actually authorize that reference. Python validates its shape/timing,
not the caller's authority, and never modifies the current requirement.

Each indivisible planning quantity uses decimal ceiling rounding. Overcapacity
people are retained. Zero occupancy never causes division errors or erases explicit
resource requirements. Missing resource records remain unknown rather than zero.
The six resource totals are never combined into one mixed-unit number.

## Demand horizons, occupancy and incoming timing

`forecastHours` accepts 0 (current), 24 or 48. The forecast endpoint accepts only
24/48 and defaults to 24; estimate/batch/summary default to current. `asOf` is an
optional aware snapshot timestamp, defaulting to one injected server-clock value
for the batch. `horizonEnd = asOf + forecastHours`. Arrival eligibility uses those
exact timestamps, including arrivals exactly at either boundary.

An optional occupancy projection has forecastHours, generatedAt, source, optional
currentOccupancy, expectedArrivals, expectedDepartures and projectedOccupancy.
Its horizon must match the request, generatedAt cannot be after asOf, and supplied
current occupancy must match the shelter. Explicit occupancy must agree with any
supplied flows. Unspecified flow fields in an explicit flow plan are zero deltas;
an explicit occupancy alone does not invent arrival/departure counts. Negative,
overflowing or inconsistent projected occupancy is rejected. No future evidence
means current occupancy is clearly labelled BASELINE_SCENARIO, not a learned trend.

Current net demand matches Node's commitment-based formula: all eligible active
commitments are credited, regardless of ETA. Physical shortage remains separate
and does not claim those resources have arrived. Future coverage only credits
pending arrivals inside [asOf, horizonEnd]. Late, overdue and unknown arrivals are
excluded from the conservative projection and reported separately. Consequently,
projected net demand can exceed current net demand even without occupancy growth.
For current horizon 0, projected fields mirror the current calculation.

Incoming extends the existing contract with expectedArrivalAt,
alreadyIncludedInAvailable and optional backend deliveryStatus. Delivered,
cancelled, returned or already-credited shipments are excluded, never added to
stock again. Allocation IDs must be unique. Node must still apply its authoritative
eligibility filters, including destination/reassignment and linked delivery checks.

An explicit incoming list, including [], is a complete snapshot. If omitted/null,
an explicit backend confirmedIncomingQuantity summary can establish current net
demand, but its future timing remains unknown. Summary and allocation quantities
must agree and are never added together. Unquantified missing incoming remains
unknown; future fields may show an explicitly conservative zero-credit scenario.
Missing current demand and additional demand stay null. If physical shortage is
zero, net demand is provably zero without fabricating an incoming quantity.

## Weather buffers, classifications and demand quality

All weather buffers default to zero. An explicitly configured policy can add
`ceil(projectedRequired Ã— ratio)` once when any configured cold, wind or temperature-
drop trigger is met. Cold uses the risk engine's validated minimum apparent/air
forecast choice. Wind/drop and full coverage/freshness are retained in riskContext.
Unknown trigger inputs make the adjustment unavailable unless another known trigger
already proves the OR condition. Weather reference time must be within the configured
default 3600 seconds of asOf; no historical/future weather is fabricated.

Buffer outputs are separate weatherBufferQuantity, weatherAdjustedRequired and
weatherAdjustedNetDemand. They never replace verified/current or base projected
requirements. Stale/synthetic buffer results are labelled provisional. When weather
is unavailable or insufficient, adjusted fields are null with a reason; valid
current/base demand remains intact. These multipliers are **unvalidated prototype
planning assumptions, not scientifically validated shelter requirements**.

Demand classifications: NO_SHORTAGE, CURRENT_SHORTAGE, PROJECTED_SHORTAGE,
CURRENT_AND_PROJECTED_SHORTAGE and INSUFFICIENT_DATA. NO_SHORTAGE refers to net
demand after the stated commitment assumptions, not guaranteed delivered stock.
Unknown current/projected demand is never classified as no shortage. Per-resource
net-demand/requirement severity uses configurable ratio thresholds, default
0.25/0.50/0.80 for MODERATE/HIGH/CRITICAL, LOW below 0.25, NONE at zero and UNKNOWN
for missing inputs. These are prototype operational thresholds too.

| Demand quality | Meaning |
| --- | --- |
| VERIFIED | Valid current snapshot calculations; optional weather/risk may be unavailable |
| BASELINE_SCENARIO | Future occupancy uses the labelled current-occupancy baseline |
| PROJECTED | Supplied occupancy or authorized requirement plan is used |
| PARTIAL | Some quantities, timing or configured weather adjustments are incomplete/uncertain |
| INSUFFICIENT_DATA | No current or projected resource net-demand value can be calculated |

Every estimate includes source, horizon, timestamps, occupancy projection/source,
incoming timing, per-resource formula inputs, assumptions/issues, explanations,
manualReviewRequired and the complete contextual Phase 03 assessment. No fabricated
confidence percentages are returned. All future planning is advisory/manual review;
empty or inactive shelters are explicitly identified through snapshot/risk context.

Batch results retain input order. estimatedCount/incompleteCount describe complete
base demand calculations; partial indicates a mix of those two outcomes. Optional
buffer/timing limitations remain visible in each estimate even when base demand
can be calculated for every shelter. Summary returns results plus six resource-wise
totals. A missing contributor makes the corresponding total null; known subtotals
and missing shelter IDs are reported separately. Overflow is flagged rather than
serialized as an unsafe JavaScript integer. Summary includes every submitted shelter;
Node should select the desired active population before calling it.

## Demand configuration and API example

`DEMAND_CONFIG` is server-owned frozen JSON configuration. It defaults to no
per-person policies and zero weather buffers. API payloads cannot change it.
Example opt-in blanket policy, with weather buffers left disabled:

```powershell
$env:DEMAND_CONFIG = '{"policies":[{"resourceType":"BLANKET","perPerson":1}]}'
$env:WEATHER_ENABLED = 'true'
& .\.venv\Scripts\python.exe -m app
```

An optional weatherBuffer policy contains enabled, ratio (0..2), coldThresholdC,
windThresholdKph and dropThresholdC. At least one trigger is required when enabled
with nonzero ratio. Per-person rates must be finite, non-negative and at most 1000;
resource policies must be unique. Public config also exposes severity thresholds,
weatherReferenceToleranceSeconds and version `resource-demand-v1.0.0`.

Example fictional request for POST /api/v1/demand/forecast with that blanket policy:

```json
{
  "organizationId": "NGO-DEMO-001", "forecastHours": 24,
  "asOf": "2026-12-18T10:30:00Z",
  "shelter": {
    "id": "SH-101", "organizationId": "NGO-DEMO-001", "name": "Demo Shelter",
    "area": "Delhi", "lat": 28.6139, "lng": 77.209,
    "people": 100, "currentOccupancy": 100, "maxCapacity": 100,
    "vulnerablePopulation": 75, "needed": 100, "received": 40,
    "temp": 10, "risk": "Low", "status": "ACTIVE",
    "requirements": [
      {"resourceType":"BLANKET","requiredQuantity":100,"availableQuantity":40},
      {"resourceType":"JACKET","requiredQuantity":0,"availableQuantity":0},
      {"resourceType":"SWEATER","requiredQuantity":0,"availableQuantity":0},
      {"resourceType":"GLOVES","requiredQuantity":0,"availableQuantity":0},
      {"resourceType":"SOCKS","requiredQuantity":0,"availableQuantity":0},
      {"resourceType":"OTHER","requiredQuantity":0,"availableQuantity":0}
    ]
  },
  "confirmedIncoming": [{
    "allocationId":"AL-1","organizationId":"NGO-DEMO-001","shelterId":"SH-101",
    "collectionCentreId":"CC-1","resourceType":"BLANKET","quantity":20,
    "status":"APPROVED","expectedArrivalAt":"2026-12-18T22:30:00Z"
  }],
  "projection": {
    "currentOccupancy":100,"expectedArrivals":20,"expectedDepartures":0,
    "projectedOccupancy":120,"forecastHours":24,
    "generatedAt":"2026-12-18T10:30:00Z","source":"EXPLICIT_NGO_PLAN"
  }
}
```

Selected response data for that arithmetic example:

```json
{
  "success":true,"message":"Advisory demand projection calculated",
  "data":{
    "shelterId":"SH-101","currentOccupancy":100,"projectedOccupancy":120,
    "forecastHours":24,"projectionSource":"EXPLICIT_INPUT",
    "resources":[{
      "resourceType":"BLANKET","currentRequired":100,"availableQuantity":40,
      "confirmedIncoming":20,"physicalShortage":60,"currentNetDemand":40,
      "surplusQuantity":0,"projectedRequired":120,"projectedAvailable":40,
      "eligibleIncomingQuantity":20,"projectedNetDemand":60,
      "additionalProjectedDemand":20,"weatherBufferQuantity":0
    }]
  }
}
```

Estimate accepts the single-shelter shape with forecastHours=0/24/48. Batch/summary
use shelters plus optional plans, where each plan has shelterId, projection and
futureRequirements. A future requirement needs resourceType, requiredQuantity,
effectiveAt inside the horizon, authorizationReference and source. Current requests
reject future plans; duplicates, invalid quantities/timestamps/horizons and inconsistent
flows return safe 422 envelopes. Expected unavailable inputs return structured partial
data instead of fabricated quantities. Use the full management shelter DTO and
eligible commitments from Node, retain metadata, and revalidate before persistence.

## Demand verification and complexity

All prior verification commands remain valid. Added optional live demonstration:

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
# Optional real weather; explicitly fictional shelter counts, arrivals and commitments:
& .\.venv\Scripts\python.exe scripts/smoke_demand_live.py --hours 24 --output .tmp/live-demand-delhi-24.json
& .\.venv\Scripts\python.exe scripts/smoke_demand_live.py `
  --latitude 26.9124 --longitude 75.7873 --hours 48 --output .tmp/live-demand-jaipur-48.json
```

The live script explicitly enables a demonstration-only 10% cold buffer below
20 Celsius, labels all shelter/planning inputs synthetic and operationalEstimate=false,
and never substitutes synthetic weather. It reports provider blockage separately.
The ordinary suite and both local HTTP modes need no external network. See the
Phase 04 report for all fifteen scenario results and actual live evidence.

For Nâ‰¤25 shelters, R=6 resources and Mâ‰¤10,000 incoming records, incoming indexing
and current/risk processing take O(M+NÃ—R). Timing and planning add O(M+NÃ—RÂ²) with
bounded linear policy/update lookups (R=6), and summary takes O(NÃ—RÂ²). Auxiliary
space is O(M+NÃ—R) because timing provenance is grouped as well as summarized.
Shared weather work adds bounded O(NÃ—H) analysis and provider I/O. No demand
history/trend model, stock consumption forecast,
deployment is implemented. Phase 07 adds advisory reallocation and Phase 08 adds
the Bedrock adapter and grounded explanations below.
Node retains authentication,
authorization, persistence, inventory transactions, approval and audit ownership.

## Phase 05: advisory resource allocation

Phase 05 adds a deterministic fair-share plus greedy allocator. It supports
BLANKET, JACKET, SWEATER, GLOVES, SOCKS and OTHER on independent integer ledgers.
It never writes to the backend, reserves inventory, creates allocations or
changes deliveries. See [AI_PHASE05_REPORT.md](../docs/reports/ai-engine/AI_PHASE05_REPORT.md) for the
complete algorithm, worked example, measured benchmarks and verification results.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/allocation/recommend` | One resource, multiple shelters/centres |
| POST | `/api/v1/allocation/batch` | Selected resources, multiple shelters/centres |
| POST | `/api/v1/allocation/validate` | Check combined proposed lines against supplied snapshots |
| GET | `/api/v1/allocation/config` | Public server policy, bounds and algorithm version |

Responses use the existing `success/message/data` envelope. All routes are
advisory. The validation route is separate from Node's proposal/approval APIs;
`valid=true` means only that the combined lines fit this supplied snapshot.
Authentication, authorization, atomic reservations and approval remain Node's job.

### Inputs and eligibility

Use camelCase JSON and full management Shelter, CollectionCentre and
ResourceInventory snapshots. Inputs include `organizationId`, an aware UTC
`snapshotGeneratedAt`, `shelters`, `collectionCentres`, `inventory`, optional
`confirmedIncoming`, optional `riskSnapshots`, `demandMode` (CURRENT by default),
`forecastHours` (24/48) and optional Phase 04 `plans`. Recommend selects
`resourceType`; batch selects `resourceTypes` (defaults to all six).

Hard bounds: 25 shelters, 50 centres, 300 inventory buckets, 10,000 incoming
records, 25 risk snapshots/plans, six resource selections and 1,500 proposed lines.
Server configuration can lower the entity/proposal bounds. Missing/null/out of
range coordinates return safe 422 errors; they never become zero distance.
Duplicate IDs, inventory buckets, resources and incoming allocation IDs,
cross-organization entities and unknown input references are rejected.

Current net demand is Phase 04's `max(0, requirement - shelter available -
confirmed incoming)`. Physical shortage and incoming credit are applied separately
by the existing demand engine. Incoming is never added to source inventory.
Omitted incoming means unknown unless a verified backend summary supplies it;
explicit `[]` means a complete empty commitment snapshot. Delivered/already
stocked records are excluded from incoming, preventing duplicate credit. Node
must filter orphan, reassigned, terminal and inconsistent linked deliveries
using its authoritative commitment-integrity logic before calling this service.

Only active, occupied shelters with known versions, a complete current risk
assessment and a known selected resource demand are eligible. Only active
centres and active, versioned inventory buckets supply stock. Reserved,
in-transit and distributed quantities are never allocated. Missing risk is
manual review, with no fabricated low score. High/critical scores may be
eligible; every resulting line still requires NGO approval.

By default the existing RiskService obtains weather and DemandService's pure
estimator computes demand from that risk. Weather disabled, incomplete, stale
or synthetic produces explicit review reasons and no actionable allocations.
Risk snapshots are **disabled by default**. A future authenticated Node adapter
may enable `allowTrustedRiskSnapshots`; the service then recomputes the score,
components and shortages with its own policy, compares classifications/versions,
and checks weather location, forecast window and timestamps. A supplied weather
summary remains a Node attestation, not independently verified or signed evidence.
Do not enable this option for untrusted callers.

The snapshot read time and risk calculation must be at most 900 seconds old by
default (30 seconds permitted future snapshot clock skew). Weather must be
unexpired, non-synthetic, non-stale, have complete coverage and a relevant window.
Entity `updatedAt` is a last-modification timestamp, not a last-read timestamp;
Node must construct `snapshotGeneratedAt` from an actual fresh read, not redate
an old payload. All supplied versions must be revalidated in Node.

`demandMode=PROJECTED` uses Phase 04 weather-adjusted projected net demand and
is always `planningOnly=true`. Any demo entity or synthetic weather also marks
the result planning-only. Projected totals carry `demandBasis=PROJECTED_PLANNING`;
`totalVerifiedNetDemand` always reports current demand separately from
`totalPlanDemand`. Validation rejects projected/demo proposals.

### Policy and allocation

For risk score r, remaining demand d, requirement q and approximate distance k:

```text
remainingDemandScore = clamp(100*d/q, 0, 100), or 0 when q=0
proximityScore       = clamp(100*(1-k/proximityScaleKm), 0, 100)
priorityScore        = 0.60*r + 0.25*remainingDemandScore + 0.15*proximityScore
```

The proximity scale defaults to 500 km. Distance uses Haversine with a spherical
Earth radius of 6,371 km: approximate great-circle kilometres, never driving
distance, journey duration or route feasibility. Displayed score components
round to two decimals; the heap orders by the unrounded weighted Decimal score,
then risk descending, remaining ratio descending, distance ascending, shelter ID
and centre ID. Distances are displayed to six decimals. Priority weights and the
20% fairness target are prototype policy assumptions without empirical validation.

The first pass targets `ceil(0.20 * initial eligible net demand)` for each
shelter. If supply cannot meet all targets, Hamilton largest-remainder budgets
apportion supply proportionally to those integer targets; equal remainders use
shelter ID ascending. Quotas are assigned with the same pair priority heap.
The second pass allocates the remaining stock by updated priority. Each transfer
is `min(source available, remaining demand, remaining phase quota)`, so a source
or destination/quota is exhausted each time. There is no loop per resource unit.
Generation tags invalidate old shelter priorities. Depleted-source entries are
discarded, and affected shelter candidates are refreshed. The heuristic has no
guaranteed global optimum. Fairness cannot guarantee target coverage when supply
is insufficient, and ID ties give some shelters zero under indivisible scarcity.

Optional server-owned configuration (an environment JSON value; never a body override):

```dotenv
ALLOCATION_CONFIG={"weights":{"risk":0.6,"demand":0.25,"proximity":0.15},"fairnessTargetRatio":0.2,"proximityScaleKm":500.0,"maxSnapshotAgeSeconds":900,"allowTrustedRiskSnapshots":false}
```

Weights must be finite, nonnegative, at most one, and sum to one within 1e-9.
The fairness ratio is 0..1 and proximity scale is positive. Policy objects are
frozen. Changing them requires a server configuration change.

### Reviewable output and backend adapter

`data` includes `recommendations`, `resourceSummaries`, `unfulfilledDemand`,
`unusedInventory`, `manualReview`, `warnings`, `algorithmVersion`, `generatedAt`,
`snapshotMetadata`, `planningOnly`, step/heap counters and the reused
`demandContext`. Balance arrays include all supplied rows, including zero and
ineligible rows, so conservation can be checked. Missing demand/supply stays
null; known subtotals and eligible totals are separate. Aggregate overflow is
explicitly held for review. Per-resource metrics never mix different units.
Coverage is allocated/total known plan demand (100% for zero demand), and
utilization is allocated/all known supplied available stock (0% for zero stock).
These denominators include ineligible rows; `eligibleSupply` and
`eligibleNetDemand` expose actionable subsets separately. If an active centre's
selected resource bucket is absent, total supply is unknown, with the missing
bucket listed. No known buckets are inferred for it.

Lines combine each centre/shelter/resource key, preserve fair-share and greedy
contributions plus individual chronological `steps`, and include initial/final
quantities, distance, first decision priority breakdown, versions and a calculated
explanation. Line final balances are global final balances for their source and
destination; step balances are the values immediately after that transfer.
Repeated initial source quantities across lines are metadata, not additive stock.

**Backend proposal boundary:** inspection of `origin/feature/backend` found
that HTTP creation accepts only `shelterId`, `collectionCentreId`, `resourceType`,
`quantity`, `priorityScore` and `explanation`. Extra AI-source/version metadata
is rejected. Its HTTP path records MANUAL source; trusted AI source is only
available through the internal `AllocationService.propose(..., source='AI')`
seam. A future Node adapter must authenticate/authorize, reload full snapshots,
validate source versions and incoming integrity, select allowed fields and use
that internal seam. No adapter or backend change is part of this phase.

Each backend proposal is capped at 1,000,000 units. Combined recommendation
lines can be larger and return `backendProposalPartCount`; split into bounded
proposals, revalidate them **together**, and recheck every part during approval.
Validate accepts proposed lines with IDs/resource, integer quantity 1..1,000,000,
`inventoryVersion` and `requirementVersion`; it sums duplicate and shared-source/
destination lines before testing stock and demand. Creating proposals reserves
nothing. Only Node's NGO-admin approval transaction may reserve stock and create
delivery work, with fresh requirement/stock/version and commitment checks.

### Reproducible request/response examples and checks

Generate a complete **fictional** batch body using the maintained fixture:

```powershell
& .\.venv\Scripts\python.exe -c "import json; from pathlib import Path; from datetime import datetime,timezone; from scripts.allocation_fixture import fixture_request; b=fixture_request(demo=True,now=datetime.now(timezone.utc)); Path('.tmp/allocation-request.json').write_text(json.dumps(b),encoding='utf-8')"
# Server running locally; default risk-snapshot trust is disabled, so this example requires review.
$allocationBody = Get-Content -LiteralPath .tmp/allocation-request.json -Raw
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8002/api/v1/allocation/batch -ContentType application/json -Body $allocationBody
```

For recommend replace `resourceTypes:["BLANKET"]` with `resourceType:"BLANKET"`.
For validate append, for example:

```json
{"proposedAllocations":[{"shelterId":"SH-000","collectionCentreId":"CC-000","resourceType":"BLANKET","quantity":30,"requirementVersion":1,"inventoryVersion":1}]}
```

That property is added to the complete batch body, not sent alone. The result
uses `valid`, `violations`, `warnings`, `snapshotMetadata`,
`checksSuppliedSnapshotOnly`, `requiresBackendRevalidation` and
`requiresNgoApproval`. Violations have a stable code and relevant entity IDs.

The isolated smoke script enables the trusted-snapshot test seam only in its
temporary application, labels all inputs as demo, and proves the positive
allocation path without claiming live weather or approval. It also tests the
disabled trust setting, stale snapshots, malformed JSON, duplicates and null
coordinates, using real HTTP sockets on port 8002.

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
& .\.venv\Scripts\python.exe -m scripts.smoke_allocation_http
& .\.venv\Scripts\python.exe -m scripts.benchmark_allocation
```

Run the HTTP scripts sequentially; an occupied port aborts without stopping an
existing listener. Benchmarks exclude fixture preparation and network, use a
warm-up plus 15 measured iterations per size, and write actual environment and
timings to `.tmp/phase05-benchmark.json`. The Phase 05 report gives the measured
results, all 20 required scenarios, 1,000 fixed-seed invariants, pseudocode,
complexity and a complete five-step allocation trace.

## Phase 06: immutable What-If simulation

Phase 06 compares up to five hypothetical scenarios against one frozen baseline.
It reuses the existing weather, risk, demand and allocation mathematics. Every
response is `simulationOnly=true` and `planningOnly=true`. Results cannot create
proposals, reserve stock, approve allocations or change deliveries. The complete
verification record is in [AI_PHASE06_REPORT.md](../docs/reports/ai-engine/AI_PHASE06_REPORT.md).

```mermaid
flowchart LR
    A[Validated tenant snapshot] --> B[Capture source weather once]
    B --> C[Calculate baseline once]
    C --> D[Immutable JSON bytes and content hashes]
    D --> E[Independent scenario copies]
    E --> F[Apply typed changes]
    F --> G[Reuse unaffected shelter calculations]
    G --> H[Recalculate affected risk and demand]
    H --> I[Existing fair-share and greedy allocation]
    I --> J[Conservation checks and comparisons]
```

### Simulation endpoints and request shape

| Method | Endpoint | Behavior |
|---|---|---|
| POST | `/api/v1/simulation/run` | One baseline plus one scenario |
| POST | `/api/v1/simulation/compare` | One baseline plus 1..5 scenarios |
| POST | `/api/v1/simulation/validate` | Check one scenario without weather fetch, risk, demand or allocation |
| GET | `/api/v1/simulation/config` | Types, server limits, objective names and configured planning capabilities |

The existing `success/message/data` envelope and safe errors are retained. Run
and validate accept `{ "baseline": <snapshot>, "scenario": <definition> }`.
Compare accepts `{ "baseline": <snapshot>, "scenarios": [<definitions>] }`
with optional `objective` and `objectiveResource` supplied together.

Baseline reuses the Phase 05 batch fields: organizationId, snapshotGeneratedAt,
shelters, collectionCentres, inventory, confirmedIncoming, resourceTypes,
forecastHours and plans. **demandMode is PROJECTED** for simulation; horizons
are 24 or 48 hours. Current verified quantities remain separate in the output.
Additional baseline fields are:

- `weatherMode`: `SNAPSHOT_ONLY` by default, or explicit `FETCH_ONCE`.
- `weatherSnapshots`: `[{"shelterId":"SH-000","weather":<WeatherData or null>}]`.
  Use the existing normalized weather schema and matching shelter coordinates.

SNAPSHOT_ONLY never makes a provider call. FETCH_ONCE uses the existing managed
weather service for omitted shelters once before calculating the baseline;
scenarios never fetch again. An explicit null snapshot stays missing. Existing
riskSnapshots may supply their weather context instead, but their numerical
scores are discarded and recalculated. Supplying both forms for the same shelter
is rejected as ambiguous. Supplied weather is a planning attestation, not proof
of provider availability or an authenticated operational input.

The frozen baseline stores source JSON, source weather, all baseline results
and full algorithm configuration as immutable bytes in a frozen dataclass.
Scenarios decode independent copies, preventing nested-model mutation leaks.
`snapshotVersion`, `weatherSnapshotVersion` and `configurationVersion` are SHA-256
content hashes. Every scenario retains those source identifiers and gets its own
`derivedSnapshotVersion`. Source entity versions remain unchanged for traceability;
hypothetical edits never increment a real inventory or requirement version.

### Supported scenario types and ordering

Each definition has `id`, `name`, `type` and `modifications`. A single-type
scenario has exactly one matching modification. COMBINED_SCENARIO has 2..20
compatible modifications. BASELINE is a reserved ID. All inputs are typed data;
arbitrary expressions and unknown operation fields are rejected.

| Type | Modification fields | Meaning |
|---|---|---|
| TEMPERATURE_CHANGE | temperatureDeltaCelsius; optional shelterIds | Shift selected/all frozen temperatures |
| ADDITIONAL_DONATION | centreId, resourceType, quantity | Hypothetical receipt into an existing source bucket |
| INVENTORY_REDUCTION | centreId, resourceType, quantity | Exclude available stock without touching reserved/in-transit/distributed |
| OCCUPANCY_CHANGE | shelterId and exactly one of newOccupancy, occupancyDelta, occupancyChangePercent; optional newVulnerablePopulation | Change projected occupancy |
| REQUIREMENT_CHANGE | shelterId, resourceType, newRequiredQuantity | Explicit hypothetical projected requirement |
| COLLECTION_CENTRE_UNAVAILABLE | centreId | Exclude the source from new recommendations, retaining existing commitments |
| DELIVERY_DELAY | allocationId, newExpectedArrivalAt | Delay one active incoming commitment with a known ETA |
| COMBINED_SCENARIO | Multiple operations above | Apply compatible changes to the same source baseline |

Canonical order is temperature, centre unavailability, additional receipt,
inventory reduction, occupancy, requirement, delivery delay. Duplicate or opposing
edits to the same stock bucket, repeated population/requirement/centre/shipment
edits, and overlapping temperature edits are rejected. Different-resource edits
are independent. Donation into a centre marked unavailable is allowed as a
physical-stock hypothesis, but that stock remains ineligible for recommendations.
An explicit zero inventory bucket must exist for a new receipt; no source version
or missing stock baseline is invented.

Temperature delta is finite and within +/-30 Celsius by default. It shifts
current air/apparent values and forecast minimum/maximum/mean air and minimum
apparent temperature equally. This is a stated scenario assumption, not a new
wind-chill model. Uniform shifts preserve temperature drop, wind, precipitation,
coverage and timestamps; null measurements stay null. Modified temperatures
must stay within -150..100 Celsius. Source provenance, stale/synthetic flags and
the frozen source-weather hash are preserved.

Occupancy percentage/delta starts from baseline projected occupancy (verified
occupancy if no projection exists). Integer population uses Decimal HALF_UP;
for example 100 + 30% = 130, and 2 + 25% = 3. Known vulnerability proportions
scale from the verified profile using exact ceiling, capped at the new population.
An explicit vulnerability count must fit the new population. Unknown vulnerability
stays unknown; a zero-to-positive population needs explicit vulnerability evidence
or manual review.

Per-person demand uses **only explicit server-owned Phase 04 policy**. Occupancy
decreases do not silently reduce verified requirements: projected policy need
retains the current verified floor. REQUIREMENT_CHANGE is an explicit hypothetical
future override; its planning source is HYPOTHETICAL_SIMULATION and its
authorizationReference is the non-authorizing marker SIMULATION_ONLY. The reused
Phase 04 row calls explicit future updates AUTHORIZED_UPDATE; this marker does
not establish real authorization. Current verified fields stay unchanged.

Additional donations are assumed received at the collection centre only. Pending
real donations are never imported or credited. Inventory reduction returns an
adjustment ledger satisfying `sourceReceived + hypotheticalReceived =
simulatedAccountedReceived + unavailableQuantity`. The allocator sees only the
remaining accounted stock. Existing reserved/in-transit/distributed categories
are preserved. No shelter receipt is simulated by allocating a recommendation.

Delivery delay requires a later ETA than the known baseline ETA. Phase 04 credits
future incoming only inside the inclusive snapshot-time to horizon-end interval.
A 12-hour arrival delayed to 36 hours loses 24-hour coverage but remains eligible
at 48 hours. Current commitments are retained once per allocation. Node still
owns authoritative linked-delivery integrity and must filter terminal/orphaned/
reassigned/inconsistent records before supplying a baseline.

### Pipeline, metrics and comparison semantics

Baseline uses current-state risk, Phase 04 projected demand, then a separate
hypothetical planning risk for ranking, followed by Phase 05 allocation. The
planning risk uses projected occupancy/vulnerability, projected requirements,
unchanged shelter stock and horizon-eligible incoming. It is explicitly
`riskBasis=HYPOTHETICAL_BEFORE_ALLOCATION`; current-state assessments are retained
separately. Weather buffers are calculated once by Phase 04 from the current-state
weather context before planning risk. There is no circular demand/risk feedback.
Recommendations never feed back into shelter stock or reduce risk.

Stock-only and centre-unavailability changes reuse all frozen shelter risk/demand
calculations. Temperature, occupancy, requirements and delays recalculate only
affected shelters. `recalculatedShelterIds` and `reusedShelterIds` expose this.
Every scenario still independently reruns source allocation and both conservation
checks. The existing allocation endpoints retain their operational eligibility
rules. Only this internal, always-planning simulation path permits complete
synthetic-weather scores, retaining provisional/manual-review/source flags.
No ALLOCATION_CONFIG trusted-snapshot override is needed for demonstrations.

Run returns baseline, scenario, comparison, definition, source/configuration
versions, generatedAt, simulationId, warnings and assumptions. Compare returns
baseline and scenario outcomes with status COMPLETED, PARTIAL or INVALID, their
results/comparisons/issues, optional conditional preference and a partial flag.
Structural errors and global limit violations use safe 400/422 envelopes. Invalid
single scenarios return 422; validate returns `valid=false` with reasons. In a
comparison, an invalid semantic scenario has no result and does not discard valid
siblings. Missing/partial weather retains known demand/stock quantities and null
risk, with explicit manual review. COMPLETED means calculation completeness,
never operational feasibility or approval. All 24/48-hour planning outputs still
require manual review under the existing planning rules.

Per-resource before/after/delta metrics include supplied and eligible inventory,
verified current and projected requirements, physical/net shortage, recommended
allocation, remaining demand, unused/eligible-unused stock, demand coverage,
utilization, critical/high/unscored counts, maximum risk, unmet/manual-review IDs,
fair-share achievement, and minimum/critical shelter coverage. Critical/high risk
counts repeat the same active planning cohort as context per resource; never sum
them across resources. Unknown aggregate values stay null. Maximum risk is null
if any active shelter is unscored. Empty demand coverage is 100%; zero-stock
utilization is 0%. Coverage changes use **percentage points**. The shelter-level
comparison and allocationChanges refer to hypothetical recommendations, not
completed deliveries or dynamic delivery reassignment.

Optional objectives are MINIMIZE_UNMET_DEMAND,
IMPROVE_CRITICAL_SHELTER_COVERAGE and IMPROVE_MINIMUM_SHELTER_COVERAGE. Choose
one resource; unlike units are never added. Only complete calculated scenarios
are ranked. Equal objective values use scenario ID ascending. Critical-coverage
ranking fixes the baseline active critical cohort, while displayed scenario
critical coverage uses that scenario's cohort. The response discloses changed
demand/cohorts, feasibility assumptions and manual-review trade-offs. A preference
is conditional among the supplied scenarios, not a universally best scenario or
a guarantee of improvement over the baseline.

Calculation time is anchored to snapshotGeneratedAt. Historical baselines can
be replayed with original weather/timestamps, but sourceSnapshotStaleAtExecution
and weatherStaleAtExecutionShelterIds expose current-age concerns. They are not
redated or claimed current. Explicitly stale/incomplete weather at the reference
time remains partial and cannot silently become fresh allocation evidence.
Simulation-only weather capture permits the configured small clock skew (30s
by default) after the input read without changing its timestamps. Greater timing
disagreement remains partial; operational allocation retains its strict checks.

### Frontend fixtures and local PowerShell checks

See [examples/simulation/README.md](examples/simulation/README.md). Eight JSON
files include a three-shelter/two-centre/two-resource limited-stock baseline,
five-scenario comparison, standalone donation/cold/population/delay/centre requests,
and an invalid reduction for validation. Every entity is demo-labelled and source
weather is SYNTHETIC_FIXTURE. These do not need live weather, AWS or DynamoDB.

```powershell
Set-Location .\ai-engine
# Optional explicit one-blanket-per-person policy for the population demonstration:
$env:DEMAND_CONFIG='{"policies":[{"resourceType":"BLANKET","perPerson":1.0}]}'
& .\.venv\Scripts\python.exe -m app
# In a second terminal:
$simulationBody = Get-Content -LiteralPath examples/simulation/compare-five-scenarios.json -Raw
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8002/api/v1/simulation/compare -ContentType application/json -Body $simulationBody
$simulationBody = Get-Content -LiteralPath examples/simulation/run-additional-donation.json -Raw
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8002/api/v1/simulation/run -ContentType application/json -Body $simulationBody
```

Without the explicit resource policy, population changes retain current verified
requirements and emit a limitation rather than invent a per-person rate. Snapshot
timestamps are captured in the files; regenerating them creates a new explicitly
synthetic source snapshot:

```powershell
& .\.venv\Scripts\python.exe -m scripts.simulation_fixture
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
& .\.venv\Scripts\python.exe -m scripts.smoke_allocation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_simulation_http
& .\.venv\Scripts\python.exe -m scripts.benchmark_simulation
```

HTTP scripts bind real temporary sockets on 8002 and run sequentially; an occupied
port aborts without stopping its owner. Benchmarking includes service orchestration
and JSON serialization, with one warm-up and seven measurements for single and
five-scenario requests at three sizes; parsing/setup/network are excluded. Exact
results and environment are recorded in the Phase 06 report and local
`.tmp/phase06-benchmark.json`.

Default bounds: 25 shelters, 25 centres (server-configurable up to 50), five
scenarios and 20 modifications each. The compute budget is
`shelters * centres * selectedResources * (scenarios + 1) <= 45000`; inventory
and incoming retain the Phase 05 caps. Server-owned SIMULATION_CONFIG may lower
these limits. CPU calculations run in-process; production concurrency/load
testing and authenticated Node integration remain future work. Frontend
integration must go through the authenticated Node boundary. Never submit these
planning-only lines to proposal/approval APIs. No backend/frontend implementation,
dynamic delivery reassignment, Bedrock or deployment is included.

Phase 06 verification: **2,192 tests passed** (all 1,579 prior cases plus 613 new
cases), **98.50%** combined statement/branch coverage, **132 real localhost HTTP
checks**, and clean Ruff/mypy/dependency checks. The report records all 20 required
mathematical scenarios, 500 new randomized invariant cases, source preservation,
frontend fixture checks and measured single/five-scenario performance.

## Phase 07: dynamic resource reallocation recommendations

Phase 07 reviews an existing delivery's **whole bundle** against current shelter
requirements. It supports `PENDING`, `CLAIMED`, `PICKED_UP` and `IN_TRANSIT`;
completed/cancelled/returned deliveries are excluded and `FAILED` needs the
backend's physical return workflow. It never changes a delivery or inventory.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /api/v1/reallocation/recommend | Review one delivery and rank complete-bundle alternatives |
| POST | /api/v1/reallocation/batch | Up to 25 deliveries, ID order, shared temporary commitment ledger |
| POST | /api/v1/reallocation/validate | Validate an explicit backend-shaped proposal against the supplied snapshot |
| POST | /api/v1/reallocation/simulate | Validate and compare a hypothetical commitment shift |
| GET | /api/v1/reallocation/config | Server policy, limits, algorithm and backend compatibility metadata |

Requests use `snapshot` plus `deliveryId` (or `deliveryIds` for batch).
Validate/simulate add `proposedReassignment`. Full request bodies, Swagger steps
and PowerShell examples are in [examples/reallocation/README.md](examples/reallocation/README.md).
Source work must include linked allocations/deliveries, authoritative versions,
explicit resource requirements and `commitmentSnapshotComplete=true`. Missing
completeness is unknown incoming, never zero incoming. Cached risk numbers are
not trusted: existing risk/demand calculations are reused against frozen inputs.

For each resource, net need is `max(0, required - available - other commitments)`.
The reviewed allocation is excluded exactly once. If the original still needs
the whole bundle, keep it or reconfirm a changed requirement revision. If it
needs only part, report a manual trade-off without selecting a destination or
splitting. If its need is zero, rank same-organization active shelters with room
for the entire quantity. Unknown requirements, versions or risk require review.

Priority is `0.50*risk + 0.30*demandRatioScore + 0.20*proximity`, all components
on 0..100. Demand ratio uses net need / current requirement. Proximity decreases
linearly to zero at 500 km. Ties use raw priority, risk, demand ratio, distance,
then shelter ID. These prototype weights are server-owned (`REALLOCATION_CONFIG`).

Distance uses a fresh supplied delivery fix, then a collection centre only before
pickup, then an explicitly labelled approximate reference. An in-transit delivery
without a usable origin has null distance and zero proximity for every candidate;
weights stay unchanged. Haversine gives straight-line distance, not road travel time.

Batch recommendations shift commitments on a temporary ledger so competing
deliveries cannot each consume the same demand. Simulation preserves warehouse
inventory, pickup, custody, delivery state and total resource commitments. Changes
to risk describe hypothetical commitments, not physical receipt or improved warmth.

Every response is advisory and requires NGO_ADMIN approval. `valid=true` means
snapshot feasibility; `grantsExecutionPermission` remains false. The optional
`proposedReassignment` has exactly the backend's six fields: `version`,
`destinationRevision`, `allocationVersion`, `shelterId`, `requirementVersion`,
`reason`. Node must reload authoritative data and enforce its existing guards and
transaction. The service never submits this payload. Same-shelter reconfirmation
uses that same contract. Synthetic sources require `demonstrationOnly=true` and
produce planning-only results evaluated at their historical capture time.

Phase 07 verification: **2,802 tests passed**, including all 2,192 previous tests
and 610 new cases (500 fixed-seed invariant cases); **97.46%** combined coverage;
**160 real localhost HTTP checks**; eight additional generated-example checks;
Ruff, strict mypy and dependency checks passed. Median full-service timings were
34.99 ms for one delivery across 25 shelters and 151.57 ms for a 25-delivery batch,
including JSON serialization and excluding request parsing/network.

See [AI_PHASE07_REPORT.md](../docs/reports/ai-engine/AI_PHASE07_REPORT.md) for all twenty scenario results,
the backend contract inspection, exact commands, performance bounds and limitations.
Backend integration, frontend integration and deployment remain future work.

## Phase 08: grounded explanations and NGO assistant

Phase 08 adds a provider architecture over existing deterministic calculation
results. Bedrock selects evidence and advisory review templates through Converse;
application code renders concise English (`en`), Hindi (`hi`) or Roman-script
Hindi (`hinglish`). Critical quantities and identifiers never come from generated
prose. The deterministic fallback uses the same evidence and language templates.
This intentionally supports evidence selection and ordering rather than unrestricted
free-text generation. Automated validation does not guarantee semantic correctness.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /api/v1/ai/explain/risk | Risk, classification, component contributions and weather quality |
| POST | /api/v1/ai/explain/demand | Current shortage, incoming commitments and projected demand |
| POST | /api/v1/ai/explain/allocation | Proposed quantities, priority, fair-share and unmet need |
| POST | /api/v1/ai/explain/simulation | Hypothetical before/after coverage and resource changes |
| POST | /api/v1/ai/explain/reallocation | Whole bundles, original/alternative destination and approval |
| POST | /api/v1/ai/action-plan | Prioritized advisory review items from supplied calculations |
| POST | /api/v1/ai/assistant | Stateless questions grounded in validated context |
| GET | /api/v1/ai/capabilities | Implemented features, enabled/configured providers, fallback and verification |

An explanation request is `{ "context": { "organizationId": "...", ... },
"language": "en" }`. Context accepts typed existing `risks`, `demands`, `allocation`,
`simulation`, `reallocation` outputs and optional weather snapshots linked to
authorized calculation subjects. All nested organization IDs must match. Raw
database records and extra fields are rejected. Synthetic examples explicitly
set `context.synthetic=true`; weather/demo source flags are retained.

The assistant adds a nonempty `question` and optional bounded `history`. Raw
questions/history are not sent to Bedrock or treated as evidence. A local intent
router selects the relevant calculation category and explicit subjects/resources.
Unsupported questions and new calculations request structured engine inputs;
the assistant does not calculate new inventory, scores or hypothetical donations.
History is accepted for client compatibility, not used as authoritative memory.
Use identifiers for precise subject questions. Supported intents are deliberately
limited; this is not an unrestricted general-purpose chatbot.

The context builder whitelists metrics, quantities, classifications, units,
timestamps and source paths. It excludes names, coordinates, addresses, free-text
engine explanations, credentials and personal donor/volunteer/medical data.
Whole evidence rows are deterministically omitted to fit the context byte limit;
values are never shortened or rounded. Omission counts, uncertainty, stale weather,
projections, synthetic data and original approval requirements remain explicit.

The provider returns a strict Pydantic explanation plan containing existing
evidence IDs and allowed advisory action codes. Unknown IDs, arbitrary text,
numerical claims, extra fields, duplicate JSON keys, tool blocks and operational
commands are rejected. Responses include `summary`, `keyFindings`,
`recommendations`, `warnings`, `assumptions`, `evidenceReferences`, exact `facts`,
`requiresHumanApproval`, `language`, provider/mode, actual reported token usage
when available, provenance and `generatedAt`. No response authorizes execution.

`generationMode=BEDROCK` means a validated provider plan was used;
`DETERMINISTIC_FALLBACK` means controlled local templates were used. Mocked
execution is separately labelled `providerExecution=MOCKED`. Disabled Bedrock,
missing credentials, denied access, timeout, throttling, unavailable models and
invalid output use safe fallback reasons. Set `AI_FALLBACK_ENABLED=false` to get
a safe 503 when generation cannot be provided. Live AWS status is unverified.

The synchronous SDK runs in a bounded worker pool. Timed-out/cancelled callers
retain a concurrency slot until their SDK worker actually finishes. There is
one logical Converse operation per explanation; configured SDK retries remain
bounded. No background model calls, automatic model discovery or fake monetary
cost estimates are performed. Token counts are returned only if the provider
actually reports a valid usage block.

Configuration is in [.env.example](.env.example). Defaults include disabled
Bedrock, no model, 500 output tokens, temperature 0.2, 15s timeout, one retry,
three concurrent workers, 12,000 UTF-8 context bytes, 524,288 request bytes,
six history entries and a 2,000-character question limit. Enabled Bedrock requires
an explicit model or compatible inference profile ID. No credentials, resources,
subscriptions or model activation were created during this phase.

Future AWS use requires an authorized standard credential-provider-chain identity,
verified Converse/model/region compatibility and narrowly scoped
`bedrock:InvokeModel` permissions. Inference profiles can require permissions on
the profile and the underlying models in their destination regions. No model is
chosen by default. Read the [AWS Converse reference](https://docs.aws.amazon.com/boto3/latest/reference/services/bedrock-runtime/client/converse.html)
and [inference profile prerequisites](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html)
before future configuration. This phase makes no live inference calls.

Production integration must remain behind authenticated Node authorization and
an authenticated service-to-service boundary. CORS is not authentication. Node
must authorize each organization/resource, prepare whitelisted calculation outputs,
call the loopback/internal service, validate its response and return advisory text.
The AI never receives browser credentials, accesses DynamoDB, approves allocations
or claims/reassigns deliveries. Do not expose these routes as public inference APIs.

See [examples/generative-ai/README.md](examples/generative-ai/README.md) for nine
Swagger-ready synthetic requests and [AI_PHASE08_REPORT.md](../docs/reports/ai-engine/AI_PHASE08_REPORT.md)
for all mandatory scenario results, verification evidence and limitations.

Phase 08 verification: **2,927 tests passed**, preserving all 2,802 previous
cases and adding 125; **97.22%** combined statement/branch coverage;
**220 real localhost HTTP checks**; all nine saved examples passed separately.
Ruff, strict mypy (84 source files) and dependency checks passed. Bedrock success
and failure verification was mocked; no live AWS inference was performed.

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe -m scripts.smoke_generative_ai_http
```

The HTTP script manages port 8002; stop a separate development server first.
It tests disabled fallback and explicitly mocked Bedrock success/access-denied/
invalid-output modes. It does not test live AWS. Full prior smoke commands remain
in the Phase 07 report.
