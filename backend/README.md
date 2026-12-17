# WarmGrid AI backend — Phase 02

Foundation only: Express, a credential-free health endpoint, a Lambda adapter,
validated configuration, tenant-scoped DynamoDB repositories, persistent DynamoDB
Local, synthetic demo data, and a retained SAM table definition.
No business HTTP APIs, authentication, AI algorithms or deployments are included.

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
| `DYNAMODB_ENDPOINT` | unset for app; loopback for local scripts | HTTP loopback endpoint only (`localhost`, `127.0.0.1`, `[::1]`); no credentials, path, query or fragment; rejected in production |
| `DYNAMODB_TABLE_NAME` | `warmgrid-local` | DynamoDB table name, 3–255 letters, digits, underscores, dots or hyphens |
| `DYNAMODB_LOCAL_PORT` | `8000` | Local commands validate integer 1–65535; used when the endpoint is unset |
| `DYNAMODB_TEST_ENDPOINT` | `http://127.0.0.1:8000` | Integration suite validates this as its local endpoint; generated test table names override the normal table |

AWS credentials are not app configuration requirements. The SDK uses its standard
credential provider chain when an operation is sent. It can use an externally
configured AWS profile, role, or environment. Never commit credentials or private
environment files. Local startup and health checks never resolve credentials or
send database requests. Only when a strictly validated local endpoint is present,
the client uses dummy `LOCALONLY` signing credentials and ignores cloud credentials.
Do not use those dummy values for AWS. Without an endpoint, the AWS credential
provider chain is unchanged. Private `.env` files remain ignored.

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
- `src/models/entities.ts`: TypeScript entity types and strict Zod schemas.
- `src/repositories/`: tenant-scoped CRUD, pagination and conditional transactions.
- `src/database/`: table definition, local guards, demo dataset, seed and verification.
- `src/integrations/frontend-dto.ts`: pure projections for the inspected frontend shapes.
- `src/services/`, `src/validators/`: reserved for future HTTP/business integration.
- `tests/`: Supertest/Vitest endpoint, configuration, client and Lambda tests.
- `scripts/database.ts`: cross-platform local database lifecycle and maintenance commands.

## AWS architecture and local validation

```text
Browser / HTTP client
        |
API Gateway HTTP API ($default stage, payload v2)
        |
Lambda (Node.js 24, serverless-http -> Express)
        |
        +-> CloudWatch: function logs and API access logs, 14-day retention

Repository -> DynamoDBDocumentClient -> DynamoDB Local (development/tests)
                                   -> retained DynamoDB table (future AWS deployment)
```

`../infrastructure/template.yaml` defines an HTTP API with root and proxy events,
a Node.js 24 Lambda function, two retained log groups, and a Lambda role scoped
to writing its own logs and accessing the specific application table/indexes.
Express owns CORS to keep local and Lambda behavior
consistent. API access logs omit URLs, queries, headers and request bodies.
The table uses PAY_PER_REQUEST, two GSIs, encryption, point-in-time recovery and
Retain policies for deletion and replacement. Its future name is
`warmgrid-${Environment}-${AWS::StackName}` (`dev`, `test`, `prod`). IAM permits
GetItem/PutItem/UpdateItem/ConditionCheckItem on that table and Query on it and
its two indexes; no Scan, physical deletion or table administration is granted
to Lambda. The health path does not import or call database code.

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
`/recommendations`, and `/donations`. None is implemented through Phase 02.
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

Phase 02 supplies keys, tables, conditional transactions and table-scoped IAM.
Later phases must build complete stock/donation/delivery workflows and request
idempotency, implement real authentication and authorization, and agree
AI/risk/simulation interfaces. API Gateway generated
errors (such as a future throttle or failed Lambda invocation) are outside the
Express error envelope and will need integration handling. No changes to
`frontend/` or `ai-engine/` are required or included here.

## Phase 01 validation (historical)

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

## DynamoDB Local commands

Install and start Docker Desktop with Linux containers, then run from `backend/`:

```powershell
npm.cmd ci
npm.cmd run db:start
npm.cmd run db:setup
npm.cmd run db:seed
npm.cmd run db:verify
```

`db:start` starts the official Amazon DynamoDB Local image, pinned to the digest
recorded in Compose. The server binds **127.0.0.1:8000** by default, uses `-sharedDb`
and writes to the named `warmgrid-local_dynamodb-data` volume. A short-lived
initializer sets ownership on the volume directory so the database runs as its
unprivileged image user. It does not remove database files. Container health
checks verify an HTTP response (an unsigned DynamoDB request can return 400);
the command then makes a signed SDK `ListTables` call to verify actual readiness.
This follows the [official DynamoDB Local configuration](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html).

