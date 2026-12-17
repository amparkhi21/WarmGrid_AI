# WarmGrid AI backend — Phase 03

Foundation only: Express, a credential-free health endpoint, a Lambda adapter,
validated configuration, tenant-scoped DynamoDB repositories, persistent DynamoDB
Local, synthetic demo data, Cognito-compatible authentication and reusable RBAC.
No business HTTP APIs, AI algorithms or deployments are included.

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
authentication endpoints documented below; business resource routes remain absent.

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
`/recommendations`, and `/donations`. None is implemented through Phase 03.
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
| `NGO_ADMIN` | `organization:manage`, `users:manage`, `shelters:manage`, `inventory:manage`, `allocations:manage`, `deliveries:manage`, `donations:read`, `audit:read` |
| `SHELTER_MANAGER` | `shelters:read:assigned`, `shelters:update:assigned`, `requests:create:assigned`, `deliveries:read:assigned` |
| `VOLUNTEER` | `deliveries:read:own`, `deliveries:claim`, `deliveries:update:own` |
| `DONOR` | `donations:create`, `donations:read:own` |

Only the self-profile and permissions HTTP endpoints exist in this phase. Other
permission names describe policy foundations for future business endpoints;
they do not expose operations, assign shelters, or implement business workflows.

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
- This phase stops at authentication and reusable authorization. Assignment
  persistence, business-specific ownership policies, business APIs and AI remain
  future work. No existing records, persistent volumes or test tables are deleted.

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
