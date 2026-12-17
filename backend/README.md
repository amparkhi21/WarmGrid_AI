# WarmGrid AI backend — Phase 01

Foundation only: Express, a credential-free health endpoint, a Lambda adapter,
validated configuration, and an unused DynamoDB DocumentClient factory.
No business APIs, authentication, AI algorithms, tables, or deployments are included.

## Installation and local development

Requires Node.js **24.x** and npm. From the repository root:

```sh
cd backend
npm ci
npm run dev
```

Optionally copy `.env.example` to `.env` before starting. Defaults work without a
private environment file, AWS credentials, DynamoDB, or any external service.
The development and production commands load `.env` if present; existing shell
variables take precedence. In Windows PowerShell, use `npm.cmd` if execution
policy blocks the `npm.ps1` launcher; no policy change is needed.

```sh
npm run typecheck
npm test
npm run build
npm start
```

`dev` watches TypeScript sources. `build` compiles application code to `dist/`;
`start` runs `dist/server.js`. Both servers listen on port 5000 by default.
Stop the local server with Ctrl+C. Lambda imports `src/lambda.ts` and never
opens a listening port. Tests are excluded from production output.

Check the service:

```sh
curl http://localhost:5000/api/v1/health
```

## Environment variables

Configuration is validated by Zod before serving requests. Invalid configuration
stops startup and reports field names without printing values.

| Variable | Default | Accepted values / purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, `production` |
| `PORT` | `5000` | Integer from 1 to 65535; local server only |
| `CORS_ORIGINS` | `http://localhost:5173,http://localhost:5174` | Comma-separated exact HTTP(S) origins, trimmed; no paths, trailing slashes, credentials or wildcards |
| `JSON_BODY_LIMIT_BYTES` | `102400` | Integer from 1 to 1048576; JSON parser body limit |
| `LOG_LEVEL` | `info` | `info` (request metadata and errors), `error`, `silent` |
| `AWS_REGION` | `ap-south-1` | SDK region; Lambda supplies its actual region automatically |
| `DYNAMODB_ENDPOINT` | unset | Optional HTTP(S) local endpoint, e.g. `http://localhost:8000`; blank means unset; no embedded credentials, query or fragment |

AWS credentials are not app configuration requirements. The SDK uses its standard
credential provider chain when an operation is sent. It can use an externally
configured AWS profile, role, or environment. Never commit credentials or private
environment files. Local startup and health checks never resolve credentials or
send database requests. No local database is installed or started by this phase.
If future code uses DynamoDB Local, independently configure the local service and
its required signing credentials through the standard provider chain.

## API contract

Only `GET /api/v1/health` is implemented (Express also supports HEAD for GET).
It is a process health check, not a downstream readiness check.

HTTP 200:

```json
{
  "success": true,
  "message": "WarmGrid AI backend is running",
  "data": {
    "status": "healthy",
    "service": "warmgrid-backend",
    "version": "1.0.0"
  }
}
```

Successful JSON responses follow `{ success: true, message, data }`.
Failures use `{ success: false, message, error: { code, requestId } }`:

```json
{
  "success": false,
  "message": "Endpoint not found",
  "error": {
    "code": "NOT_FOUND",
    "requestId": "0cf6772b-5308-43a6-a79a-f2f58ff1e815"
  }
}
```

| HTTP status | Error code | Trigger |
| --- | --- | --- |
| 400 | `INVALID_JSON` | Malformed JSON or a primitive JSON body under strict parsing |
| 400 | `INVALID_REQUEST` | Aborted request or inconsistent body size |
| 403 | `CORS_ORIGIN_DENIED` | Origin outside the configured allowlist |
| 404 | `NOT_FOUND` | Unknown path or unsupported route/method |
| 413 | `PAYLOAD_TOO_LARGE` | JSON body exceeds the configured limit |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Unsupported body charset or content encoding |
| 500 | `INTERNAL_SERVER_ERROR` | Unexpected failure; internal details are hidden |

Every app response has `X-Request-ID`. A caller ID is preserved only if it is
1–128 ASCII letters, digits, dots, underscores or hyphens, beginning with a letter
or digit; otherwise a UUID is generated. Error bodies repeat this ID.
Do not put secrets in correlation IDs. Allowed browser origins can read the header.
Preflight requests return HTTP 204. Requests without an Origin header are accepted.
Cookie credentials are disabled. CORS is a browser policy, not authentication.

Helmet sets security headers. Request logs contain only event name, request ID,
HTTP method, status and duration. Error logs contain only request ID, status and
the normalized error code. URLs, queries, headers, bodies, client IPs, raw error
messages and stacks are omitted to avoid exposing sensitive information.

## Code layout

- `src/app.ts`: Express factory and middleware ordering.
- `src/server.ts`: local listener and shutdown handling.
- `src/lambda.ts`: reusable `serverless-http` handler.
- `src/config/`: Zod configuration and DynamoDB DocumentClient factory.
- `src/controllers/`, `src/routes/`: health route.
- `src/middleware/`, `src/utils/`, `src/types/`: shared HTTP foundation.
- `src/services/`, `src/repositories/`, `src/models/`, `src/validators/`,
  `src/integrations/`: reserved for later phases; no business implementation.
