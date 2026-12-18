# WarmGrid AI Engine — AI Phase 01

FastAPI foundation for a stateless recommendation service. This phase provides
health/readiness, validated configuration, safe logging/errors and reusable
backend-compatible data contracts. Weather, risk scoring, demand estimation,
allocation algorithms, simulations and Bedrock inference are **not implemented**.

The service binds to **127.0.0.1:8002** by default. Backend Express remains on
5000 and DynamoDB Local on 8001; this service does not connect to either at startup.

## Architecture and boundaries

```text
Browser -> Node backend: authentication, authorization and trusted tenant context
                         |
                         +-> future AI request using a validated read-only snapshot
                         |        |
                         |        +-> stateless advisory result (future phase)
                         |
                         +-> authoritative validation, approval and transactions
```

Node owns database persistence, inventory conservation/reservations, allocation
approval, delivery/custody management and business audit logging. The AI engine
has no DynamoDB writer, repository, AWS client, weather client or backend client.
Installed boto3/httpx/NumPy are dependencies for later phases, not active features.
No algorithm endpoint is exposed. Future recommendation routes require an agreed
backend-to-backend authentication boundary before implementation or exposure.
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
The final tested versions/results are recorded in AI_PHASE01_REPORT.md.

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
| WEATHER_ENABLED | false | Configuration intent only; weather remains unimplemented |
| CORS_ORIGINS | [] | Up to 20 exact origins; JSON array or comma-separated values |

The project-local .env is loaded independently of the caller's working directory;
environment variables take precedence. Unrelated .env keys are ignored rather
than printed. Invalid startup configuration reports field names without values.
No credentials are required or checked into examples. Keep private .env files local.

Backend-to-backend calls normally omit Origin and need no CORS configuration.
If explicitly needed locally, set CORS_ORIGINS to `["http://localhost:5173"]`.
Wildcards, credential-bearing origins, paths, queries and fragments are rejected.
Requests from disallowed origins return a safe 403 envelope. Allowed preflight is
GET only; invalid method/header preflight returns a 400 envelope. Credentials are
disabled. Request IDs are exposed to permitted browser origins.

## Implemented APIs

| Method/path | Behavior |
| --- | --- |
| GET / | Health alias |
| GET /api/v1/health | Process liveness; no downstream calls |
| GET /api/v1/ready | Foundation readiness and honest capability state |
| GET /docs | Swagger UI in development/test only |
| GET /redoc | ReDoc in development/test only |
| GET /openapi.json | OpenAPI in development/test only |

```json
{"success":true,"message":"WarmGrid AI Engine is running","data":{"service":"warmgrid-ai-engine","status":"healthy","version":"1.0.0"}}
```

Readiness uses scope=foundation and dependenciesChecked=false. HTTP foundation
and shared contracts are operational; weather, Bedrock, risk, demand, allocation
and simulation all report implemented=false and operational=false. Enabling a
future integration flag reports configured=true without making it operational.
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

Future phases may add weather adapters, risk/demand methods, allocation advice,
what-if simulation and explainable/Bedrock support behind authenticated internal
contracts. None is operational now. Cloud/IAM deployment, real provider access,
service authentication for future business endpoints and production load testing
remain outside AI Phase 01.
