# WarmGrid_AI
An AWS powered intelligent winter relief network featuring transaction-safe inventory management, risk-aware resources allocation, dynamic reallocation, What-if simulations, and explainable AI for Winter Hacks 2026.

## Consolidated local workspace

Phase 11.7 adds local Emergency SOS and urgent relief coordination across the
frontend, backend and optional SAM/SNS outbox infrastructure. See the
[implementation and verification report](frontend/PHASE11_7_REPORT.md).
Global interactive snowfall is preserved. Existing startup commands and demo
records remain; external notifications are disabled by default.

The local integration branch is `divide`. The modules live together:

```text
WarmGrid_AI/
  frontend/
  backend/
  ai-engine/
  infrastructure/
  README.md
  LICENSE
  .gitignore
```

Use Node.js 24 and the existing Python 3.13 environment in `ai-engine/.venv`.
Frontend and backend dependencies use their checked-in npm lockfiles.
Local configuration files are ignored by Git; examples contain no signing keys.
For this local setup, `backend/.env` and `frontend/.env.local` configure
authenticated API mode. Existing private configuration is preserved.

Run each service in a separate PowerShell terminal, beginning at
`C:\Users\pkpar\WarmGrid_AI`:

```powershell
# Existing DynamoDB Local volume, loopback port 8001
docker compose -f .\infrastructure\docker-compose.yml up -d dynamodb
```

```powershell
# AI Engine, loopback port 8002; paid inference remains disabled
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
$env:WEATHER_ENABLED = 'true'
$env:BEDROCK_ENABLED = 'false'
.\.venv\Scripts\python.exe -B -m uvicorn app.main:app --host 127.0.0.1 --port 8002
```

```powershell
# Backend, loopback port 5000
Set-Location C:\Users\pkpar\WarmGrid_AI\backend
npm.cmd run dev
```

```powershell
# Frontend, http://localhost:5174
Set-Location C:\Users\pkpar\WarmGrid_AI\frontend
npm.cmd run dev
```

The Compose project name remains `warmgrid-local` and reuses
`warmgrid-local_dynamodb-data`. Startup does not require setup, seed,
reset or enrichment commands. Do not recreate the database to start the app.

Existing feature worktrees remain available. Historical phase reports describe
the worktree paths and observations used when those phases were verified.