`db:setup` creates the table only if missing, waits for ACTIVE, and validates an
existing table's keys, indexes and billing mode. Incompatible tables are left
untouched. `db:seed` is conditional and atomic. `db:verify` validates schemas,
expected demo IDs, foreign references, ledger totals and delivery assignments.
They never provision AWS resources. All local commands reject production mode
and real AWS/non-loopback endpoints before creating a client or running Docker.

Stop without removing containers or the persistent volume:

```powershell
npm.cmd run db:stop
```

Restart with `db:start`; existing records remain. There is no reset/delete-volume
script. No commands in this phase physically delete items or test tables.

If port 8000 is occupied, leave the other application running and select a free
loopback port. The Phase 02 verification used 8001 because another project owned
8000. In the same PowerShell session:

```powershell
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
# If DYNAMODB_ENDPOINT was explicitly set in your environment/.env, align it:
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:start
npm.cmd run db:setup
npm.cmd run db:seed
npm.cmd run db:verify
```

For future local repository callers, explicitly set `DYNAMODB_ENDPOINT` as above.
The HTTP server does not implicitly connect to a database or run setup/seed.

## Database schema and access patterns

One physical single table holds ten logical entity types. There are no scans
in repository or seed/verification code. All primary and index partitions include
the organization. IDs allow only letters, digits, underscores and hyphens, so a
caller cannot inject key delimiters to change organizations.

| Key/index | Definition | Access pattern |
| --- | --- | --- |
| `PK` | `ORG#<organizationId>#TYPE#<entityType>` | Strongly consistent per-organization entity listing |
| `SK` | `<id>` | Exact per-tenant record read; stable pagination by ID |
| `GSI1PK` | `<PK>#STATUS#<status>` | Tenant/type records filtered by status |
| `GSI1SK` | `<createdAt>#<id>` | Stable ordering within a status |
| `GSI2PK` | `<PK>#REL#<relationship>` | Tenant/type relationship queries below |
| `GSI2SK` | `<createdAt>#<id>` | Stable ordering within a relationship |

Both GSIs project ALL attributes. GSI reads are eventually consistent; normal
record reads and base-table lists are strongly consistent. Index queries take
either `status` or `relatedId`, not both. Pagination tokens contain table, tenant,
type, query scope and the validated last key. They are opaque cursors, not signed
authorization tokens. Cross-tenant/type/index/query reuse is rejected. Limits
apply to evaluated records: archival filters can produce an empty page with a
cursor, which callers must continue following. `all()` handles this internally.

Every entity has `id`, `organizationId`, `createdAt`, `updatedAt`, positive
`version`, `status`, explicit `isDemo`, and optional `deletedAt`. Zod rejects
unknown attributes on entity input. DynamoDB key/index attributes are managed by
the repository and stripped on reads.

| Entity | Additional fields | Relationship index / notable rules |
| --- | --- | --- |
| Organization | name | `id = organizationId`; ACTIVE/INACTIVE |
| User | name, email, role | GSI2 by role; demo emails use reserved `.example` domain |
| Shelter | name, area, people, needed, received, temp, risk, lat, lng | GSI2 by risk; `received` is delivered BLANKET quantity |
| CollectionCentre | name, area, lat, lng | List by organization/status |
| Inventory | collectionCentreId, resourceType, availableQuantity, reservedQuantity, inTransitQuantity, receivedQuantity, distributedQuantity | GSI2 by centre; canonical `id = <centreId>_<resourceType>` prevents duplicate stock buckets |
| Donation | donor, collectionCentreId, resourceType, quantity | GSI2 by centre; PLEDGED/RECEIVED/CANCELLED |
| Volunteer | name, userId | AVAILABLE/BUSY/INACTIVE |
| Allocation | shelterId, collectionCentreId, inventoryId, resourceType, quantity | GSI2 by shelter; RESERVED/IN_TRANSIT/DELIVERED/CANCELLED |
| Delivery | shelterId, collectionCentreId, allocationId, resourceType, quantity, optional volunteerId | GSI2 by volunteer or UNASSIGNED; Pending/In transit/Delivered |
| AuditLog | actorUserId, action, targetType, targetId | GSI2 by `targetType#targetId`; RECORDED |

