# AI Engine Phase 02 — Weather Intelligence and Forecast Integration

Completed and verified on 2026-12-18 using Windows PowerShell, Python 3.13.14 and
the existing `ai-engine/.venv`. Branch: `feature/ai-engine`.

## Scope and files

All writes were confined to `ai-engine/`. The existing virtual environment and
Phase 01 report were preserved. Backend, frontend, infrastructure, unrelated
untracked files and `.sam-local` permissions were not modified. No commit, push,
merge, branch switch, deployment, DynamoDB access or AWS resource creation occurred.
No dependencies were added or upgraded; the existing 44-package lock is retained.

Created:

| File | Purpose |
| --- | --- |
| app/core/weather_errors.py | Stable safe weather error codes/messages |
| app/schemas/weather.py | Inputs, provider validation, camelCase output and coverage |
| app/integrations/open_meteo.py | Fixed-provider async transport, units and retries |
| app/services/weather_cache.py | Bounded process-local TTL/LRU snapshot cache |
| app/services/weather_service.py | Shared refresh tasks, stale fallback and ordered batches |
| app/utils/clock.py | Injectable aware UTC and monotonic clocks |
| app/utils/weather_analysis.py | Future-window calculations and missing-data accounting |
| app/api/routes/weather.py | Three dependency-injected weather endpoints |
| scripts/weather_fixture.py | Explicitly synthetic deterministic fixture/clock |
| scripts/smoke_weather_live.py | Separately runnable real provider verification |
| tests/test_weather.py | 122 new offline test cases |
| AI_PHASE02_REPORT.md | This report |

Updated:

| File | Change |
| --- | --- |
| app/main.py | Managed HTTPX lifespan, service injection, routes, error handler, POST CORS |
| app/core/config.py | Weather settings and cross-field cache validation |
| app/core/exceptions.py | Weather errors in the existing safe envelope |
| app/api/routes/health.py | Accurate implemented/configured/provider capability state |
| app/schemas/health.py | Explicit weatherProviderStatus |
| .env.example | All weather defaults, disabled by default |
| tests/test_app.py | Retained regression cases; updated readiness/OpenAPI expectations |
| scripts/smoke_http.py | Weather-disabled and explicitly synthetic HTTP smoke modes |
| README.md | Architecture, APIs, units, calculations, cache, integration and commands |

Local ignored artifacts include coverage/caches and `.tmp/live-delhi-24.json` /
`.tmp/live-jaipur-48.json`. They contain the actual final optional live responses,
not test fixtures. Dependency versions remain those in requirements.lock and the
Phase 01 report: FastAPI 0.168.3, HTTPX 0.29.0, Pydantic 2.14.4, Uvicorn 0.58.0,
pydantic-settings 2.16.4, NumPy 2.5.5 and boto3 1.45.3.

## Implemented APIs and provider

| Endpoint | Input and behavior |
| --- | --- |
| GET /api/v1/weather/current | Required finite latitude/longitude; validated current weather |
| GET /api/v1/weather/forecast | Coordinates plus hours=24 or 48, default 24 |
| POST /api/v1/weather/batch | 1..25 unique shelter IDs with coordinates and 24/48-hour window |

The existing `/`, `/api/v1/health`, `/api/v1/ready`, local `/docs`, `/redoc` and
`/openapi.json` remain available. Health JSON is unchanged. OpenAPI now advertises
the three weather routes too. Disabled operations return 503 WEATHER_DISABLED.

