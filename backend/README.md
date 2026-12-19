# WarmGrid AI backend — Phase 10

Express, a credential-free health endpoint, a Lambda adapter,
validated configuration, tenant-scoped DynamoDB repositories, persistent DynamoDB
Local, synthetic demo data, Cognito-compatible authentication, RBAC, and shelter
and collection-centre management APIs, donation processing, and transactional
inventory receipts, allocation proposals/approval, atomic reservations and demand
review, volunteer management, delivery handoff/return and destination reassignment.
Phase 10 adds four role-based dashboards, operational analytics, transparent impact
metrics, read-only alerts and sanitized activity timelines. See
[PHASE10_REPORT.md](../docs/reports/backend/PHASE10_REPORT.md) for its 12 GET endpoints, formulas, role
matrix, verification results and commands. Frontend-ready envelopes are in
[examples/dashboard](examples/dashboard/README.md).
Phase 09 adds authenticated integration with the existing stateless Python AI
engine, trusted database snapshots and explicit AI proposal conversion. See
[PHASE09_REPORT.md](../docs/reports/backend/PHASE09_REPORT.md) for all 22 routes, contracts, commands,
verification evidence and production prerequisites. Frontend changes and deployment
remain out of scope. The Phase 07
section below defines the delivery contract; earlier sections retain their
historical phase boundaries and verification results.

## Installation and local development

Requires Node.js **24.x** and npm. From the repository root:

```sh
cd backend
npm ci
npm run dev
```

Optionally copy `.env.example` to `.env` before starting. Defaults work without a
private environment file, AWS credentials, DynamoDB, or any external service.
Authentication defaults to `disabled`: health is public, protected auth endpoints
return 401, and demo login is unavailable. Production requires Cognito configuration.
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

`GET /api/v1/health` remains public (Express also supports HEAD for GET).
It is a process health check, not a downstream readiness check. Phase 03 adds the
authentication endpoints documented below. Phase 04 adds the management APIs
documented at the end of this README. With `AUTH_MODE=disabled`, management
routers stay unavailable (404); configured demo/Cognito modes require authentication (401).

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
| 400 | `INVALID_REQUEST` | Invalid demo selection, unknown body fields or invalid organization identifier |
| 401 | `UNAUTHORIZED` | Missing, malformed, expired or otherwise invalid authentication |
| 403 | `FORBIDDEN` | Inactive/unmapped identity, scope, role, tenant or membership denial |
| 403 | `CORS_ORIGIN_DENIED` | Origin outside the configured allowlist |
| 404 | `NOT_FOUND` | Unknown path or unsupported route/method |
| 404 | `RESOURCE_UNAVAILABLE` | Missing, foreign or another user's protected resource |
| 413 | `PAYLOAD_TOO_LARGE` | JSON body exceeds the configured limit |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Unsupported body charset or content encoding |
| 429 | `RATE_LIMITED` | Authentication/login rate limit exceeded; see Retry-After |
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
- `src/auth/`: Cognito/demo verification, trusted principal loading and role permissions.
- `src/controllers/`, `src/routes/`: health route.
- `src/middleware/`, `src/utils/`, `src/types/`: shared HTTP foundation.
- `src/models/entities.ts`: TypeScript entity types and strict Zod schemas.
- `src/repositories/`: tenant-scoped CRUD, pagination and conditional transactions.
  `identity-repository.ts` supplies internal subject bindings, not a business HTTP API.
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
        | Cognito JWT authorizer (health and preflight public)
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
to Lambda. Runtime writes are restricted to `ORG#*` keys; internal `AUTH#*`
identity mappings are read-only for the Lambda role. The health handler never
initializes the authentication database client or contacts a database.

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
`/recommendations`, and `/donations`. Phase 04 now implements `/shelters`; the
other planned business paths remain unimplemented. Collection-centre endpoints
use the new `/collection-centres` path, which the inspected frontend does not define.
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
Phase 03 supplies authentication and authorization foundations. Later phases
must build complete stock/donation/delivery workflows and request idempotency, and agree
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
in repository or seed/verification code. All business entity primary and index partitions include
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
Phase 03 authentication derives that tenant from a trusted identity. These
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

## Phase 03 authentication architecture

