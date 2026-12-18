# AI Engine Phase 01 implementation report

Verified on 2026-12-18, Windows PowerShell, Python 3.13.14, using the existing
`ai-engine/.venv`. Branch remained `feature/ai-engine` throughout.

## Result and scope

Implemented the stateless FastAPI foundation, shared validation contracts and
local development tooling. All application changes are inside `ai-engine/`.
The existing virtual environment was retained and dependencies installed there.
No backend, frontend, infrastructure, root ignore rules or folder permissions
were changed. No branch checkout, commit, push, merge, deployment or AWS resource
creation was performed.

## Files created

```text
ai-engine/
  .env.example
  .gitignore
  pyproject.toml
  requirements.txt
  requirements-dev.txt
  requirements.lock
  README.md
  AI_PHASE01_REPORT.md
  app/
    __init__.py
    __main__.py
    main.py
    api/__init__.py
    api/routes/__init__.py
    api/routes/health.py
    core/__init__.py
    core/config.py
    core/exceptions.py
    core/logging.py
    core/middleware.py
    models/__init__.py
    schemas/__init__.py
    schemas/common.py
    schemas/health.py
    schemas/resources.py
    schemas/recommendations.py
    services/__init__.py
    algorithms/__init__.py
    integrations/__init__.py
    utils/__init__.py
  scripts/
    record_dependencies.py
    smoke_http.py
  tests/
    conftest.py
    test_app.py
    test_config.py
    test_contracts.py
    fixtures/backend_snapshot.json
```

The application includes a factory/lifespan, validated offline configuration,
loopback launcher, JSON logs with duration, validated correlation IDs, exact-origin
CORS, safe exception envelopes and development-only documentation. Private files,
the retained virtual environment and generated caches/coverage data are ignored.

## Installed and tested dependencies

| Runtime package | Version |
| --- | --- |
| fastapi | 0.168.3 |
| uvicorn | 0.58.0 |
| pydantic | 2.14.4 |
| pydantic-settings | 2.16.4 |
| httpx | 0.29.0 |
| numpy | 2.5.5 |
| boto3 | 1.45.3 |

| Development package | Version |
| --- | --- |
| pytest | 9.2.0 |
| pytest-asyncio | 1.5.0 |
| pytest-cov | 7.1.0 |
| ruff | 0.17.8 |
| mypy | 1.20.2 |
| httpx2 | 2.18.1 |

`requirements.lock` records all 44 installed application/development/transitive
packages, excluding the unchanged pip 26.1.2. Direct dependency files are pinned.
Packages were installed only in the existing virtual environment, using compatible
binary distributions. No global installation was performed.

Starlette 1.10.0 prefers HTTPX2 for TestClient. Installing its supported HTTPX2
development dependency resolved the fallback deprecation under warnings-as-errors;
the requested HTTPX runtime dependency remains installed. No warning suppression
or framework downgrade was used. See the linked upstream documentation in README.

## Backend and frontend compatibility

Read-only `git ls-tree`/`git show` inspection used these existing remote refs:

- Backend: `71f3eb3fddc3e1029025e7c79f0ce449cfa7751a`, including README,
  Phase 06/07 reports, entity models, management calculations/projections and
  response envelopes.
- Frontend: `d6103cf06c87169159d2361abe0a4732729c3ee4`, including API/data/UI
  expectations. No branch switch or source changes were needed.

Contracts preserve camelCase JSON, backend success/error envelopes and the six
resource types BLANKET, JACKET, SWEATER, GLOVES, SOCKS and OTHER. Quantities use
strict integers within JavaScript's safe integer range. Coordinates, finite
weather/scenario numbers, populations, capacities, timestamps and request sizes
are validated. Duplicate identifiers, foreign tenant records and broken snapshot
references are rejected.

`people`/`currentOccupancy` and blanket `needed`/`received` aliases must agree;
emergency overcrowding remains valid and unknown legacy metadata may remain null.
Inventory identity is `centre_resource`, and received stock must equal available
plus reserved plus in-transit plus distributed. `totalReceivedQuantity` is an
alias, never additional stock.

Incoming is counted once per APPROVED, legacy RESERVED or IN_TRANSIT allocation;
linked delivery rows must not be added again. Supplied incoming summaries must
agree with allocation provenance. The fixture is a curated backend-compatible
snapshot, not a live database export. No scoring, demand or allocation algorithm
is implemented by these validation rules.