Weather data attribution: [Open-Meteo](https://open-meteo.com/).
The adapter follows the [official Forecast API documentation](https://open-meteo.com/en/docs).
Its endpoint is fixed to `https://api.open-meteo.com/v1/forecast`; caller-supplied
URLs, redirects and environment proxy inheritance are not supported.

A single asynchronous HTTPX connection pool is created only when weather is
enabled and is reused until shutdown. Client construction requires no network
or credentials. Pending refresh tasks are cancelled before the pool closes.
Routes receive the service through FastAPI dependency injection. Tests supply
MockTransport and clocks; provider fetching is separate from pure calculations.

Current variables include temperature, apparent temperature, humidity, wind,
precipitation and weather code. Hourly variables add precipitation probability
and snowfall. Requested and returned units are validated. Unix timestamps are
converted to aware UTC datetimes. Requested coordinates and provider grid-cell
coordinates are represented separately.

## Calculations, windows and missing data

Outputs include current/apparent temperature; forecast minimum, maximum and mean
temperature; minimum apparent temperature; maximum wind; mean humidity; total
precipitation; maximum precipitation probability; total snowfall; first coldest
timestamp; and `max(0, currentTemperature - minimumTemperature)` temperature drop.

Forecasts use the next complete UTC hour as windowStart, or the current hour when
exactly aligned, with windowEnd 24/48 hours later. For example, 10:30 UTC uses
11:00 UTC onward. Instantaneous statistics use [start, end). Hourly precipitation,
snowfall and probability use endpoints (start, end], matching complete preceding
hour intervals. No past temperature or partially past accumulation is included,
and no hourly amount is prorated. Requests fetch duration plus two alignment/end
points and enough additional points for the configured maximum stale age.

Units are Celsius, km/h, precipitation mm, humidity/probability percent and
snowfall **cm**. Snowfall is not silently represented as precipitation mm.
Current precipitation's interval is recorded separately from hourly totals.

Each metric requires its entire expected series to produce an aggregate. Missing
or null values make that metric's summary null, while other complete metrics
remain available. Coverage records expected/present hours, missing timestamps and
per-metric valid/missing counts under camelCase keys. No measurement is replaced
with zero. Zero and negative temperatures are handled explicitly. No future
temperature or wholly absent current data yields INSUFFICIENT_FORECAST_DATA.

Provider validation rejects missing fields, unexpected units, non-finite/out-of-
range measurements, mismatched arrays, oversized series, invalid timestamps,
duplicate/unordered hours and non-hour-aligned times. Gaps are reported as missing
coverage rather than filled in. Unknown provider metadata is ignored; public
request schemas reject unknown fields.

## Cache, resilience and readiness

The process-local LRU cache has a default maximum of 500 snapshots. Exact keys
include coordinates, current/forecast operation, duration and measurement options.
Current TTL is 600 seconds, forecast TTL 1800, maximum absolute fallback age 7200.
The clock uses monotonic time for expiration and aware UTC for analysis/metadata.
The TTLs cannot exceed the maximum stale age. Expiration and LRU eviction are
bounded; malformed or unusable provider responses are never inserted.

Snapshots are cached, not calculated summaries. Every reuse analyzes the window
again as time advances. Identical simultaneous misses share one cancellation-safe
task. Distinct in-flight keys are capped too. A process-wide semaphore defaults
to five provider calls, including requests from separate batches. Batch results
retain input IDs/order and per-item errors; successful locations survive failures.
HTTP 200 means a batch was processed; callers must inspect each result even if
every location failed. Global disabled integration returns a single 503 envelope.

The total request deadline defaults to eight seconds and includes queueing,
network calls, at most two retries, exponential backoff and jitter. Transient
connection/timeouts and HTTP 408/425/429/500/502/503/504 are retried. Retry-After
seconds/dates are respected within that deadline. Requests do not retry early
when the requested delay cannot fit. Permanent errors, redirects and malformed
successful responses are not retried.

After refresh failure, only eligible usable snapshots may be returned, marked
isCached/isStale with fallbackReason and their original timestamps/age. There is
no automatic fixture or fabricated live-data fallback. Current observation age
is also bounded. Newly fetched but old observations can be marked stale even
before the cache TTL expires; cache age and observation age are separate.

Stable safe errors: WEATHER_DISABLED (503), WEATHER_PROVIDER_UNAVAILABLE (503),
WEATHER_TIMEOUT (504), WEATHER_RATE_LIMITED (503), INVALID_WEATHER_RESPONSE (502)
and INSUFFICIENT_FORECAST_DATA (502). Public errors preserve correlation IDs and
permitted CORS headers without including provider bodies or exception details.

Readiness remains foundation-scoped without startup network checks. Weather is
implemented and configured according to its flag, but operational only after a
recent valid real-provider response. weatherProviderStatus distinguishes disabled,
unchecked, available, unavailable and synthetic. Other future AI features remain
unimplemented. Synthetic responses are explicitly labelled source=SYNTHETIC_FIXTURE
and isSynthetic=true and never claim real provider operational status.

## Backend compatibility findings

Read-only `git show` inspection used `origin/feature/backend` at
`71f3eb3fddc3e1029025e7c79f0ce449cfa7751a`: models/entities.ts,
services/management-calculations.ts and integrations/frontend-dto.ts.

- Shelter IDs use the same ASCII 1..128 identifier contract as weather shelterId.
- Node's lat/lng map to latitude/longitude. Requested shelter coordinates remain
  unchanged in output; provider grid coordinates are separate metadata.
- Existing Shelter.temp is Celsius metadata and risk uses Critical/High/Moderate/Low.
  Weather responses do not update temp or calculate/relabel risk.
- Existing resource types, occupancy rules and shortage/incoming calculations are
  unchanged. The weather service has no inventory, allocation or persistence path.
- Node must authorize the shelter/tenant, split requests into batches of at most
  25, unwrap the standard envelope and retain per-location errors, units, source,
  timestamps, coverage and freshness. Missing data must not become zero.
- A future risk input can adapt currentTemperature, observedAt and source into
  the existing WeatherObservation contract after validating its bounds/freshness.
  Node continues to own authentication, RBAC, persistence, transactions and audits.

## Final verification results

All checks used the retained `.venv` interpreter, not a global Python installation.

| Check | Final observed result |
| --- | --- |
| Existing regression cases | **96 passed**; none removed |
| New weather/configuration cases | **122 passed** |
| python -m pytest -v | **218 passed**, 0 failed, 0 skipped |
| python -m pytest --cov=app --cov-report=term-missing | **218 passed**, **97.59%** combined statement/branch coverage |
| python -m ruff check . | **Passed**, all checks passed |
| python -m mypy app | **Passed**, no issues in 29 source files |
| python -m pip check | **Passed**, no broken requirements |
| Local HTTP smoke, weather disabled | **26 passed** on 127.0.0.1:8002, zero external calls |
| Local HTTP smoke, explicit synthetic weather | **26 passed** on 127.0.0.1:8002, zero external calls |
| Optional real Open-Meteo, Delhi current + 24h | **Passed** |
| Optional real Open-Meteo, Jaipur current + 48h | **Passed** |

No final checks failed, were skipped or were blocked. Standard tests use mocked
HTTP and deterministic clocks and do not require internet. Regression expectations
for weather implementation and the expanded OpenAPI were updated while retaining
all original cases. Coverage includes 1013 statements and 190 branches, with 18
uncovered statements; the standalone launcher and some defensive branches remain
uncovered by pytest. Coverage still exceeds the configured 90% threshold.

Intermediate formatting/type checks found duplicate configuration declarations
and style issues; these were corrected before the final passing checks. Warnings
remain treated as errors. Both HTTP modes started and closed temporary Uvicorn
listeners sequentially. No existing listener was stopped and port 8001 was unused.

## Actual live provider evidence

Latest optional runs fetched real current and forecast payloads without fixtures,
retries or stale fallback. Both returned source=OPEN_METEO, isSynthetic=false,
isCached=false, isStale=false and complete coverage for every requested metric.

| Observed field | Delhi | Jaipur |
| --- | --- | --- |
| Requested coordinates | 28.6139, 77.2090 | 26.9124, 75.7873 |
| Fetch time UTC | 2026-12-18 04:45:56.959904 | 2026-12-18 04:45:58.732619 |
| Current observation UTC | 2026-12-18 04:45:00 | 2026-12-18 04:45:00 |
| Forecast duration/coverage | 24 / 24 hours | 48 / 48 hours |
| Window UTC | Dec 18 05:00 to Dec 19 05:00 | Dec 18 05:00 to Dec 20 05:00 |
| Current temperature | 13.6 °C | 17.7 °C |
| Forecast min/max | 9.0 / 18.5 °C | 11.4 / 23.9 °C |
| Temperature drop | 4.6 °C | approximately 6.3 °C |

Values are observations from those requests, not promises about future weather.
An earlier verification at approximately 04:42 UTC correctly marked the then
04:30 observations stale under the ten-minute freshness policy. After the
provider's 04:45 update, the final checks correctly returned fresh observations.
The raw local artifacts retain full units, source metadata and coverage counts.

## Exact PowerShell startup and verification

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
$env:WEATHER_ENABLED = 'true'
& .\.venv\Scripts\python.exe -m app
```

Defaults remain loopback port 8002, backend URL http://127.0.0.1:5000 and AWS region
ap-south-1. Omit the environment override to retain disabled-by-default weather.
Optional activation is `.\.venv\Scripts\Activate.ps1`; activation or execution
policy changes are unnecessary when using the interpreter path directly.

Run the following from ai-engine in another terminal, with port 8002 free for
local smoke (stop only your own development server first):

```powershell
& .\.venv\Scripts\python.exe -m pytest -v
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe scripts/smoke_http.py
& .\.venv\Scripts\python.exe scripts/smoke_http.py --weather-fixture
# Optional: real network/provider checks, separate from the normal test suite
& .\.venv\Scripts\python.exe scripts/smoke_weather_live.py --hours 24 --output .tmp/live-delhi-24.json
& .\.venv\Scripts\python.exe scripts/smoke_weather_live.py `
  --latitude 26.9124 --longitude 75.7873 --hours 48 --output .tmp/live-jaipur-48.json
```

HTTP smoke leaves an occupied listener untouched; `--port 0` is an explicit
ephemeral fallback. Live script exit codes distinguish passed (0), invalid or
insufficient provider data (1), and connectivity/rate-limit/timeout blockage (2).

## Remaining limitations

No functional Phase 02 blocker remains. Cache and concurrency bounds are per
process, with no distributed cache or cross-worker/global quota management.
Weather routes have no service authentication and must stay on loopback or behind
an independently secured internal boundary. Production deployment, load testing,
Node end-to-end wiring and real provider outage testing were not performed;
failure behavior was tested with deterministic mocks.

Forecasts start at complete future hours rather than interpolating a window from
the current minute. Incomplete series deliberately suppress the affected aggregate.
The conservative current TTL can label observations older than ten minutes stale.
Provider data/resolution and live conditions may vary; availability is not guaranteed.

Shelter risk scoring, demand estimation, resource allocation, What-If simulation,
Bedrock inference, DynamoDB writes and AWS deployment remain unimplemented as
required. This work stops at AI Phase 02.