Production identities belong to Amazon Cognito. This backend never accepts or
stores production passwords. `aws-jwt-verify` verifies RS256 access-token
signatures against the configured pool's JWKS, expiration, exact issuer/pool,
application `client_id`, `token_use=access`, and token timestamps. Every configured
required scope must be present. ID tokens, unsigned tokens, wrong issuers/clients,
invalid signatures and local demo tokens are rejected. The verifier and JWKS
cache are reused, with no key fetch or database connection for public health.
See the [AWS verifier documentation](https://github.com/awslabs/aws-jwt-verify).

```text
Verified Cognito access token
    -> hash(exact issuer, subject) -> trusted identity binding
    -> tenant-scoped User + Organization (strongly consistent reads)
    -> active membership + canonical database role -> endpoint authorization
```

Internal bindings share the existing table without changing its two indexes or
ten business entity schemas. Their keys are `PK=AUTH#<SHA-256(JSON([issuer,sub]))>`
and `SK=BINDING`; records contain exact issuer/subject, userId, organizationId,
status, creation time and version. They have no secondary index. This restricted
global lookup discovers the tenant from a verified subject rather than trusting
an organization supplied by the client. Entity data remains under `ORG#...` keys.

`IdentityRepository.bindProvisionedIdentity()` is a trusted provisioning method,
not an HTTP endpoint. It conditionally creates a unique binding and checks for
an active existing user and organization in a transaction. Exact repeats are
idempotent; reassignment, missing/inactive members and overwrites are rejected.
Provisioning must run separately with an authorized operator identity: the
future Lambda IAM role may read these bindings but cannot write `AUTH#*` keys.
There is no signup, email-based auto-linking, automatic admin grant or client
organization selection. Existing user models still represent one organization
per user; multiple memberships need a future explicit model.

Every authenticated request re-reads active membership and the stored role.
Disabled/archived users, inactive organizations, unmapped subjects and inactive
bindings fail closed. Token role/group/email/organization claims, request body
fields, custom role headers and query parameters never grant permissions.

### Roles and permission matrix

Stored Phase 02 roles (`NGO Admin`, `Shelter Manager`, `Volunteer`) remain valid.
`Donor` and the four canonical role strings are also accepted by the User schema.
The auth layer normalizes them without rewriting existing users or index values.

All roles receive `profile:read:self` and `permissions:read:self`:

| Canonical role | Additional effective permissions |
| --- | --- |
| `NGO_ADMIN` | `organization:manage`, `users:manage`, `shelters:manage`, `collection-centres:manage`, `inventory:manage`, `allocations:manage`, `deliveries:manage`, `donations:read`, `audit:read` |
| `SHELTER_MANAGER` | `shelters:read:assigned`, `shelters:update:assigned`, `requests:create:assigned`, `deliveries:read:assigned` |
| `VOLUNTEER` | `deliveries:read:own`, `deliveries:claim`, `deliveries:update:own` |
| `DONOR` | `donations:create`, `donations:read:own` |

Phase 03 introduced self-profile/permissions endpoints; Phase 04 also implements
shelter/collection-centre management and real shelter assignments. Other permission
names remain policy foundations and do not expose stock or delivery workflows.

Reusable middleware in `src/middleware/auth.ts`:

- `requireAuth(service, logger, scopes?)`: validate Bearer authentication, resolve
  the current principal, and require all supplied endpoint scopes.
- `requireRoles(...roles)`: permit only explicitly listed canonical roles.
- `requireOrganizationAccess(resolver?)`: default to the route's
  `organizationId`; validate the ID and match the trusted principal's tenant.
- `requireResourceOwnership(loader, options?)`: load through a tenant-scoped
  repository and compare a trusted `ownerUserId`. Missing/foreign/unowned records
  share the same 404. There is no implicit admin bypass; the explicit
  `allowOrganizationAdmins` option still requires the same organization.

Ownership loaders must obtain tenant/owner fields from database records, never
from request bodies. Future route implementations must combine role, tenant,
assignment and ownership checks as appropriate; role names alone do not prove
ownership. Test-only guard routes exercise these helpers without adding business APIs.

### Endpoints and errors

| Method/path | Access | Successful `data` |
| --- | --- | --- |
| `GET /api/v1/health` | Public | Existing healthy service response |
| `GET /api/v1/auth/me` | Verified active member | `id`, `name`, `email`, canonical `role`, `isDemo`, `organization: {id,name}` |
| `GET /api/v1/auth/permissions` | Verified active member | `role`, `permissions` |
| `POST /api/v1/auth/demo-login` | Explicit local demo mode only | `accessToken`, `tokenType: Bearer`, `expiresIn`, safe `profile` |

Responses retain `{success,message,data}` or
`{success:false,message,error:{code,requestId}}`. Authentication failures use 401
with `WWW-Authenticate: Bearer`. Valid tokens lacking active membership, scope,
tenant or role access receive 403. Protected resources unavailable in the
authorized scope receive 404. Invalid demo requests receive 400; extra role/user/
organization/password fields are rejected. Auth responses have `Cache-Control:
no-store`. Only `POST` with `{ "identityId": "<predefined alias>" }` selects a
demo identity; it cannot create users or set their roles.

### Authentication environment variables

| Variable | Default | Rules |
| --- | --- | --- |
| `AUTH_MODE` | `disabled` | `disabled`, `cognito`, `demo`; production requires `cognito` |
| `COGNITO_USER_POOL_ID` | unset | Required in Cognito mode; issuer is derived from this pool |
| `COGNITO_CLIENT_ID` | unset | Required public application client ID in Cognito mode |
| `AUTH_REQUIRED_SCOPES` | empty | Space-separated scopes; all required; SAM sets `warmgrid-api/access` |
| `LOCAL_DEMO_AUTH_ENABLED` | `false` | Exact `true` required together with `AUTH_MODE=demo` |
| `DEMO_TOKEN_SIGNING_KEY` | unset | Demo only; 32–64 random bytes encoded in canonical base64; never commit |
| `DEMO_TOKEN_TTL_SECONDS` | `300` | Integer 60–900 seconds |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `60` | Integer 1–6000; combined protected auth requests per direct client address |
| `DEMO_LOGIN_RATE_LIMIT_PER_MINUTE` | `10` | Integer 1–100; local login attempts per direct client address |

Demo mode additionally requires `NODE_ENV=development` and a validated loopback
DynamoDB endpoint. It is rejected in production, in a Lambda environment, and
by the Lambda entrypoint itself. Demo flags/keys alongside non-demo mode are
configuration errors. Configuration errors report field names without values.
Remove demo-only settings before switching to Cognito.

### Local demo identities and additive seeding

Run `npm.cmd run auth:seed` after the unchanged Phase 02 `db:seed`. It adds only
the missing manager and donor under the existing synthetic NGO. Repeating it
inserts zero; collisions with non-demo or differently privileged records stop
without overwriting them. Existing users and roles are preserved. All added
records have `isDemo: true` and reserved `.example` email addresses.

| Login `identityId` | Existing/new User ID | Canonical role |
| --- | --- | --- |
| `ngo-admin` | `USR-ADMIN` (existing) | `NGO_ADMIN` |
| `shelter-manager` | `USR-MANAGER` (added) | `SHELTER_MANAGER` |
| `volunteer` | `USR-V1` (existing) | `VOLUNTEER` |
| `donor` | `USR-DONOR` (added) | `DONOR` |

All use `NGO-DEMO-001`. The populated demo table now has 65 business records,
including 11 users; the base seed remains 63 for backward compatibility. Stock,
donations, allocations, shelters and deliveries are unchanged. No Cognito
bindings or real Cognito users are created by the demo seed.

Local tokens are HS256-signed with a separate randomly generated local key,
fixed demo issuer/audience, expiration and token type. Only predefined synthetic
subjects are accepted. Production uses a different verification path and never
falls back to this key. Tokens are not refreshed; log in again after expiry.
Regenerating the key invalidates existing demo tokens.

### Exact PowerShell local setup and testing

Terminal 1, starting at the repository root (DynamoDB stays on **8001**):

```powershell
cd backend
npm.cmd ci
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TABLE_NAME = 'warmgrid-local'
npm.cmd run db:start
npm.cmd run db:setup
npm.cmd run db:seed
npm.cmd run auth:seed
npm.cmd run db:verify

# Generate the local key in memory; works in Windows PowerShell 5.1 and PowerShell 7.
$demoKeyBytes = New-Object byte[] 32
$demoKeyGenerator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$demoKeyGenerator.GetBytes($demoKeyBytes)
$demoKeyGenerator.Dispose()
$env:DEMO_TOKEN_SIGNING_KEY = [Convert]::ToBase64String($demoKeyBytes)
$env:AUTH_MODE = 'demo'
$env:LOCAL_DEMO_AUTH_ENABLED = 'true'
$env:NODE_ENV = 'development'
$env:AUTH_REQUIRED_SCOPES = ''
npm.cmd run dev
```

The demo server binds **127.0.0.1:5000**. Use that address, or localhost resolving
to IPv4; IPv6 localhost clients may need the explicit IPv4 URL. It verifies the
direct loopback address and local Host and ignores forwarded identity/host/IP
headers. Health remains public. Do not place this intentionally password-free
local tool behind a public reverse proxy or tunnel.

Terminal 2 (the signing key stays in terminal 1):

```powershell
$api = 'http://127.0.0.1:5000/api/v1'
Invoke-RestMethod "$api/health"
$login = Invoke-RestMethod -Method Post -Uri "$api/auth/demo-login" `
  -ContentType 'application/json' -Body '{"identityId":"ngo-admin"}'
$headers = @{ Authorization = 'Bearer ' + $login.data.accessToken }
Invoke-RestMethod "$api/auth/me" -Headers $headers
Invoke-RestMethod "$api/auth/permissions" -Headers $headers
# Select shelter-manager, volunteer or donor in another login to inspect its permissions.
# Missing Bearer auth returns 401:
curl.exe -i "$api/auth/me"
# Client-supplied roles return 400:
Invoke-RestMethod -Method Post -Uri "$api/auth/demo-login" `
  -ContentType 'application/json' -Body '{"identityId":"donor","role":"NGO_ADMIN"}'
```

Stop the HTTP server with Ctrl+C. To start the compiled server instead, run
`npm.cmd run build` and `npm.cmd start` with the same terminal-1 environment.
Do not print or paste `$login` or `$headers` into logs: they contain the token.

### Postman examples

Create a **local-only** environment with `base_url=http://127.0.0.1:5000/api/v1`:

1. POST `{{base_url}}/auth/demo-login`, Body → raw JSON
   `{ "identityId": "volunteer" }`, header `Content-Type: application/json`.
2. Save `data.accessToken` into a sensitive local `access_token` variable. A
   post-response script can use
   `pm.environment.set('access_token', pm.response.json().data.accessToken)`.
   Do not sync or export an environment containing tokens.
3. GET `{{base_url}}/auth/me` and `/auth/permissions`, Authorization → Bearer Token
   `{{access_token}}`. Verify VOLUNTEER and only its effective permissions.
4. Remove Authorization to observe 401; submit an extra `role` in the login body
   to observe 400. Health remains 200 with no token. Expired tokens return 401.

For future Cognito testing, obtain an access token from the configured Cognito
authorization flow instead of using demo-login. ID tokens are not accepted.

### Future Cognito deployment prerequisites

The validated SAM template now defines a retained Cognito User Pool, public
client with no secret, admin-controlled user creation, email verification and
recovery, a 12-character mixed-case/numeric/symbol password policy, optional
software-token MFA, a resource scope and managed-login domain. The client uses
authorization code flow (frontend must use PKCE), short access/ID token validity,
refresh token support and token revocation. No Cognito Admin API permissions or
production password store are added to Lambda.

Before any separately authorized deployment, choose an available, unique
`CognitoDomainPrefix`, real HTTPS callback/logout URLs and frontend CORS origins;
review email delivery and MFA requirements; and review the generated IAM/table
policies. SAM supplies the pool/client IDs, `AUTH_MODE=cognito`, demo disabled,
and `AUTH_REQUIRED_SCOPES=warmgrid-api/access`. No signing secret is deployed.
Health GET/HEAD and proxy preflight are public; other routes use the Cognito JWT
authorizer and Express verification. API Gateway also has a route throttle.
See [SAM HTTP API authorizers](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-property-httpapi-httpapiauth.html).

Provision identities in Cognito through an authorized operator process, then
conditionally bind each verified issuer/subject to an approved existing active
application user and organization. Set the user's database role intentionally;
no login creates membership. The internal provisioning method is tested locally,
but no production provisioning CLI or administration HTTP API is included.
Live Cognito pools, mail, OAuth redirects, IAM enforcement and deployment have
**not** been exercised in this phase.

### Security boundaries and frontend integration

- The frontend branch still has a local, editable three-role selector and no
  real token flow. Replace that selector as an authorization source. Read `/me`
  and `/permissions`, map canonical role strings to display labels, add a DONOR
  view when needed, and send an **access token** in the Bearer header. Do not send
  roles or organization IDs to grant membership. Existing CORS permits
  Authorization and exposes X-Request-ID for localhost ports 5173/5174.
- Prefer keeping access tokens in memory. Future Cognito login must handle PKCE,
  expiration, refresh/sign-out, 401 versus 403, and safe token storage. No refresh,
  logout, signup or production password endpoint is implemented here.
- Auth logs contain event name, request ID, provider or normalized failure code.
  They never contain passwords, tokens, headers, signing keys, subjects, names or
  request bodies. Error details and identity-binding fields are not returned.
- Rate limiting is bounded and per process/direct client address; the local
  demo endpoint is limited separately. Production multi-instance/user-specific
  abuse control needs a future distributed design. API Gateway-generated errors
  occur before Express and may have AWS envelopes/CORS behavior; the frontend
  must handle them as well as application envelopes.
- Signature verification is not a live revocation lookup. Cognito tokens can
  remain cryptographically valid until expiry after sign-out. Database membership
  disabling or binding revocation takes effect on the next authenticated request.
- Phase 04 adds assignment persistence and the management policies described below.
  Other business APIs and AI remain future work. No existing records, persistent
  volumes or test tables are deleted.

### Phase 03 checks

From `backend/`, in a clean terminal:

```powershell
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd test
npm.cmd run test:integration
npm.cmd run typecheck
npm.cmd run build
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
```

The new token tests run the real `aws-jwt-verify` library using generated RSA keys
and cached synthetic JWKS with network fallback disabled. Integration tests use
real DynamoDB Local, isolated retained tables and test-only guard routes. Neither
suite contacts a live Cognito pool. Existing 111 tests remain included.

### Phase 03 verification results and file manifest

Executed on 17 December 2026:

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Existing regression tests | 111 | 0 | 0 |
| New authentication unit/security tests | 87 | 0 | 0 |
| New authentication DynamoDB integration tests | 22 | 0 | 0 |
| **All tests** | **220** | **0** | **0** |

`npm test` ran 167 tests in five files. `npm run test:integration` ran 53 tests in
two files, including all 31 existing database integration tests. Typecheck,
production build and SAM validation with lint passed. The built HTTP server
passed health, demo login, profile and permissions smoke checks; its listener
was confirmed as 127.0.0.1:5000 and then stopped. DynamoDB remains on 8001.
Initial auth seeding inserted two users; repetition inserted zero. Verification
confirmed 65 total demo business records and unchanged inventory ledger totals.
No live Cognito service, IAM deployment, OAuth redirect, mail or cloud resources
were tested or created. The npm installation audit reported zero vulnerabilities.

Created 15 files:

- `src/auth/{cognito,demo-identities,demo-token,roles,service,types}.ts`
- `src/config/auth.ts`, `src/database/auth-demo.ts`
- `src/middleware/{auth,rate-limit}.ts`
- `src/repositories/identity-repository.ts`, `src/routes/auth.ts`
- `tests/auth.test.ts`, `tests/helpers/auth.ts`, `tests/integration/auth.test.ts`

Modified 15 files:

- `.env.example`, `README.md`, `package.json`, `package-lock.json`
- `scripts/database.ts`, `src/app.ts`, `src/config/env.ts`, `src/lambda.ts`
- `src/middleware/error-handler.ts`, `src/models/entities.ts`, `src/server.ts`, `src/types/express.d.ts`
- `tests/config.test.ts`, `tests/setup.ts`, `../infrastructure/template.yaml`

Added dependency: `aws-jwt-verify@5.2.1` (locked). No existing file or data was
deleted. Frontend and AI-engine files were not changed. No commit, push, merge or
deployment was performed.

## Phase 04 shelter and collection-centre APIs

All eleven endpoints below require Phase 03 Bearer authentication and use the
existing response envelopes. Public health, Cognito access-token verification,
loopback-only demo authentication, request IDs, CORS, Helmet and safe logging are
preserved. No extra dependencies, tables, indexes or deployed resources are needed.

| Method | Path | Authorized roles |
| --- | --- | --- |
| GET | `/api/v1/shelters` | NGO_ADMIN; SHELTER_MANAGER sees assigned records only |
| GET | `/api/v1/shelters/:id` | NGO_ADMIN; assigned SHELTER_MANAGER |
| POST | `/api/v1/shelters` | NGO_ADMIN |
| PATCH | `/api/v1/shelters/:id` | NGO_ADMIN; assigned SHELTER_MANAGER with field restrictions |
| PATCH | `/api/v1/shelters/:id/requirements` | NGO_ADMIN; assigned SHELTER_MANAGER |
| GET | `/api/v1/shelters/:id/shortages` | NGO_ADMIN; assigned SHELTER_MANAGER |
| GET | `/api/v1/collection-centres` | NGO_ADMIN |
| GET | `/api/v1/collection-centres/:id` | NGO_ADMIN |
| POST | `/api/v1/collection-centres` | NGO_ADMIN |
| PATCH | `/api/v1/collection-centres/:id` | NGO_ADMIN |
| GET | `/api/v1/collection-centres/:id/inventory` | NGO_ADMIN; read-only |

VOLUNTEER and DONOR receive 403 for management access. Managers cannot create
shelters, access centres, assign/clear managers, change capacity, change risk or
activate/deactivate records. Assigned managers may edit name/address/city/state,
area/coordinates, manually recorded temperature, occupancy, vulnerable count and
requirements. They can view an inactive assigned shelter but cannot edit it.
Admins can manage only their authenticated organization. Client `organizationId`,
`role`, timestamps, `isDemo`, creation fingerprints and other unknown fields are
rejected, never mass-assigned. Foreign/unassigned records have the same 404 as
missing records. NGO_ADMIN now also advertises `collection-centres:manage`.

### Schema compatibility and assignments

The existing ten logical entities and two GSIs remain. New optional persisted fields:

| Entity | Added fields |
| --- | --- |
| Shelter | address, city, state, maxCapacity, currentOccupancy, vulnerablePopulation, requirements, assignedManagerId, creationRequestHash |
| CollectionCentre | address, city, state, creationRequestHash |

`requirements` stores at most one entry per resource type with `requiredQuantity`
and `availableQuantity`. Computed incoming/shortage values are never accepted or
stored from client input. The six resource types remain BLANKET, JACKET, SWEATER,
GLOVES, SOCKS, OTHER. Writes normalize shelter requirements to all six resources.

Legacy shelter/centre records need no rewrite. Unknown legacy address/city/state,
capacity and vulnerable count return null. Legacy occupancy comes from `people`,
and BLANKET requirement/availability come from `needed`/`received`. Other missing
resources default to zero. The existing frontend projection functions are unchanged.
New management writes keep `people=currentOccupancy`, `needed=BLANKET required`
and `received=BLANKET available`. Existing `temp`, `risk`, `area`, `lat`, `lng` and
the other frontend fields stay present. `area` defaults to city on new records;
temperature defaults to 0 and risk to Low unless supplied. These are manual
administrative values, not measured weather or AI predictions.

An assignment is the shelter's `assignedManagerId` pointing to an active User
in the same tenant whose normalized database role is SHELTER_MANAGER. Admins use
PATCH to assign a user ID or null to clear it. The user/version/role and active
membership are checked again in the write transaction. Assigned-manager writes
also condition on the shelter's current owner and version. GSI candidates are
re-read before authorization, so an outdated index row cannot preserve old access.

`npm.cmd run management:seed` safely assigns existing synthetic `USR-MANAGER` to
synthetic shelter `SH-105` and creates two audit records. It refuses a different
existing assignment or non-demo/inactive prerequisites and does not reset stock,
requirements, users or history. Repetition is a no-op. The development dataset now
has **67 business records**, including three audit records; SH-105 has version 2.
The original 63-record seed and the two-user auth companion remain unchanged.

### Creation and update examples

POST `/api/v1/shelters` (JSON numbers must be numbers, not strings):

```json
{
  "id": "SH-POSTMAN-1",
  "name": "Fictional Riverside Shelter",
  "address": "10 Fiction Lane",
  "city": "Demo City",
  "state": "Demo State",
  "lat": 28.6,
  "lng": 77.2,
  "maxCapacity": 100,
  "currentOccupancy": 90,
  "vulnerablePopulation": 20,
  "risk": "High",
  "temp": 4,
  "status": "ACTIVE",
  "assignedManagerId": "USR-MANAGER",
  "requirements": [
    { "resourceType": "BLANKET", "requiredQuantity": 100, "availableQuantity": 20 },
    { "resourceType": "JACKET", "requiredQuantity": 50, "availableQuantity": 10 }
  ]
}
```

Creation returns 201 with `{success:true,message:"Shelter created",data:<record>}`.
The DTO contains all original frontend shelter fields plus the added profile,
status, manager, timestamps, version, isDemo, organizationId and calculated
requirements. It never returns the internal creation fingerprint.

`id` is optional; omitted IDs are generated. Supplying a stable ID enables safe
create retries: the same normalized payload from the same application user
returns 200 and the current record without another audit or overwrite. A different
payload/actor under that ID returns 409. The current record may have been updated
since creation; a retry does not reapply the original values.

PATCH `/api/v1/shelters/SH-POSTMAN-1`, using the latest returned version:

```json
{ "version": 1, "currentOccupancy": 125, "vulnerablePopulation": 25 }
```

PATCH `/api/v1/shelters/SH-POSTMAN-1/requirements`:

```json
{
  "version": 2,
  "requirements": [
    { "resourceType": "BLANKET", "requiredQuantity": 150 },
    { "resourceType": "JACKET", "availableQuantity": 15 }
  ]
}
```

Requirement patches merge by resource type and preserve omitted quantities and
resources. The general PATCH rejects `requirements`; use the dedicated endpoint.
Available quantities are physical shelter counts and do not mutate warehouse
stock. The demo verifier checks explicit BLANKET availability against its legacy
alias when present; untouched legacy records retain the original delivered-ledger
check. Donation/warehouse conservation checks remain unchanged.

New shelters require a non-empty name/address/city/state, valid coordinates and
positive integer maxCapacity. Occupancy and vulnerable population default to zero;
vulnerable population must not exceed current occupancy, including after merging
a partial patch. Occupancy above capacity is allowed for emergency reporting and
returns `overCapacity:true`; legacy unknown capacity returns `overCapacity:null`.
All quantities and versions are safe integers; resource quantities are non-negative,
and versions are positive. Names/area are limited to 200 characters, addresses to
500, city/state to 100, IDs to 128 allowed letters/digits/underscore/hyphen.
Empty patches, duplicate resource entries, unsupported resources, invalid status,
bad coordinates, unknown fields and invalid versions receive 400.

POST `/api/v1/collection-centres`:

```json
{
  "id": "CC-POSTMAN-1",
  "name": "Fictional Collection Hub",
  "address": "20 Fiction Lane",
  "city": "Demo City",
  "state": "Demo State",
  "lat": 28.6,
  "lng": 77.2,
  "status": "ACTIVE"
}
```

Creation returns 201 (200 for an identical stable-ID replay). PATCH takes a
positive `version` plus changed profile/status fields, for example
`{"version":1,"name":"Updated Fictional Hub"}`. Centre DTOs include profile,
timestamps, version and an `inventorySummary`. No input can create, replace or
adjust warehouse stock. No inventory write route exists.

GET `/api/v1/collection-centres/CC-1/inventory` returns `data` with centre ID,
six `resources` and `totals`. Every resource reports availableQuantity,
reservedQuantity, inTransitQuantity, receivedQuantity, distributedQuantity and
its inventory record version (null if no bucket exists). Missing buckets have
zero quantities. Unmodified CC-1 demo totals are:

```json
{
  "availableQuantity": 570,
  "reservedQuantity": 80,
  "inTransitQuantity": 0,
  "receivedQuantity": 680,
  "distributedQuantity": 30
}
```

### Shortage calculations and trusted incoming work

For each resource type:

```text
physicalShortage = max(0, requiredQuantity - availableQuantity)
netUnmetDemand = max(0, physicalShortage - confirmedIncomingQuantity)
```

Confirmed incoming comes from tenant-local RESERVED/IN_TRANSIT allocations for
that shelter, counted once per allocation ID. Matching Pending/In transit
deliveries corroborate work but are not added again. A confirmed allocation can
exist before its delivery row. Completed/cancelled/archived allocations are
excluded. Completed or mismatched linked deliveries suppress incoming credit;
orphan deliveries and foreign records never contribute. This conservative rule
does not invent receipts, alter historical records or use collection-centre stock
as shelter availability. Aggregate overflow fails with 409 rather than rounding.

GET `/api/v1/shelters/SH-101/shortages` returns this unchanged demo BLANKET entry
in `data.resources` (all six resource types are returned):

```json
{
  "resourceType": "BLANKET",
  "requiredQuantity": 180,
  "availableQuantity": 0,
  "confirmedIncomingQuantity": 80,
  "physicalShortage": 180,
  "netUnmetDemand": 100
}
```

### Search, indexes and pagination

Both list APIs accept `search` (case-insensitive name substring), `city`/`state`
(case-insensitive exact matches), `status=ACTIVE|INACTIVE`, `limit=1..100`
(default 25), and `cursor`. Shelters additionally accept case-sensitive
`risk=Critical|High|Moderate|Low`; centre risk filtering is invalid.

Status uses GSI1; otherwise shelter risk uses GSI2; otherwise the tenant/type
primary partition is queried. Additional filters and assignments are applied to
strongly re-read candidates. There are no unrestricted table scans. Scope-bound
cursors include query, tenant, application user, role, entity type and page size;
changing these or supplying malformed cursors returns 400. Lists use:

```json
{ "success": true, "message": "Shelters retrieved", "data": { "items": [], "nextCursor": null } }
```

`limit` bounds evaluated candidates, not guaranteed matches. A filtered page may
be empty with a non-null cursor: continue until nextCursor is null. GSIs may
temporarily omit recent records; canonical reads prevent stale owner access.
Legacy null city/state do not match location filters. Search is bounded filtering,
not full-text ranking. Shortages/summaries read organization-scoped work/inventory
partitions; a larger deployment will need targeted aggregate/index design.
Read queries are not multi-row point-in-time snapshots. See the
[DynamoDB Query behavior](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_Query.html).

### Atomic changes, safe deactivation and audit events

Every management write and its audit records are one conditional transaction.
Updates require the exact record version, increment it, retain createdAt and
set updatedAt. Current actor role/active membership, organization and any assigned
manager are checked at commit. A failed condition rolls back both data and audits.

Setting status to INACTIVE requires no unresolved RESERVED/IN_TRANSIT allocation
or Pending/In transit delivery for the shelter or centre. This includes unresolved
deliveries with broken links. Completed history is preserved. No cancellation or
resolution workflow is implemented; active work returns 409 instead of being changed.

The deactivation check reads a facility revision before querying work and validates
that revision in the status-change transaction. Existing allocation/delivery CRUD,
the pre-existing reservation helper and claim helper atomically advance
`ORG#<org>#TYPE#ManagementFence` / `<Shelter|CollectionCentre>#<id>` revision items
and check that existing parents are active. This closes new-work/reassignment
races between the query and commit. These are internal metadata items, not new
business entities or indexes. Future work writers must maintain this protocol.
Legacy low-level CRUD still tolerates missing references for backward compatibility;
it is not a public workflow API. Raw administrative writes can bypass application
invariants and must not substitute for these services.

Events are SHELTER_CREATED, SHELTER_UPDATED, SHELTER_REQUIREMENTS_UPDATED,
SHELTER_MANAGER_ASSIGNED (including clearing an assignment), SHELTER_DEACTIVATED,
COLLECTION_CENTRE_CREATED, COLLECTION_CENTRE_UPDATED and
COLLECTION_CENTRE_DEACTIVATED. Each audit records actorUserId, organizationId,
targetType/targetId, action, timestamp and normal metadata. Assign/deactivate
changes can generate the general update event plus their specific event.
Reactivation uses the general update event. No body, token or secrets are logged.

| Status | Relevant management error codes |
| --- | --- |
| 200 | Retrieval, update, or identical stable-ID create replay |
| 201 | Newly created record |
| 400 | INVALID_REQUEST, INVALID_MANAGER, INVALID_CURSOR |
| 401 | UNAUTHORIZED |
| 403 | FORBIDDEN |
| 404 | RESOURCE_UNAVAILABLE, NOT_FOUND |
| 409 | STALE_VERSION, RESOURCE_EXISTS, ACTIVE_WORK_EXISTS, BUSINESS_CONFLICT, INACTIVE_SHELTER, QUANTITY_OVERFLOW |

Conflicts and stale versions require re-reading before retrying. Internal DynamoDB
exceptions and stack traces are sanitized. Authentication rate limits retain 429.

### PowerShell verification and Postman

From `backend/`, with Docker Desktop available:

```powershell
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:start
npm.cmd run management:seed
npm.cmd run db:verify
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run smoke:management
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
```

For a fresh independent table, run db:setup, db:seed and auth:seed before
management:seed. None of these commands resets existing data. `smoke:management`
builds the production app, creates an isolated retained local table, generates
its own in-memory demo signing key, starts the compiled app on a free loopback
port, performs 21 actual authenticated HTTP checks and stops its listener. It
checks warehouse inventory before/after management operations and prints no tokens.

For interactive use, follow the Phase 03 PowerShell key-generation/demo-server
instructions above, keeping the endpoint at 8001. In a second terminal:

```powershell
$api = 'http://127.0.0.1:5000/api/v1'
$login = Invoke-RestMethod -Method Post -Uri "$api/auth/demo-login" `
  -ContentType 'application/json' -Body '{"identityId":"ngo-admin"}'
$headers = @{ Authorization = 'Bearer ' + $login.data.accessToken }
Invoke-RestMethod "$api/shelters?limit=25" -Headers $headers
Invoke-RestMethod "$api/shelters/SH-101/shortages" -Headers $headers
Invoke-RestMethod "$api/collection-centres/CC-1/inventory" -Headers $headers
$manager = Invoke-RestMethod -Method Post -Uri "$api/auth/demo-login" `
  -ContentType 'application/json' -Body '{"identityId":"shelter-manager"}'
$managerHeaders = @{ Authorization = 'Bearer ' + $manager.data.accessToken }
Invoke-RestMethod "$api/shelters/SH-105" -Headers $managerHeaders
```

In Postman use the local environment/Bearer flow documented above. Create with
the JSON examples, GET the latest version, then PATCH with that version. Inspect
requirements/shortages and read-only inventory. Log in as shelter-manager to view
only assigned shelters; a donor or volunteer gets 403. Reuse a stale version to
observe 409. Do not export token-bearing environments. The smoke command is the
reproducible write example that keeps development data isolated.

### Frontend integration differences and phase boundary

The frontend inspection used local `origin/feature/frontend` commit
`d6103cf06c87169159d2361abe0a4732729c3ee4` without switching branches. Its shelter
fields and existing pure projection functions remain compatible. The UI must
unwrap `response.data.data.items` for lists, follow nextCursor, send a verified
Bearer token, retain versions, use the new requirement payloads, and handle
400/401/403/404/409. Add a collection-centres endpoint constant and manager-scoped
screens when integrating; do not treat the local role selector as authorization.

The frontend's existing allocation mock adds pending deliveries to received. The
server's `received` is physical BLANKET availability and its netUnmetDemand already
accounts for incoming once. Use server net demand directly rather than adding
deliveries a second time. No frontend/AI-engine files changed. No donation
processing, warehouse mutation endpoint, allocation approval, volunteer claiming,
delivery workflow or AI implementation is added in Phase 04.

### Phase 04 verification results and files

Executed on 17 December 2026 against real DynamoDB Local on port 8001:

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Existing regression tests (files unchanged) | 220 | 0 | 0 |
| New management unit/authenticated HTTP tests | 79 | 0 | 0 |
| New management real database integration tests | 32 | 0 | 0 |
| **All Vitest tests** | **331** | **0** | **0** |

`npm test` passed 246 tests in six files; `npm run test:integration` passed 85 in
three files. Typecheck, production build and SAM validation with lint passed.
`npm run smoke:management` passed 21 actual HTTP requests using the compiled app,
real local demo authentication and an isolated retained table. Its loopback
listener was stopped and inventory before/after was identical.

Coverage includes conditional creation/replay, stale and concurrent updates,
manager assignment/access/revocation, manager-user races, both facility types,
read-only stock summaries, partial requirement updates, shortage/incoming rules,
validation/mass assignment, tenant and role isolation, pagination/filter scope,
activation/deactivation, atomic audit rollback and new-work/deactivation races.
No live Cognito, cloud IAM or AWS deployment was tested or performed.

Development demo verification passed before and after the assignment. Only SH-105
assignment metadata/version and two new audit records changed. The 18 warehouse
records, historical allocations and deliveries remained unchanged. Totals remain
1,270 received, 1,060 available, 80 reserved, 60 in transit and 70 distributed.
The management seed's second invocation returned `assigned:false` at version 2.

Created 12 files:

- `scripts/smoke-management.mjs`
- `src/controllers/management-controller.ts`, `src/database/management-demo.ts`
- `src/repositories/{management-repository,work-fences}.ts`
- `src/routes/management.ts`, `src/services/{management-calculations,management-service}.ts`
- `src/validators/management.ts`
- `tests/management.test.ts`, `tests/helpers/management.ts`, `tests/integration/management.test.ts`

Modified 11 files:

- `README.md`, `package.json`, `scripts/database.ts`, `src/app.ts`, `src/auth/roles.ts`
- `src/database/verify.ts`, `src/middleware/error-handler.ts`, `src/models/entities.ts`
- `src/repositories/{entity-repository,inventory-repository,delivery-repository}.ts`

No existing test file, projection function, frontend or AI-engine file was modified.
No new dependency was installed. Infrastructure definitions are unchanged and
were validated locally; existing proxy authorization and ORG-scoped transaction
permissions support these APIs and metadata. No files, development records,
volumes or test tables were deleted. No commit, push, merge or deployment occurred.

## Phase 05: donations and transaction-safe inventory

This section is the current donation/inventory contract. Earlier phase sections
retain their historical results. All endpoints use existing Bearer authentication,
tenant membership, demo restrictions, rate limits, no-store headers and response
envelopes. Business routes remain unavailable when authentication is disabled.

### Endpoints and permissions

| Method and path under `/api/v1` | Access | Result |
| --- | --- | --- |
| POST `/donations` | NGO_ADMIN, DONOR | 201, pending donation; optional Idempotency-Key |
| GET `/donations` | NGO_ADMIN, DONOR | Organization donations for admins; owned donations for donors |
| GET `/donations/:id` | NGO_ADMIN, owning DONOR | Donation and compatible donor/centre display fields |
| POST `/donations/:id/receive` | NGO_ADMIN | 200, atomic receipt; optional Idempotency-Key |
| POST `/donations/:id/cancel` | NGO_ADMIN, owning DONOR | 200, cancellation without stock mutation |
| GET `/inventory` | NGO_ADMIN | Paginated existing stock buckets |
| GET `/inventory/summary` | NGO_ADMIN | Totals over **all** matching buckets/pages |
| GET `/inventory/transactions` | NGO_ADMIN | Paginated movement history |
| GET `/inventory/low-stock` | NGO_ADMIN | Buckets at/below configured available-stock threshold |
| GET `/collection-centres/eligible` | NGO_ADMIN, DONOR | Active centre directory without stock/management metadata |

SHELTER_MANAGER retains existing assigned-shelter permissions and gains no
collection-centre stock access. VOLUNTEER has no donation/inventory access.
There is no direct stock-editing API. Foreign records and other donors' records
return the same 404 as missing records.

### Lifecycle, validation and historical compatibility

New donations start as PENDING. Only `PENDING -> RECEIVED` and
`PENDING -> CANCELLED` are allowed; both destinations are terminal. Creating or
cancelling never changes inventory. New donations and receipts require an ACTIVE
tenant-local centre; cancellation remains possible after centre deactivation.

Legacy PLEDGED remains valid in storage and is treated as pending for transitions
and `status=PENDING` filtering. The API projects it as status PENDING with
legacyStatus PLEDGED; the exact `status=PLEDGED` filter also works. Existing
RECEIVED donations are never replayed into stock. Unknown legacy ownership,
receipt and cancellation metadata returns null. Display names never establish
ownership: donors cannot access legacy rows without their donorId. Admins can
manage those rows. No historical movements or timestamps are manufactured.

POST accepts collectionCentreId, resourceType, quantity and optional notes.
An admin may also select donorId for an ACTIVE tenant-local DONOR; their
role/version/membership is checked in the transaction. Otherwise ownership is
the actor. DONOR requests must omit donorId entirely. The server derives
organization, donor identity/name, ID, status, timestamps, version and isDemo.
Unknown/privileged fields are rejected, including on action requests.

New quantities are JSON integers from 1 through 1,000,000. Resources are BLANKET,
JACKET, SWEATER, GLOVES, SOCKS and OTHER. Notes are trimmed and limited to 2,000
characters. IDs retain the existing 1–128 character letters/digits/underscore/
hyphen validation. Totals and versions must remain safe integers. Actions accept
an empty object or no body. Negative inventory quantities are rejected.

### Schema, accounting and transactions

The existing single table, tenant/type keys and two GSIs are reused. Donation
adds optional donorId, notes, receivedAt, receivedBy and cancelledAt. AuditLog
adds optional correlationId. Inventory storage and historical categories remain:

```text
receivedQuantity = availableQuantity + reservedQuantity
                 + inTransitQuantity + distributedQuantity
```

API aliases are totalReceivedQuantity=receivedQuantity and
lastUpdatedAt=updatedAt. There is no separate adjustment balance in this schema;
future adjustments must define balanced accounting explicitly. Existing stock is
never recomputed from donations. Frozen/archived buckets cannot be overwritten
or silently initialized again.

One DynamoDB TransactWrite performs the conditional pending/version donation
update, ACTIVE organization/actor role/membership checks, ACTIVE centre check,
conditional inventory increment, movement, audits and persistent keyed result.
Missing inventory is inserted under attribute_not_exists with the other stock
categories zero. Existing buckets require the exact version and ACTIVE status.
Available and received increase by the donation quantity; every other stock
category is preserved. Failure rolls back all affected records together.

Inventory contention triggers fresh reads/recomputation and up to 12 attempts
with short exponential delay/jitter (about 110 ms maximum per delay). Different
donations can safely increment one bucket without lost updates. Donation
status/version prevents duplicate receipt even under different keys. Concurrent
cancel/receive has one winner. Exhausted contention returns sanitized 409.
Privileged raw database writers must follow the same version/accounting protocol.

Audits are DONATION_CREATED, DONATION_CANCELLED, DONATION_RECEIVED and
INVENTORY_INCREASED. Receipt writes the last two atomically; the stock audit
targets the inventory bucket. Fields include actorUserId, organizationId,
targetType/targetId, timestamp and correlationId. Request logs/audits do not
contain bodies, donation notes, credentials or tokens.

InventoryMovement is independently validated in the existing table at
`ORG#<org>#TYPE#InventoryMovement` / `<timestamp>#<movementId>` without extending
or reseeding the legacy ten-entity demo registry. Fields are movementId,
organizationId, centreId, resourceType, movementType, quantity, donationId,
actorId, timestamp and correlationId. Receipt uses donation ID as movementId.
Only DONATION_RECEIVED is written now; supported future categories are
STOCK_RESERVED, RESERVATION_RELEASED, PICKED_UP, DELIVERED, RETURNED and ADJUSTMENT.

### Persistent idempotency and retries

Send a fresh Idempotency-Key per intended creation or receipt and keep it across
retries. Keys are 1–128 ASCII letters/digits/dot/underscore/colon/hyphen, starting
with a letter/digit. Multiple header instances are rejected. CORS allows the
header. Without a key, each creation is a new donation; reliable create retries
require a key. An unkeyed or differently keyed repeat receipt returns 409.

Keys are scoped to organization, actor and operation; receipt scope includes
donation ID. SHA-256 fingerprints use normalized payloads and canonical field
order. Matching keyed retries return the original status and response data,
including a creation's original PENDING result after later receipt. Conflicting
valid creation payloads return 409 IDEMPOTENCY_MISMATCH. Invalid/privileged bodies
fail validation with 400 before replay lookup. Receipt's only valid body is empty.

`ORG#<org>#TYPE#Idempotency` / `<scope hash>` stores fingerprint, timestamp and
successful result in the same transaction. Concurrent duplicates produce one
donation/create audit, or one receipt movement and stock increment. Fresh
service/process instances read the same durable result. An uncertain commit
response can be retried using the same key; do not switch keys to recover a create.
Retention is currently **indefinite**, with no TTL/eviction. Any future cleanup
must explicitly address duplicate risk and the organization's privacy/storage
policy. Keep personal information and secrets out of keys/correlation IDs.

### Low stock, queries and consistency

Low stock means `availableQuantity <= threshold`. Set startup configuration:

```powershell
$env:INVENTORY_LOW_STOCK_DEFAULT = '10'
$env:INVENTORY_LOW_STOCK_OVERRIDES = '{"BLANKET":20,"CC-1:BLANKET":30}'
```

Precedence: centre/resource override, resource override, default. Thresholds are
integers from 0 through 1,000,000. Fallback **10** is a demonstration setting,
not a humanitarian standard; choose organizational operating thresholds.
Monitoring never mutates stock. Inventory/low-stock lists cover persisted
buckets, including zero quantities. A centre with no bucket remains untracked
until first receipt; it is not reported as measured zero stock. The existing
Phase 04 centre projection retains its six-resource zero defaults.

Lists use `data:{items:[],nextCursor:null}` and accept limit=1..100 (default 25)
and cursor. Follow every cursor, including after empty filtered pages. Cursors
are bound to tenant, actor, role, endpoint, filters and page size.

| Resource | Additional allowed filters |
| --- | --- |
| Donations | status, collectionCentreId, resourceType, from, to |
| Inventory, summary, low-stock | collectionCentreId, resourceType, availability=AVAILABLE or OUT_OF_STOCK, lowStock=true or false |
| Movements | collectionCentreId, resourceType, donationId, movementType, from, to |
| Eligible centres | none |

Dates are inclusive UTC ISO timestamps, compared by instant regardless of
fractional precision; they filter donation createdAt or movement timestamp.
Unknown filters, malformed cursors and inverted ranges return 400. Summary
accepts but ignores limit and traverses every database page; it rejects cursor.
Summary returns both receivedQuantity and totalReceivedQuantity.

Phase 05 uses strongly consistent organization/type primary-partition Queries,
without scans or GSI lag. Filters/ownership apply within bounded candidate pages;
limit bounds evaluated rows, not guaranteed matches. Multi-row/page reads are
not point-in-time snapshots during concurrent writes. Records inserted before
a cursor can require restarting pagination. Summaries/history traverse tenant
partitions; larger deployments need targeted indexes and maintained aggregates.

Errors retain `{success:false,message,error:{code,requestId}}`: 400 validation,
401 authentication, 403 role denial, 404 missing/inaccessible records, 409
DONATION_CONFLICT, IDEMPOTENCY_MISMATCH, INACTIVE_CENTRE, INVENTORY_FROZEN or
QUANTITY_OVERFLOW. Existing authentication rate limits retain 429. Unexpected
errors return sanitized 500; DynamoDB internals are never exposed.

### Examples and frontend integration

POST `/api/v1/donations` with a Bearer token and
`Idempotency-Key: donation-example-001`:

```json
{"collectionCentreId":"CC-1","resourceType":"BLANKET","quantity":50,"notes":"Winter blankets"}
```

201 response excerpt (the full DTO also includes server metadata):

```json
{"success":true,"message":"Donation registered","data":{"id":"generated-uuid","donorId":"USR-DONOR","donor":"Demo Donor","centre":"Demo Collection Centre 1","quantity":50,"status":"PENDING","version":1,"receivedAt":null,"receivedBy":null,"cancelledAt":null}}
```

POST `/donations/<id>/receive` with `{}` and a new key returns 200 with RECEIVED,
receivedAt, receivedBy and version 2. Cancellation is POST `/donations/<id>/cancel`
with `{}`. Replayed keyed creation returns 201; keyed receipt returns 200.

Inspected via git show without fetching/checking out: frontend/src/api.ts,
data.ts and donation/stock logic in main.tsx at local origin/feature/frontend
`d6103cf06c87169159d2361abe0a4732729c3ee4`. DTOs preserve id/donor/quantity/centre;
the pure toFrontendDonation projection is unchanged. The frontend must configure
VITE_API_BASE_URL=`http://localhost:5000/api/v1`, send verified Bearer tokens,
unwrap response.data.data (and .items for lists), follow nextCursor, retain
idempotency keys for retries, and add receipt/cancel/eligible-centre/inventory
endpoint definitions. Send centre IDs/resource types, omit free-text donor and
privileged fields, replace local stock mutations and refresh stock only after
receipt. A pending donation never adds available stock. The UI role selector is
not authentication. Handle the standard 400/401/403/404/409 responses.
No frontend/AI-engine files, allocation, claiming, delivery or AI workflows changed.

### PowerShell verification

From backend, using the existing DynamoDB Local on **8001**:

```powershell
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:verify
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run smoke:management
npm.cmd run smoke:donations
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
npm.cmd run db:verify
```

Tests create unique retained local tables and seed only those tables, leaving
development records untouched. Smoke tests use the compiled app, ephemeral
loopback listeners and in-memory signing keys; they print no tokens and close
their listeners. No cloud resources, deployment, live Cognito or IAM execution
is tested/performed. The sample .env uses port 8001; older local tool defaults
remain backward compatible, so always set the endpoint/test endpoint explicitly.

For an already configured local demo server (Phase 03 signing setup above):

```powershell
$api = 'http://127.0.0.1:5000/api/v1'
$login = Invoke-RestMethod -Method Post -Uri "$api/auth/demo-login" `
  -ContentType 'application/json' -Body '{"identityId":"donor"}'
$headers = @{ Authorization = 'Bearer ' + $login.data.accessToken; 'Idempotency-Key' = [guid]::NewGuid().ToString() }
Invoke-RestMethod "$api/collection-centres/eligible" -Headers $headers
$donation = Invoke-RestMethod -Method Post -Uri "$api/donations" -Headers $headers `
  -ContentType 'application/json' -Body '{"collectionCentreId":"CC-1","resourceType":"BLANKET","quantity":50}'
$admin = Invoke-RestMethod -Method Post -Uri "$api/auth/demo-login" `
  -ContentType 'application/json' -Body '{"identityId":"ngo-admin"}'
$adminHeaders = @{ Authorization = 'Bearer ' + $admin.data.accessToken; 'Idempotency-Key' = [guid]::NewGuid().ToString() }
Invoke-RestMethod -Method Post -Uri "$api/donations/$($donation.data.id)/receive" `
  -Headers $adminHeaders -ContentType 'application/json' -Body '{}'
Invoke-RestMethod "$api/inventory/summary" -Headers $adminHeaders
Invoke-RestMethod "$api/inventory/transactions?donationId=$($donation.data.id)" -Headers $adminHeaders
```

Interactive examples perform an intentional receipt in the configured table.
Use smoke:donations for verification that preserves the 67 development records.
See [PHASE05_REPORT.md](../docs/reports/backend/PHASE05_REPORT.md) for executed results and the file list.

## Phase 06: allocation, reservation and changing demand

All allocation endpoints use the existing authentication/RBAC middleware,
organization scoping, response envelopes and sanitized errors. Disabled auth
retains the health-only mode. No frontend, AI, claiming, pickup or completion
workflow is implemented. See [PHASE06_REPORT.md](../docs/reports/backend/PHASE06_REPORT.md) for the
executed regression, concurrency and smoke results and files in this phase.

### API and permissions

| Method and path under `/api/v1` | Roles | Behavior |
| --- | --- | --- |
| POST `/allocations` | NGO_ADMIN | Create an unreserved proposal, 201 |
| GET `/allocations` | NGO_ADMIN, SHELTER_MANAGER | Organization/assigned-shelter list |
| GET `/allocations/review-required` | NGO_ADMIN, SHELTER_MANAGER | Same scope, only allocations needing review |
| GET `/allocations/:id` | NGO_ADMIN, assigned manager | Allocation and current review indicators |
| GET `/allocations/:id/validate` | NGO_ADMIN, assigned manager | Current authoritative stock/demand validation |
| POST `/allocations/:id/approve` | NGO_ADMIN | Reserve stock and create delivery atomically, 200 |
| POST `/allocations/:id/reject` | NGO_ADMIN | Reject a proposal, 200 |
| POST `/allocations/:id/cancel` | NGO_ADMIN | Cancel proposal or eligible approval, 200 |

DONOR and VOLUNTEER have no allocation access. Managers cannot propose, approve,
reject or cancel; validate hides warehouse stock quantities/versions from them.
Cleared shelter assignments revoke access. Missing/foreign/unassigned resources
return the same 404. No unrestricted stock mutation route is added.

### Contracts and lifecycle

POST a manual proposal (stock and demand are assessed by the server):

```json
{"shelterId":"SH-101","collectionCentreId":"CC-1","resourceType":"BLANKET","quantity":50,"priorityScore":20,"explanation":"Manual NGO proposal"}
```

priorityScore is optional (0..100, default 0); explanation is optional (trimmed,
max 2,000 characters). Quantity is an integer 1..1,000,000. The six existing
resource types and ID validation apply. Unknown/privileged fields, including
organizationId, inventory values, status, createdBy and recommendationSource,
are rejected. HTTP proposals always use MANUAL. The internal service's typed
TrustedRecommendationSource parameter supports future trusted AI adapters;
it is never sourced from HTTP input, and no AI model/algorithm is implemented.

New allocation states:

```text
PROPOSED -> APPROVED -> CANCELLED (only an unassigned pending delivery)
PROPOSED -> REJECTED
PROPOSED -> CANCELLED
```

IN_TRANSIT and DELIVERED are retained for future workflows/historical records.
Rejected/cancelled allocations cannot be approved; delivered or in-transit work
cannot be cancelled here. Repeated unkeyed transitions conflict. Proposal and
rejection/cancellation of a proposal never mutate stock or create deliveries.
Proposal creation requires existing ACTIVE tenant-local shelter/centre, but may
record a quantity that current stock/demand cannot support; validate explains
why it cannot be approved. Approval always checks fresh server-side values.

GET validate returns allocationId/version, current requirementVersion, stock
version/available quantity for admins, physicalShortage, confirmedIncomingQuantity,
netUnmetDemand, review, reasons, eligibleForApproval and canApprove. A GET result
is advisory: the mutation revalidates and conditions every relevant record.

Approval body, using the latest proposal version and validated requirement revision:

```json
{"version":1,"requirementVersion":1}
```

If requirements changed since proposal creation, read validate/review and
explicitly acknowledge the **current** requirementVersion:

```json
{"version":1,"requirementVersion":2,"acknowledgeRequirementChange":true}
```

Acknowledgement never bypasses stock/demand, active facility or version checks.
If the unchanged proposal quantity no longer fits, reject/cancel it and propose
the reviewed quantity. No quantity-edit endpoint is exposed in this phase.

Reject/cancel body:

```json
{"version":2,"reason":"NGO reviewed reduced demand"}
```

Reason is trimmed, required, 1..1,000 characters. Cancellation of approved stock
requires exactly one matching PENDING/legacy Pending delivery, no volunteerId,
and sufficient active reserved inventory. Claimed, picked-up and transit tasks
cannot release stock. Approval/release create STOCK_RESERVED/RESERVATION_RELEASED
movements with allocationId, centre/resource, quantity, actor, time and correlation.

Responses keep `{success:true,message,data}`. Allocation data includes persisted
fields plus allocationId=id, centreId=collectionCentreId, centre name, compatible
`{shelter:<existing frontend shelter shape>,quantity}`, legacyStatus, review,
reviewRequired, suggestedReleaseQuantity and suggestedReassignmentQuantity.
Unknown legacy metadata is null. Each review includes revision/reasons/explanation,
combined excess and requiresNgoApproval. Example approval response excerpt:

```json
{"success":true,"message":"Allocation approved","data":{"id":"generated-uuid","allocationId":"generated-uuid","status":"APPROVED","quantity":50,"version":2,"requirementVersion":1,"inventoryVersion":2,"approvedBy":"USR-ADMIN","deliveryId":"DL-generated-uuid","reviewRequired":false}}
```

### Schema and transaction design

Existing tables, indexes and records are retained; no migration/backfill is run.
Allocation adds optional priority/source/explanation, actor/decision metadata,
requirementVersion, inventoryVersion and deliveryId. Shelter adds optional
requirementVersion. New shelters start at revision 1; old shelters use their
current record version until their first managed write records that revision.
Requirement/physical-availability edits increment it; profile edits preserve it.
Shelter shortages now also return this revision.

Legacy RESERVED allocations remain unchanged in storage and count as approved
incoming; API status is APPROVED with legacyStatus RESERVED. Existing Pending,
In transit and Delivered delivery records remain valid. New deliveries use
PENDING with omitted volunteerId; cancellation writes CANCELLED. Additional
canonical future states are accepted without implementing their workflows.
The frontend projection maps canonical PENDING to legacy Pending.

InventoryMovement now permits allocationId and optional donationId, requiring
the appropriate reference for donation/reservation/release categories. Existing
donation movement rows are unchanged. Inventory history accepts allocationId
as an additional filter. No historical movements or receipt totals are invented.

Approval atomically conditions proposal status/version, ACTIVE current actor and
organization, current shelter version/status, centre version/status and stock
version/available quantity; advances the shelter commitment guard; writes the
allocation, inventory, deterministic `DL-<allocationId>` pending delivery,
one reservation movement, three audits and any persistent keyed result.
Cancellation conditionally releases reserved stock, cancels the matching pending
unassigned delivery, changes allocation state, advances guards and writes release
movement/audits/result in the same transaction. Each item has one transaction
action: conditions are combined with updates/puts on that item.

```text
Approval Q:      available -= Q; reserved += Q
Cancellation Q:  available += Q; reserved -= Q
received = available + reserved + inTransit + distributed  (always preserved)
```

received/inTransit/distributed do not change in these operations. Missing/frozen
stock, insufficient quantities and unsafe versions fail without partial effects.

### Demand consistency, requirement changes and review

Approval reuses Phase 04 calculateShortages. APPROVED, legacy RESERVED and
IN_TRANSIT allocations are each counted once; linked deliveries corroborate
them and never add another incoming quantity. Broken/duplicate commitments or
active orphan deliveries block new approvals for that shelter/resource and
require review, rather than granting demand credit from inconsistent records.

Before strong organization/type allocation/delivery Queries, the service reads
the shelter's existing ManagementFence revision strongly. The transaction compares
and increments that revision in one Update. Approval and cancellation atomically
change the allocation rows that represent confirmed incoming. Existing legacy
allocation/delivery writers also advance the fence, so changes during validation
invalidate its snapshot. Primary queries traverse all pages; no GSI is used for
demand correctness and no unrestricted Scan is used. A changed stock version or
guard causes fresh reads and bounded retries (12 attempts, jittered short delay).

The shelter's exact record-version condition serializes approval with requirement
edits. If reduction commits first, stale approval fails. If approval commits first,
a later reduction leaves the approval intact and exposes excess for review.
Different centres share the shelter guard; different shelters share the exact
inventory version when they compete for a bucket. Both oversubscription races
are protected by the conditional transaction.

Review is calculated from current authoritative requirements, shelter availability,
combined incoming and delivery state. A revision change flags outdated proposals
and commitments. Combined excess is max(0, incoming - physicalShortage).
For demand 100 / approval 80 / revised demand 40, review reports excess 40 and
does not change inventory, allocation or delivery. Suggestions distribute that
single excess deterministically: releasable allocations first, then lower
priority, newer creation time and ID. Locked quantities suggest reassignment
instead of release. Suggestions summed across allocations never duplicate the
group's excess for a stable snapshot. No release/reassignment happens automatically.

The NGO must review and explicitly cancel eligible allocations or make replacement
proposals. Cancellation releases the **full** allocation; partial cancellation
and delivery reassignment are future workflows. Never return physically picked-up
or transit stock through this endpoint. Read/reporting results across requests
are not an immutable snapshot during concurrent changes; always revalidate actions.
Future workflow writers must preserve the guard/version protocol. Foundation
CRUD/reserve/claim primitives remain internal compatibility helpers and are not
substitutes for the authenticated Phase 06 business service.

### Idempotency, query behavior and errors

All four POST operations support the Phase 05 Idempotency-Key format and durable
storage family: scope organization + actor + allocation operation/ID + key, canonical
request fingerprint, result in the same transaction, indefinite retention. Use
the same key/body after a lost response. Matching retries return the original
status/data even after later changes; a mismatched valid payload returns 409.
Without a key, repeated creation is a new proposal. State conditions still prevent
duplicate reservation, delivery, movement and release under different/no keys.

List/review filters: status, shelterId, collectionCentreId, resourceType, inclusive
UTC from/to timestamps, limit 1..100 (default 25), cursor. status APPROVED includes
legacy RESERVED; exact RESERVED also works. Cursors are tenant/actor/role/filter/
page-size/endpoint bound. Follow nextCursor until null, including empty filtered
pages. Reviews consider all commitments even when the list is filtered/paginated.
Primary reads are individually strong; multi-record/pages are not one snapshot.
Tenant-wide work queries/review calculations need targeted indexes/aggregates for
larger deployments, and guard contention is shared by work for one shelter.

Stable 409 codes include INSUFFICIENT_STOCK, INSUFFICIENT_DEMAND,
ALLOCATION_ALREADY_APPROVED, ALLOCATION_ALREADY_CANCELLED, ALLOCATION_REVIEW_REQUIRED,
STALE_REQUIREMENT_VERSION, STALE_VERSION, DELIVERY_ALREADY_CLAIMED,
INVALID_ALLOCATION_TRANSITION, INACTIVE_SHELTER, INACTIVE_CENTRE, INVENTORY_FROZEN,
IDEMPOTENCY_MISMATCH, ALLOCATION_CONFLICT and QUANTITY_OVERFLOW. Invalid bodies,
keys, queries and cursors return 400; auth/role/resource errors retain 401/403/404.
Unanticipated failures are sanitized 500 with no raw AWS exception details.

Audits: ALLOCATION_CREATED, ALLOCATION_APPROVED, ALLOCATION_REJECTED,
ALLOCATION_CANCELLED, STOCK_RESERVED, RESERVATION_RELEASED, DELIVERY_CREATED and
DELIVERY_CANCELLED. Actor/organization/target/time/correlation are recorded
transactionally without logging bodies, tokens or personal contact information.

### Frontend integration and verification

Inspected local origin/feature/frontend at
`d6103cf06c87169159d2361abe0a4732729c3ee4` via git show without checkout/fetch:
api.ts, data.ts and main.tsx. planAllocation currently returns `{shelter,quantity}`
and the local commit deducts stock/adds Pending deliveries. The new projection
preserves that plan shape. The UI must replace those local mutations with proposal
and explicit NGO approval, unwrap response.data.data, use the versioned API/Bearer
auth, persist retry keys, retain allocation and requirement versions, and refresh
inventory/shortages only after successful approval/cancellation. Server incoming
already includes deliveries once; do not add it again to physical received.
Display review explanations/suggestions and require administrator acknowledgement
for changed proposals. Handle 409 by rereading validate rather than silently
retrying with a new body/key. Cancellation needs reason/latest version; cancelled
tasks must be excluded from pending queues or shown in a new cancelled view.
No existing frontend file is modified, and live UI integration remains pending.

Run from backend in PowerShell; all new writes use isolated retained test tables:

```powershell
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:verify
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run smoke:management
npm.cmd run smoke:donations
npm.cmd run smoke:allocations
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
npm.cmd run db:verify
```

With a configured local demo server and an admin token in $headers, an interactive
proposal/approval can be tested as follows. These commands are intentional writes
to that server's configured table; use smoke:allocations to preserve demo totals.

```powershell
$api = 'http://127.0.0.1:5000/api/v1'
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
$a = Invoke-RestMethod -Method Post -Uri "$api/allocations" -Headers $headers `
  -ContentType 'application/json' -Body '{"shelterId":"SH-101","collectionCentreId":"CC-1","resourceType":"BLANKET","quantity":50}'
$v = Invoke-RestMethod "$api/allocations/$($a.data.id)/validate" -Headers $headers
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
$body = @{ version = $a.data.version; requirementVersion = $v.data.requirementVersion } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$api/allocations/$($a.data.id)/approve" `
  -Headers $headers -ContentType 'application/json' -Body $body
Invoke-RestMethod "$api/allocations/review-required" -Headers $headers
```

## Phase 07: volunteers, delivery custody and destination reassignment

All new APIs use existing Bearer authentication, active organization membership,
trusted database roles, request correlation, response envelopes and no-store
headers. Disabled authentication retains health-only behavior. No frontend,
AI algorithm, cloud resource or deployment is added. Executed results and the
complete file list are in [PHASE07_REPORT.md](../docs/reports/backend/PHASE07_REPORT.md).

### Volunteer API

| Method and path under `/api/v1` | Access |
| --- | --- |
| GET `/volunteers` | NGO_ADMIN; paginated directory |
| GET `/volunteers/me` | VOLUNTEER; trusted current profile |
| GET `/volunteers/:id` | NGO_ADMIN or the same volunteer |
| PATCH `/volunteers/me/availability` | VOLUNTEER only |
| GET `/volunteers/me/deliveries` | VOLUNTEER; own nonterminal tasks, including FAILED custody |
| GET `/volunteers/me/history` | VOLUNTEER; own recorded task events |

Profiles expose id/volunteerId, trusted userId/organizationId, name, availability,
activeDeliveryId, custodyDeliveryId, completedDeliveryCount, timestamps and version.
Availability is AVAILABLE, BUSY or OFFLINE. Legacy INACTIVE projects as OFFLINE
with legacyStatus INACTIVE and cannot self-reactivate. Unknown old completed
counts are calculated from existing delivered rows; no history is manufactured.

Availability request:

```json
{"version":1,"availability":"OFFLINE"}
```

Only AVAILABLE/OFFLINE can be requested. While BUSY, this changes the preference
for after the task, keeping BUSY, assignment and custody intact. Completion,
unclaim and physical return restore that preference. Clients cannot set BUSY,
assignment/custody IDs, completed counts, role or organization. Versions and
Idempotency-Key protect availability changes just like delivery operations.

### Delivery endpoints and permissions

| Method and path under `/api/v1/deliveries` | Access/behavior |
| --- | --- |
| GET `/` | Admin organization scope; manager assigned shelters; volunteer own/eligible pending tasks |
| GET `/available` | Same read scope, only eligible unassigned pending bundles |
| GET `/review-required` | Same scope; volunteers see their own affected tasks |
| GET `/:id` | Admin, assigned shelter manager, assigned volunteer or minimal eligible pending preview |
| POST `/:id/claim` | VOLUNTEER only |
| POST `/:id/unclaim` | Assigned volunteer before pickup |
| POST `/:id/pickup` | Assigned volunteer requests; NGO_ADMIN confirms physical handoff |
| POST `/:id/start-transit` | Assigned volunteer |
| POST `/:id/complete` | Assigned volunteer requests; assigned shelter manager or NGO_ADMIN confirms receipt |
| POST `/:id/fail` | Assigned volunteer after pickup |
| POST `/:id/return` | Assigned volunteer requests; NGO_ADMIN confirms physical return |
| POST `/:id/reassign` | NGO_ADMIN only; whole-bundle destination change/reconfirmation |
| GET `/:id/history` | Admin/current assigned manager/own volunteer; no pre-assignment access |
| GET `/:id/alternatives` | Same participant scope; eligible whole-bundle target suggestions |

DONOR has no volunteer/delivery access. Managers cannot claim, unclaim, pick up,
return or reroute tasks. Volunteer identity is derived from the authenticated
user's unique tenant-local profile, never from request fields. Before assignment,
volunteers see only ID, resource/quantity, state/revision, shelter/centre names
and area, eligibility and review indication. Addresses, coordinates, internal
allocation/organization IDs, assignment and detailed history are hidden. Other
volunteers' assigned tasks and foreign/unassigned manager resources return 404.

### State machine and explicit handoff confirmation

```text
PENDING -> CLAIMED -> PICKED_UP -> IN_TRANSIT -> DELIVERED
             |
             +-> PENDING       (volunteer withdrawal; stock stays reserved)

PICKED_UP or IN_TRANSIT -> FAILED -> RETURNED
PENDING -> CANCELLED            (existing Phase 06 allocation cancellation)
```

DELIVERED, CANCELLED and RETURNED are terminal. No arbitrary status-update API is
provided. All action bodies require current delivery version and destinationRevision:

```json
{"version":2,"destinationRevision":1}
```

Pickup/complete/return use a request-and-confirm protocol on the same endpoint:

1. The assigned volunteer sends the body above (confirm omitted/false). This
   records a confirmation request, history/audit and a new delivery version;
   it does not move inventory or release custody.
2. The authorized recipient/centre actor explicitly confirms the physical handoff
   with the latest version and `confirm:true`:

```json
{"version":3,"destinationRevision":1,"confirm":true}
```

Pickup/return confirmation requires NGO_ADMIN; completion accepts NGO_ADMIN or
the destination's current assigned SHELTER_MANAGER. A volunteer cannot confirm
their own handoff. An administrator cannot initiate pickup without the assigned
volunteer's request. Confirmation checks the current assignment, destination,
requesting user and all relevant versions transactionally. This is an authorized
physical-handoff attestation workflow, not GPS tracking or external proof of receipt.

Pickup requires an approved allocation, active/valid facilities, reserved stock
and resolved destination review. It moves stock once, marks allocation IN_TRANSIT,
records PICKED_UP and establishes custody. start-transit records its timestamp and
IN_TRANSIT state without moving stock again. Completion requires IN_TRANSIT,
the current destination and resolved review. It atomically marks allocation/task
delivered, increases shelter resource availability, ends incoming commitment,
releases assignment/custody and increments completedDeliveryCount once. Shelter
requirements/availability revision advances with the physical receipt.

Failure body (PICKED_UP or IN_TRANSIT only):

```json
{"version":5,"destinationRevision":1,"reason":"Road access blocked"}
```

Failure retains allocation IN_TRANSIT, stock in transit, volunteer BUSY and custody.
It records reason/time, assigned volunteer, resource details and original/current
destination. Only a confirmed physical return moves stock back to available,
cancels the allocation's remaining commitment and ends custody/assignment.
FAILED cannot be unclaimed, completed or rerouted in this phase; use physical return.

### Inventory accounting and atomic claiming

| Operation | Inventory change |
| --- | --- |
| Claim, unclaim, confirmation request, start-transit, failure, reroute | None |
| Confirmed pickup Q | reserved -= Q; inTransit += Q |
| Confirmed delivery Q | inTransit -= Q; distributed += Q; shelter available += Q |
| Confirmed physical return Q | inTransit -= Q; available += Q |

Always: received = available + reserved + inTransit + distributed. Received,
historical stock totals and previous movement records are never rebuilt/reset.
Negative/frozen/insufficient accounted stock fails without partial effects.

One TransactWrite combines all entity changes/checks, relevant shelter/centre
guards, assignment guard, movement, delivery history, audits and keyed result.
Entity version/status/assignment/destination checks are combined with each Put,
avoiding multiple transaction actions on the same item. Existing work writers
and allocation cancellation participate in the same facility revision protocol.

A persistent `ORG#<org>#TYPE#VolunteerAssignment` / `<trusted userId>` guard
prevents one user claiming multiple tasks, while exact delivery conditions
prevent multiple volunteers claiming one task. Volunteer profile status/version
is checked in the same transaction. The guard remains held through failure and
custody until unclaim, delivery or physical return. It has no TTL that could
silently release physically held resources. Conflicts trigger fresh reads and up
to 12 short jittered retries, or sanitized 409 if the business state changed.

### Dynamic destination changes

Phase 06 requirement-change/excess calculations drive delivery review. Affected
tasks remain assigned and keep their warehouse accounting. alternatives uses
strong organization-scoped primary queries, current unmet demand and active
shelters, without AI/GPS ranking. Only shelters able to accept the entire bundle
are suggested. Managers see alternatives only among their assigned shelters;
assigned volunteers see minimal target information. No split or auto-reroute occurs.

NGO_ADMIN reassignment body:

```json
{"version":5,"destinationRevision":1,"allocationVersion":3,"shelterId":"SH-TARGET","requirementVersion":1,"reason":"NGO approved revised destination"}
```

Eligible states: PENDING, CLAIMED, PICKED_UP or IN_TRANSIT. The transaction checks
the allocation/delivery versions, current source and target shelter versions,
target requirement revision and full-bundle net demand; conditionally advances
both shelter demand guards; updates both destinations; increments destinationRevision;
clears pending handoff requests; and writes history/audit/result. The allocation
row represents the incoming commitment, so the old shelter loses it and the new
one gains it atomically. Inventory, pickup/transit state and custody are unchanged.
Competing reroutes/allocations cannot overbook the same target demand.

Old-destination completions fail STALE_DESTINATION. The volunteer refreshes task
details and requests confirmation again for the new revision. History retains
previous/current shelters, actor/reason and revision. Reassignment can target
the same shelter as an explicit NGO reconfirmation after requirement changes,
provided the whole bundle still fits current demand. This resolves conservative
revision review without silently modifying an approved quantity. Receiving other
bundles also changes availability revision; remaining tasks can require this review.

### Persistence, idempotency, history and errors

No table/index migration or development backfill is required. New optional
Volunteer fields: activeDeliveryId, custodyDeliveryId, completedDeliveryCount and
availabilityAfterDelivery; OFFLINE is added while INACTIVE is preserved.
Delivery adds destination/original-destination metadata, request/decision timestamps,
failure reason, custodyStatus and confirmer identity; FAILED/RETURNED are added.
Legacy Pending with an assigned volunteer projects as CLAIMED; In transit and
Delivered project as canonical states. Unknown historical timestamps/history
remain unknown. New allocation-created/cancelled tasks now record history in
the existing allocation transaction, without inventing events for older tasks.

DeliveryHistory uses `ORG#<org>#TYPE#DeliveryHistory` / `<timestamp>#<eventId>`.
Fields include delivery/allocation IDs, actor, volunteer, from/to states, current/
previous destination, revision, reason, time and correlation. Physical movements
include allocationId and deliveryId; inventory transactions accept deliveryId
filtering. New events are VOLUNTEER_AVAILABILITY_UPDATED, DELIVERY_CLAIMED,
DELIVERY_UNCLAIMED, DELIVERY_PICKED_UP, DELIVERY_IN_TRANSIT,
DELIVERY_CONFIRMATION_REQUESTED, DELIVERY_COMPLETED, DELIVERY_FAILED,
DELIVERY_RETURNED and DELIVERY_REASSIGNED. New task creation/cancellation retains
the Phase 06 event names. Audits/history are atomic and omit credentials/tokens.

All mutations accept Idempotency-Key using Phase 05 format/scoping/fingerprints.
Keys include organization, actor and operation/resource. Matching retries return
the original successful status/data, even after later transitions; changed valid
payload under the same key conflicts. Store results in DynamoDB with the business
transaction, not just memory. Retention remains indefinite. Use a key per intended
operation and retain the exact normalized body after an uncertain response.
Without a key, state/version guards still prevent duplicate physical mutations.

All lists use items/nextCursor, limit 1..100 (default 25) and scope-bound cursors.
Delivery filters: canonical status, shelterId, collectionCentreId, resourceType.
Volunteer directory additionally filters availability. Follow every cursor,
including empty filtered pages. Primary reads are strong individually, but pages
and reports are not one point-in-time snapshot during concurrent writes. Work,
review and history filtering traverse tenant partitions; large-scale optimization
and measured contention/load testing remain future work.

Stable errors retain standard envelopes: 400 validation/CONFIRMATION_REQUIRED,
401 authentication, 403 role/confirmation denial, 404 inaccessible resources,
and 409 STALE_VERSION, STALE_DESTINATION, STALE_ALLOCATION_VERSION,
STALE_REQUIREMENT_VERSION, INVALID_DELIVERY_TRANSITION, DELIVERY_UNAVAILABLE,
DELIVERY_REVIEW_REQUIRED, VOLUNTEER_BUSY, VOLUNTEER_PROFILE_CONFLICT,
VOLUNTEER_ASSIGNMENT_CONFLICT, CUSTODY_CONFLICT, CONFIRMATION_NOT_REQUESTED,
CONFIRMATION_ALREADY_REQUESTED, INSUFFICIENT_ACCOUNTED_STOCK,
INSUFFICIENT_DEMAND, ALLOCATION_NOT_ELIGIBLE, INACTIVE_FACILITY,
INACTIVE_SHELTER, DELIVERY_CONFLICT, IDEMPOTENCY_MISMATCH or QUANTITY_OVERFLOW.
Unexpected AWS/internal failures remain sanitized 500 responses.

### Frontend integration and local verification

Inspected local origin/feature/frontend at
`d6103cf06c87169159d2361abe0a4732729c3ee4`, including api.ts, data.ts and delivery
logic in main.tsx, without checkout/fetch. Existing pure title-case delivery
projections remain compatible. New APIs return canonical states, resource IDs,
versions, destinationRevision and review indicators; extend UI state handling for
CLAIMED/PICKED_UP/FAILED/RETURNED/CANCELLED. Replace local claim/status/stock
mutations with authenticated endpoints and unwrap response.data.data. Carry both
versions and persistent retry keys, distinguish request from physical confirmation,
refresh after 409, display reroutes/review and exclude terminal tasks from active
queues. Do not treat the local UI role selector as authorization or increment
stock on a request/failure. No actual frontend integration was performed.

From backend in PowerShell, keep the existing local database on **8001**:

```powershell
$env:DYNAMODB_LOCAL_PORT = '8001'
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TEST_ENDPOINT = 'http://127.0.0.1:8001'
npm.cmd run db:verify
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run smoke:management
npm.cmd run smoke:donations
npm.cmd run smoke:allocations
npm.cmd run smoke:deliveries
$env:SAM_CLI_TELEMETRY = '0'
$env:__SAM_CLI_APP_DIR = Join-Path (Get-Location) '../infrastructure/.sam-local'
sam validate --lint --template-file ../infrastructure/template.yaml --region ap-south-1
npm.cmd run db:verify
```

Smoke/integration writes are restricted to unique retained local tables. The
delivery smoke creates fresh synthetic members and an available volunteer;
it does not reset the existing demo volunteer's historical transit assignment.
It exercises real compiled demo authentication, pickup, reroute, authorized
receipt and failure/return, then closes its ephemeral loopback listener.
Live Cognito, cloud IAM execution, deployment, UI integration and GPS/AI services
remain unperformed. Physical confirmations rely on authorized human attestation.
# Phase 11.7 Emergency SOS

Authenticated emergency APIs are available under `/api/v1/emergencies`. Assigned
Shelter Managers can create confirmed SOS requests; NGO Admins manage the
`OPEN → ACKNOWLEDGED → IN_PROGRESS → RESOLVED` lifecycle. Authorized cancellation,
history, demand reconciliation and same-shelter allocation-reference linking are
included. Writes require `Idempotency-Key` and current record versions.

SOS, history, audit, idempotency and outbox writes are transactional in the existing
single table. Active duplicate requests of the same type/shelter are rejected.
SOS quantities do not automatically alter shelter requirements or allocate stock.

`EMERGENCY_NOTIFICATIONS_ENABLED=false` and `EMERGENCY_SNS_TOPIC_ARN=` are the safe
defaults. Local in-app alerts need no AWS credentials. The optional SNS FIFO
worker has leases, retries and deduplication; SNS acceptance is distinct from
recipient delivery. No real emails/SMS are sent by local verification.

See [Phase 11.7 report](../docs/reports/frontend/PHASE11_7_REPORT.md) for the isolated browser and
DynamoDB tests and remaining AWS activation requirements.