Example repository use (no HTTP route is added):

```typescript
const repositories = createRepositories(client, tableName, trustedOrganizationId);
const stock = await repositories.inventory.get('CC-1_BLANKET');
const pending = await repositories.deliveries.list({ status: 'Pending', limit: 20 });
const centreStock = await repositories.inventory.list({ relatedId: 'CC-1' });
```

The factory binds every repository operation to one organization. Reads of a
foreign tenant's ID return no record; writes with a mismatched organization fail.
Future authentication must derive that tenant from a trusted identity. These
repository checks do not constitute authentication or per-tenant IAM isolation.

### Consistency, transactions and archival

Resource types are `BLANKET`, `JACKET`, `SWEATER`, `GLOVES`, `SOCKS`, `OTHER`.
All quantities must be non-negative safe integers (donation/allocation/delivery
quantities must be positive). Inventory enforces:

```text
receivedQuantity = availableQuantity + reservedQuantity
                 + inTransitQuantity + distributedQuantity
```

`create` requires version 1 and `attribute_not_exists(PK)`. `replace` checks the
expected version and creation timestamp, increments the version, and writes with
a server-side version condition. `archive` also checks the version and sets
`deletedAt`; it preserves the physical item. Archived records are hidden from
normal reads and cannot be recreated under the same key.

`inventory.reserve()` atomically decrements available stock, increments reserved
stock and creates an allocation, conditioned on the inventory version, sufficient
quantity, a new allocation ID and an existing tenant-local shelter. A failing
condition rolls back the entire transaction. `deliveries.claim()` atomically
assigns an unclaimed pending delivery and switches an AVAILABLE volunteer to
BUSY, with version and availability conditions. Concurrent claims cannot win
twice, and busy/missing volunteers leave the delivery unchanged. These use
[DynamoDB conditional writes and transactions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html).

The generic CRUD API is a low-level persistence foundation. It enforces entity
schemas and tenant scope, but does not implement every cross-record business
transition. Future services must use/extend transactions for donation receipt,
dispatch, completion, cancellation, volunteer release, business idempotency and
audit writes; direct CRUD must not substitute for those workflows. Referenced
records are verified by demo verification; DynamoDB has no foreign-key engine.

### Synthetic dataset and preservation

The fixed tenant is `NGO-DEMO-001`. Every seeded record has `isDemo: true`, fixed
IDs and timestamps, and fictional names. This is an independent synthetic dataset,
not a copy of the frontend's six shelters or its stock total of 250.

| Entity | Demo count |
| --- | ---: |
| Organization | 1 |
| User | 9 (administrator plus eight volunteer users) |
| Shelter | 5 |
| CollectionCentre | 3 |
| Inventory | 18 (three centres × six resource types) |
| Donation | 10 |
| Volunteer | 8 |
| Allocation | 4 |
| Delivery | 4 |
| AuditLog | 1 |
| **Total** | **63** |

The five shelters span critical unmet need, high and moderate shortage, and a low
risk shelter with no current blanket need. Some centre/resource buckets have zero
stock. Donations total **1,270 units** across all resource types: **1,060 available,
80 reserved, 60 in transit and 70 distributed**. BLANKET totals alone are 820
received, 610 available, 80 reserved, 60 in transit and 70 distributed.

The 63 seed inserts are one conditional transaction. A repeat preserves existing
records and inserts zero; concurrent first-time seeders produce one insertion and
one no-op. Any partial dataset or collision with a non-demo record stops with an
error and preserves existing records. The command does not silently repair or
overwrite stock. A fully present dataset is not reset if records were edited;
run `db:verify` to check its current consistency. Coordinate a separate migration
for future dataset versions. Verification uses the demo tenant, not other tenants.

### Frontend compatibility

The Phase 02 inspection used the same frontend tracking-ref commit listed above.
Shelter fields and risk casing remain compatible. Delivery persistence uses IDs;
`toFrontendDelivery` joins a matching shelter to produce its name and accepts the
resolved volunteer display name (`Unassigned` by default). Status casing remains
`Pending`, `In transit`, `Delivered`. `toFrontendDonation` resolves the matching
centre name into `centre`. Those projections reject mismatched tenant relations.
No frontend files, mock state or API routes have changed. UI integration still
requires endpoint contracts and response unwrapping in a future phase.

## Database tests and troubleshooting