- `tests/`: Supertest/Vitest endpoint, configuration, client and Lambda tests.
- `scripts/`: reserved for future local tooling.

## AWS architecture and local validation

```text
Browser / HTTP client
        |
API Gateway HTTP API ($default stage, payload v2)
        |
Lambda (Node.js 24, serverless-http -> Express)
        |
        +-> CloudWatch: function logs and API access logs, 14-day retention

Future repository -> DynamoDBDocumentClient -> DynamoDB (not provisioned)
```

`../infrastructure/template.yaml` defines an HTTP API with root and proxy events,
a Node.js 24 Lambda function, two retained log groups, and a Lambda role scoped
to writing its own logs. Express owns CORS to keep local and Lambda behavior
consistent. API access logs omit URLs, queries, headers and request bodies.
No DynamoDB tables, database access permissions, or other business resources are
defined. The DocumentClient factory is not imported by the health path.

SAM uses the local `esbuild` dev dependency to bundle `src/lambda.ts` as
`lambda.js`, with handler `lambda.handler`. Imported runtime dependencies are
bundled rather than relying on a runtime-provided SDK version.
Node.js 24 is a [supported Lambda runtime](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html).

From the repository root, with AWS SAM CLI installed:

```sh
sam validate --lint --template-file infrastructure/template.yaml --region ap-south-1
```

In restricted Windows environments, SAM's optional global metadata write can be
kept inside the repository by setting these process-local variables first:

```powershell
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) 'infrastructure/.sam-local'
```

This validates configuration; it does not deploy. Build/test/typecheck commands
do not contact AWS. A future deployment would create billable resources and is
outside this phase. Before any separately authorized deployment, configure
`AllowedOrigins` for the real frontend and review region, IAM and log retention.

## Existing frontend expectations

Inspected **without switching branches**, using the locally available
`origin/feature/frontend` at `d6103cf06c87169159d2361abe0a4732729c3ee4`.
This is a snapshot of the local remote-tracking ref; no fetch was performed.

`frontend/src/api.ts` defines an Axios instance with `VITE_API_BASE_URL` (default
empty string), a 10-second timeout and `Content-Type: application/json`.
Its planned paths are `/shelters`, `/inventory`, `/deliveries`, `/allocations`,
`/recommendations`, and `/donations`. None is implemented in Phase 01.
For future versioned routes, the frontend base should be
`http://localhost:5000/api/v1` locally, or the SAM `ApiBaseUrl` output after an
independently authorized deployment. An empty base currently targets the frontend
origin; the inspected Vite config has no backend proxy.

`frontend/src/data.ts` defines:

| Type/data | Existing shape |
| --- | --- |
| `Risk` | `Critical`, `High`, `Moderate`, `Low` (case-sensitive) |
| `Shelter` | `id`, `name`, `area`: string; `people`, `needed`, `received`, `temp`, `lat`, `lng`: number; `risk`: Risk |
| `Delivery` | `id`, `shelter`, `volunteer`: string; `quantity`: number; `status`: `Pending`, `In transit`, `Delivered` |
| Seed data | Six Delhi shelters, three deliveries, initial stock 250 blankets, weekly demand/delivered chart values |

`frontend/src/main.tsx` reads local seed data and browser state/localStorage;
it does not import the Axios client. Donation, stock, allocation and delivery
changes are local, and allocation/risk examples are simulated. Donation state has
`id`, `donor`, `quantity`, `centre`. Demo roles are UI state, not authentication.
No live request payloads or backend response-unwrapping contract are implemented.
This foundation therefore prepares transport compatibility; it does not connect
the existing screens to persistent APIs.

## Future integration requirements

Agree methods, DTOs, validation, pagination and error handling before building the
six business resources. The frontend will need to unwrap Axios `response.data`
and then the API envelope's `data`, configure its versioned base URL, and replace
mock/localStorage mutations. Coordinate shelter IDs versus delivery shelter names,
status enums, chart aggregation, donation records and temperature units.

Later phases must define DynamoDB keys, tables, transaction-safe stock changes,
idempotency and least-privilege table IAM; implement real authentication and
authorization; and agree AI/risk/simulation interfaces. API Gateway generated
errors (such as a future throttle or failed Lambda invocation) are outside the
Express error envelope and will need integration handling. No changes to
`frontend/` or `ai-engine/` are required or included here.

## Phase 01 validation

Verified on Node.js 24.21.0 with npm 11.19.0 and SAM CLI 1.175.0:

- `npm test`: **54 passed, 0 failed** across three test files.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- `sam validate --lint`: passed, with telemetry disabled and workspace-local metadata.
- `npm start` and `npm run dev`: each returned HTTP 200 with the expected health
  JSON on port 5000; smoke-test servers were stopped afterward.
- esbuild Lambda bundle and invocation of that bundle: passed locally.
- Dependency installation audit: zero reported vulnerabilities.

The managed Windows sandbox blocked npm registry access and native tool user/
directory lookups. Dependency download, the tsx development smoke test and the
native esbuild bundle check succeeded with execution outside that sandbox.
Typecheck, tests, production compilation, SAM lint and the production server
smoke test succeeded within it. No AWS resources were created or deployed.