Future Node integration must traverse every cursor page, build a tenant-scoped
snapshot and revalidate advice against fresh authoritative demand/stock before
approval and transactional writes. Separate backend reads are not an atomic
snapshot. The frontend must integrate through Node. Authentication, authorization,
persistence, inventory transactions, approval, delivery and audits remain in Node.

## Implemented endpoints

| Method and path | Result |
| --- | --- |
| GET / | Health alias with the requested response envelope |
| GET /api/v1/health | Liveness without downstream calls |
| GET /api/v1/ready | Foundation readiness and explicit capability flags |
| GET /docs | Swagger UI in development/test |
| GET /redoc | ReDoc in development/test |
| GET /openapi.json | OpenAPI in development/test |

Only the three health/readiness paths are advertised as application APIs.
Production disables docs/OpenAPI. Readiness reports foundation scope,
`dependenciesChecked=false`, and all future AI features as unimplemented and
non-operational even when weather/Bedrock configuration flags are enabled.

Safe envelopes cover 400, 403, 404, 405, 422, 500 and unstarted readiness 503.
Exception details, validation inputs and sensitive request/configuration contents
are omitted. Responses include X-Request-ID; logs record duration and allowlisted
metadata without URLs, headers or bodies. Wildcard CORS is rejected.

## Verification results

Commands ran from `ai-engine/` using `.\.venv\Scripts\python.exe`:

| Check | Observed result |
| --- | --- |
| `python -m pytest -v` | 96 passed |
| `python -m pytest --cov=app --cov-report=term-missing` | 96 passed; 97.71% combined statement/branch coverage |
| `python -m ruff check .` | All checks passed |
| `python -m mypy app` | Success; no issues in 21 source files |
| `python -m pip check` | No broken requirements found |
| `python scripts/smoke_http.py` | Passed 17 actual HTTP checks on 127.0.0.1:8002; zero external calls |
| Native dependency compatibility | Python 3.13.14 imported NumPy, boto3 and HTTPX; NumPy array sum assertion passed in the retained `.venv` |

Coverage exceeds the configured 90% threshold. Uncovered code is the standalone
CLI launcher and limited streaming/iteration branches; it is not claimed as tested
by the HTTP suite. Tests cover startup/shutdown, missing credentials, disabled
and enabled-but-unimplemented integrations, health/readiness, docs, request IDs,
safe exceptions/validation, CORS, configuration and shared backend contracts.

An intermediate offline-startup test blocked Windows asyncio's internal local
socketpair. Its guard was corrected to block outbound client APIs while permitting
the event loop's wakeup mechanism. The final normal and coverage runs both passed
with warnings treated as errors.

The smoke test started a temporary Uvicorn listener, exercised health/readiness,
docs/OpenAPI, 404/405, request IDs, allowed/denied CORS, invalid preflight and a
redacted 500, then shut the listener down. Its injected error route exists only
in the temporary test instance. No existing server was stopped or port 8001 used.

Git checks confirmed `.venv/`, `.env` and `.env.local` are ignored, while
`.env.example` is trackable. `git diff --name-only` showed no tracked changes
outside this new AI tree. Git status warned that existing
`infrastructure/.sam-local/` could not be read; its permissions were left untouched.
Existing untracked backend files were preserved. The backend's reported 550 tests
were inspected as context and were not rerun in this AI-only phase.

## Exact PowerShell startup

From any directory, without changing execution policy or recreating the venv:

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
& .\.venv\Scripts\python.exe -m app
```

Optional activation, from `ai-engine/`:

```powershell
& .\.venv\Scripts\Activate.ps1
python -m app
```

Defaults: `http://127.0.0.1:8002`, backend URL `http://127.0.0.1:5000`, region
`ap-south-1`, weather/Bedrock disabled and an empty CORS allowlist. Private `.env`
is optional; process environment variables take precedence.

## Limitations and blockers

No functional Phase 01 blockers remain. Weather integration, risk scoring, demand
forecasting, allocation algorithms, simulation execution and Bedrock inference
are deliberately absent. There are no business recommendation endpoints,
outbound clients, database access or mutations. Future business endpoints need
an authenticated internal service boundary before exposure; this phase's
provided launcher binds only to loopback.

Real provider connectivity, production deployment/load testing and end-to-end
Node/AI integration were not exercised. Swagger/ReDoc use FastAPI's default CDN
assets in a browser; server startup and raw OpenAPI work without external access.
The restricted runner could not execute the existing Microsoft Store-backed
Python reliably, so verification used that same virtual-environment interpreter
through the authorized Windows runner. No environment recreation was needed.