Regression/unit tests need no database. Integration tests require the real local
server and fail if it is unavailable; they are not silently skipped or mocked.
They always generate `warmgrid-test-<UUID>` table names (plus fixture suffixes),
ignoring `DYNAMODB_TABLE_NAME`. Test fixtures include concurrent writes, soft
archival, intentionally partial/colliding data and an incompatible table. All are
retained to honor this phase's no-deletion requirement; repeated test runs will
accumulate isolated local tables and consume disk space.

Exact verification commands from `backend/` (use port 8000 if it is free):

```powershell
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:start
npm.cmd run db:setup
npm.cmd run db:seed
npm.cmd run db:verify
# Repeat to verify idempotence:
npm.cmd run db:setup
npm.cmd run db:seed
# Verify disk persistence:
npm.cmd run db:stop
npm.cmd run db:start
npm.cmd run db:verify
npm.cmd test
npm.cmd run test:integration
npm.cmd run typecheck
npm.cmd run build
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
```

- **Docker connection denied/unavailable:** start Docker Desktop, select Linux
  containers, and ensure your session can access the engine. Managed sandboxes may
  block named-pipe access and tsx's Windows user lookup even when Docker works in
  your normal terminal.
- **Port already allocated:** set the port/endpoint variables as shown above.
  `docker compose -f ../infrastructure/docker-compose.yml ps` shows the binding.
- **Image download interrupted:** retry `db:start`; it preserves the named volume.
- **Database not ready:** inspect `docker compose -f ../infrastructure/docker-compose.yml logs dynamodb`.
  A different HTTP service on the port will fail the signed SDK readiness check.
- **Table missing:** run `db:setup` before `db:seed` and use the same table/endpoint.
- **Incompatible schema, partial seed or ID collision:** investigate the existing
  table. Do not remove a volume or overwrite records to bypass the guard; use a
  separate local table name if you need a fresh independent dataset.
- **Conditional write fails:** re-read the record and assess the changed version,
  stock or volunteer state. Retrying with stale data is intentionally rejected.
- **GSI result briefly stale:** GSIs are eventually consistent. Use a strongly
  consistent exact read for decisions and conditional writes for correctness.
- **AWS deployment differences:** DynamoDB Local is not an IAM, backup, capacity,
  latency or managed-service resilience test. SAM is validated only; no resources
  or paid services are created by these commands.

## Phase 02 verification results

Executed locally on 17 December 2026 with Node.js 24.21.0, npm 11.19.0,
Docker 29.8.1, Compose 5.5.1 and SAM CLI 1.175.0:

| Check | Result |
| --- | --- |
| Existing Phase 01 regression tests | 54 passed, 0 failed, 0 skipped |
| New database unit tests | 26 passed, 0 failed, 0 skipped |
| Real DynamoDB Local integration tests | 31 passed, 0 failed, 0 skipped |
| TypeScript typecheck | Passed |
| Production compilation | Passed |
| SAM validation with lint | Passed; no deployment |
| Signed local SDK connectivity | Passed at `http://127.0.0.1:8001` |
| Initial demo seed | 63 inserted |
| Repeated setup and seed | Existing ACTIVE table retained; 0 inserted, 63 existing |
| Stop/restart persistence | Passed; original demo counts and inventory totals unchanged |

Integration coverage includes all ten repositories, tenant and pagination scope,
conditional uniqueness, stale versions, concurrent replacements/reservations/
claims, transaction rollback, index pagination, archival retention, initial-seed
races, partial seeds, non-demo collisions and incompatible existing schemas.
Test tables are distinct from `warmgrid-local`; their fixture mutations do not
change the 63-record demonstration table. Docker/tsx operations needed execution
outside the managed sandbox to access the local engine and Windows user lookup.

Phase 02 adds `scripts/database.ts`, `src/config/local-endpoint.ts`,
`src/database/{table,local,demo-data,seed,verify}.ts`, `src/models/entities.ts`,
`src/repositories/{keys,entity-repository,inventory-repository,delivery-repository,index}.ts`,
`src/integrations/frontend-dto.ts`, `tests/database.test.ts`,
`tests/integration/database.test.ts`, `vitest.integration.config.mts`, and
`../infrastructure/docker-compose.yml`.

It modifies `.env.example`, this README, `package.json`, `src/config/env.ts`,
`src/config/dynamodb.ts`, `tests/config.test.ts`, `tsconfig.json`,
`vitest.config.mts`, and `../infrastructure/template.yaml`. No dependencies were
added, no existing files were deleted, and no frontend or AI-engine files changed.
