# Phase 11.1 — Frontend API Integration Foundation

Implemented on `feature/frontend-integration`, inspected from a clean worktree.
Backend reference: `feature/backend-ai-integration` at
`07e9e1801cc870d1dec2f5dd7a5db1ce2a76fadc`. Its sibling checkout HEAD matched that
baseline. Backend README, Phase 09/10 reports, route controllers, validators,
DTOs, middleware, configuration and captured examples were read without executing
backend business operations. Git objects were also inspected with `git show`.

All deliverable changes are under `frontend/`. No branch switch, merge, commit,
push, deployment, database mutation, AWS enablement or dependency installation
was performed. Backend and AI Engine files were not modified.

## Existing frontend and preservation

The original application lives in one `src/main.tsx`: a HashRouter with Overview,
Shelters & risk, Smart allocation, Inventory, Deliveries and Donations. Its inline
components include a persistent sidebar, header, cards, shelter tables, Leaflet
map, Recharts weekly chart, notifications, dialogs, forms and toast feedback.
`src/data.ts` supplies six shelters, three deliveries, stock 250, weekly values
and deterministic allocation. `warmgrid-*` localStorage holds shelters, stock,
deliveries, donations and a demo role. The original Axios instance in `api.ts`
had a blank-base fallback and speculative `/recommendations` alias; no page used it.

The original green palette, typography, branding, layout, sidebar, navigation,
cards, charts, breakpoints and animations are retained. `data.ts`, `index.html`
and `vite.config.ts` are unchanged. Mock mode retains all business UI and local
actions. Additions are a connection strip, API pending/warning states and safe
configuration errors. Demo role selection is explicitly separate from identity.
Storage writes now also tolerate browsers that deny localStorage.

API mode renders the existing shell and navigation with pending business content;
it hides demo cards/actions and does not read or persist demo localStorage. This
avoids presenting fabricated numbers while complete page migration remains out of
scope. Existing demo records are preserved for a later return to mock mode.

## Files

Modified existing files:

- `.env.example`: explicit mode, versioned base URL, timeout and public-value note.
- `.gitignore`: all private environment variants and verification artifacts ignored;
  `.env.example` remains trackable. Root ignore rules were already compatible.
- `package.json`: typecheck, test, real health and contract regeneration scripts.
  Dependency versions and `package-lock.json` are unchanged.
- `src/api.ts`: public factory/type exports replacing the unused speculative client.
- `src/main.tsx`: validated bootstrap, real connection mechanism and mode isolation.
- `src/style.css`: additive state/status styles and reduced-motion handling.

Created files:

- `README.md`, `PHASE11_1_REPORT.md`.
- `src/config/env.ts`.
- `src/api/client.ts`, `src/api/errors.ts`, `src/api/connection.ts`.
- `src/types/api.ts`, `src/types/contracts.ts`, `src/types/ai.ts`.
- `src/hooks/useConnection.ts`, `src/components/ApiStates.tsx`.
- `src/services/index.ts`, `shared.ts`, `health.ts`, `auth.ts`, `dashboard.ts`,
  `shelters.ts`, `collection-centres.ts`, `donations.ts`, `inventory.ts`,
  `allocations.ts`, `volunteers.ts`, `deliveries.ts`, `analytics.ts`, `alerts.ts`,
  `ai.ts` (all service filenames are relative to `src/services/`).
- `scripts/register-typescript.mjs`, `scripts/generate-contracts.mjs`,
  `scripts/check-health.mjs`, `scripts/browser-check.mjs`.
- `tests/client.test.mjs`, `tests/connection.test.mjs`, `tests/contracts.test.mjs`,
  `tests/services.test.mjs`.
- `tests/fixtures/README.md`, `admin-dashboard.json`, `ai-unavailable.json`,
  `risk-dashboard.json`, `assistant-en.json` (JSON filenames under `tests/fixtures/`).

Ignored browser evidence: `.verification/browser-results.json`,
`mock-desktop.png`, `mock-mobile.png`, `api-desktop.png`, `api-mobile.png` and
isolated browser profiles. Screenshots are review artifacts, not application assets.

## Environment and client architecture

`.env.example` specifies:

```dotenv
VITE_DATA_MODE=mock
VITE_API_BASE_URL=http://127.0.0.1:5000/api/v1
VITE_API_TIMEOUT_MS=10000
```

Only `mock`/`api` are accepted. An absent mode defaults to labelled local mock
mode; API mode requires the base URL. A supplied invalid base is rejected in
either mode. Bases must use HTTPS or loopback HTTP and have exactly `/api/v1`,
with an optional trailing slash. Userinfo, queries and fragments are forbidden.
Timeout is a positive integer <=120000 ms. Configuration errors identify field
names without echoing values. Vite values are public, never backend secrets.
Environment validation runs at application bootstrap; a successful build alone
does not validate a future environment's values.

The reusable fetch client uses browser-native capabilities and adds no dependency.
The existing Axios dependency remains untouched. Factories take validated config,
an optional fetch transport, an optional async access-token provider and a 401
callback. No token storage/refresh or full authentication UI is added.

GET, POST, PATCH, PUT and DELETE are supported by transport; service methods exist
only for implemented routes. Query parameters omit null/undefined, encode Unicode,
booleans and repeated values; JSON bodies set Content-Type only when present.
Successful envelopes are checked for `success:true`, message and data. Return
values retain the envelope and add HTTP status and safe X-Request-ID metadata.
DTO contents remain unchanged, including warnings, empty cursor pages and nulls.

All requests are bounded through token resolution, fetch and body reading. Caller
cancellation is forwarded to fetch and distinguished from timeout/network errors.
Timers/listeners are cleaned up. Requests omit cookies and disallow redirects.
Paths cannot escape the configured versioned backend. Entity IDs match the actual
1..128-character backend identifier rule. Correlation and idempotency keys use
the inspected header formats. Nothing automatically retries a request or mutation.
Supported idempotent workflows require a caller-supplied stable key in their
service signatures; versions and destination revisions remain in typed bodies.

Errors normalize HTTP 400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504
(plus other statuses), invalid JSON/envelopes, network failure, cancellation and
timeout. UI messages never show raw backend error messages, stacks, URLs, bodies
or tokens. Backend stable error code, safe correlation ID and Retry-After metadata
remain available. HTML gateway failures preserve their HTTP status. There is no
automatic sign-in, business mutation or mock fallback on failures.

## Contracts

`src/types/contracts.ts` contains 229 generated TypeScript aliases based on actual
backend schemas and awaited service return types. Source provenance is recorded
beside declarations. `scripts/generate-contracts.mjs` checks the baseline and
direct source files and uses the TypeScript checker without executing backend
code or copying runtime validators/dependencies into the browser. It rejects
unexpected `any` and unrepresentable recursive contracts. Generation needs the
read-only sibling backend and its installed dependencies; normal builds/tests do not.

Types cover user, organization, shelter, centre, donation, inventory, volunteer,
allocation, delivery, role-discriminated dashboards, analytics metrics/charts,
alerts/activity, weather, risk, demand, allocation recommendations, simulations,
reallocation and assistant results. Request bodies retain optional server defaults;
service query types permit omitted default fields. Pagination uses items and
nextCursor, with separate totalCount fields where reporting endpoints supply them.
Empty filtered pages with a cursor remain meaningful.

The backend weather service's internal cache return is inferred as unknown;
`src/types/ai.ts` supplies explicit inspected weather wire result variants and
shared analysis snapshot metadata. Other AI services also narrow their single,
batch and comparison output variants. No direct engine/weather/database endpoint
is exposed by the frontend services. AI input snapshot types retained in generated
declarations are reference types, not accepted HTTP service payloads.

Null risk, unverified stored temperatures/risk labels, stale/provisional weather,
manual-review flags, planning-only restrictions, generation provenance, units,
missing history, partial metrics and completeness warnings are preserved. There
is no null-to-zero/Unknown-to-Low coercion. Four unchanged historical backend
envelopes compile against these declarations in the automated suite.

## Endpoint mapping and service modules

Paths below are relative to Express `/api/v1`. A=NGO_ADMIN, M=SHELTER_MANAGER,
V=VOLUNTEER, D=DONOR. All protected endpoints require verified Bearer identity and
active tenant membership. Manager assignment, ownership, field and state checks
remain server-authoritative. Disabled backend auth leaves business routers absent.

| Service | Existing routes/methods | Access and response data |
| --- | --- | --- |
| health | GET `/health` | Public; healthy/service/version; process health only |
| auth | GET `/auth/me`, `/auth/permissions`; POST `/auth/demo-login` | Profile/effective permissions; demo login only explicitly enabled local development, predefined identity IDs |
| dashboard | GET `/dashboard`, `/dashboard/activity`, `/dashboard/ai` | First two all roles with scoped DTOs; AI A/M; metadata/records/charts or intelligence, warnings and partial/null results |
| shelters | GET/POST `/shelters`; GET/PATCH `/shelters/:id`; PATCH `/:id/requirements`; GET `/:id/shortages` | A/M reads and constrained edits; A creates; pages, Shelter and shortage resources |
| collectionCentres | GET/POST `/collection-centres`; GET/PATCH `/:id`; GET `/:id/inventory`; GET `/collection-centres/eligible` | A management; A/D eligible directory; pages/centre/inventory summary |
| donations | GET/POST `/donations`; GET `/:id`; POST `/:id/receive`, `/:id/cancel` | A/D tenant/ownership; receipt A only; Donation/page |
| inventory | GET `/inventory`, `/inventory/summary`, `/inventory/transactions`, `/inventory/low-stock` | A; accounted buckets/pages/totals/movements; no arbitrary stock mutation route |
| allocations | GET/POST `/allocations`; GET `/review-required`, `/:id`, `/:id/validate`; POST `/:id/approve`, `/:id/reject`, `/:id/cancel` | A/M scoped reads; A mutations; Allocation/page/review; proposal is separate from approval |
| volunteers | GET `/volunteers`, `/volunteers/:id`, `/volunteers/me`, `/volunteers/me/deliveries`, `/volunteers/me/history`; PATCH `/volunteers/me/availability` | A directory; V self operations/history; A or same V detail; profile/tasks/history |
| deliveries | GET `/deliveries`, `/available`, `/review-required`, `/:id`, `/:id/history`, `/:id/alternatives` | A/M/V scoped reads; minimal previews before volunteer assignment; canonical state/version/revision |
| deliveries.perform | POST `/deliveries/:id/claim`, `/unclaim`, `/pickup`, `/start-transit`, `/complete`, `/fail`, `/return`, `/reassign` | V task actions; pickup/return confirmed by A, complete confirmed by A/assigned M; reassignment A only; typed versioned actions |
| analytics | GET `/analytics/overview`, `/inventory`, `/donations`, `/deliveries`, `/shelters`, `/impact`, `/trends` | A; report metadata/result/charts, explicit units/basis/completeness |
| alerts | GET `/alerts`, `/alerts/summary` | All roles scoped; paginated alerts/summary; explicit includeAI; read-only, no mark-read/dismiss route |

AI service mappings (22 protected routes):

| Method/path under `/ai` | Access | Response data |
| --- | --- | --- |
| GET `/health`, `/capabilities` | A/M | Backend AI availability/capabilities directly |
| GET `/weather/shelters/:shelterId`; POST `/weather/batch` | A/M | Weather result + snapshot + backendCacheHit |
| GET `/risk/shelters/:shelterId`; POST `/risk/batch` | A/M | Assessment/batch + snapshot |
| GET `/risk/ranking` | A | Ranking + snapshot |
| GET `/demand/shelters/:shelterId`; POST `/demand/batch` | A/M | Demand estimate/batch + snapshot |
| GET `/demand/summary` | A | Demand summary + snapshot |
| POST `/allocation/recommend`, `/allocation/compare` | A | Recommendations/comparison + snapshot; advisory |
| POST `/simulations/run`, `/simulations/compare` | A | Immutable scenario result/comparison + snapshot |
| POST `/reallocation/recommend`, `/reallocation/compare` | A | Advisory destination recommendation/batch + snapshot |
| POST `/explain/risk`, `/explain/demand` | A/M | Explanation directly with generation provenance |
| POST `/explain/allocation`, `/explain/reallocation` | A | Explanation directly |
| POST `/assistant/chat` | A/M | Answer, generation source and scoped calculation facts |
| POST `/allocation/create-proposal` | A | Allocation; requires fresh recommendationRef and returned proposalKey as Idempotency-Key; separate approval still required |

No unsupported `/recommendations`, generic inventory writes, generic delivery
status PATCH, user/organization CRUD, logout, refresh, alert mutation or DELETE
business API was invented. PUT/DELETE are transport capabilities only. The browser
never calls DynamoDB, FastAPI, Open-Meteo or Bedrock directly.

## Complete mock migration inventory

All business views are currently in `main.tsx`; inline component/function names
below distinguish individual sources. Business migration phases after 11.2 are
proposed sequencing, not an agreed new numbered roadmap.

| Current component/source | Current data and actions | Actual backend mapping | Auth | Expected response / planned phase |
| --- | --- | --- | --- | --- |
| `data.ts` shelters; `App/useStore('shelters')`; `stored/useStore` | Six Delhi seed records, fixed people/needed/received/temp/risk/coordinates; `warmgrid-shelters` overrides | GET `/shelters`, `/:id`, `/:id/shortages` | A/M assigned | Shelter pages, null optional fields and requirementVersion; business reads after 11.2 |
| Overview `stat`, priority table, sidebar critical count | Population, blanket need, covered and Critical counts derived from local shelters; no live statistics | GET `/dashboard?resourceType=BLANKET` | Verified role | Role-specific summary/records, metadata and warnings; dashboard migration after 11.2 |
| `weekly`; Overview BarChart | Seven fixed demand/distributed values | GET `/analytics/trends`; dashboard charts | A; role dashboard charts scoped | labels/series/period/basis/unit/completeness, including null history; reporting migration |
| `RiskMap`, `Badge`, shelter details/search/filter/CSV | Seed/stored risk, temp and coordinates; local filters/export | GET `/shelters`; `/dashboard/ai`; `/ai/risk/*`; `/ai/weather/*` | A/M assigned; ranking A | Stored risk explicitly unverified; live AI nullable/provisional with weather freshness; shelter then AI migration |
| `open('request')` / `submit` request | Increment local `needed` for one shelter, no server version | PATCH `/shelters/:id/requirements` | A/M assigned and constrained | Latest version + resource quantities; Shelter response; workflow migration |
| `useStore('stock')`, `initialStock`; Inventory cards | Stock 250 seed; `warmgrid-stock`; reserved from local undelivered quantities; delivered from shelter coverage | GET `/inventory`, `/summary`, `/transactions`, `/low-stock`; centre inventory; `/analytics/inventory` | A | Accounted available/reserved/inTransit/distributed/received by compatible resource; inventory migration |
| Inventory `open('stock')` / `submit` | Add directly to a local single blanket count | No arbitrary inventory POST/PATCH; model donation receipt through POST `/donations/:id/receive` when appropriate | A | Explicit physical receipt updates ledger once; workflow design required |
| Inventory and donation form centre | Hardcoded `Central collection hub` label and single option | GET `/collection-centres` or `/collection-centres/eligible` | A; eligible A/D | IDs, name/location/status/inventory summary; centre selector migration |
| `useStore('donations')`; Donations table/cards/form | Empty seed, `warmgrid-donations`; local generated ID/donor name/quantity/centre; recording immediately increments stock | GET/POST `/donations`; POST `/:id/receive`, `/:id/cancel` | A/D own; receipt A | Donation status/IDs/versions; registration separated from physical receipt; donation workflow migration |
| `planAllocation`; `unreserved`, `actualPlan`; Smart allocation `commit` | Local risk-first greedy plan; subtract stock and create Pending deliveries immediately | POST `/allocations`; GET `/:id/validate`; POST `/:id/approve`; GET `/allocations/review-required` | A mutations; M reads | Explicit proposal, review, approval, versions and keyed operations; allocation workflow migration |
| `simStock`, `scenario`, `scenarioShelters`, `plan`, `simulated` | Range inputs increase blanket stock/demand and show deterministic results | POST `/ai/simulations/run`, `/compare`; `/ai/allocation/recommend`, `/compare` | A | Actual typed hypothetical scenarios, assumptions and planning-only flags; AI migration |
| `useStore('deliveries')`; Deliveries `updateDelivery` | Three seeds; `warmgrid-deliveries`; Pending -> In transit -> Delivered locally; fake assigned name; adds shelter received | GET `/deliveries`; eight versioned action routes; history/alternatives | A/M/V state and participant checks | Canonical CLAIMED/PICKED_UP/FAILED/RETURNED/CANCELLED as well; request vs physical confirmation; delivery workflow migration |
| `useStore('role')`; settings role/reset; profile/header avatar | `warmgrid-role`; NGO Admin/Manager/Volunteer picker; hardcoded Vanshika/VR; reset only local records | GET `/auth/me`, `/auth/permissions`; opt-in local POST `/auth/demo-login` | Server identity authoritative | Profile/organization/permissions; real token lifecycle and role-based navigation in 11.2; no server reset API |
| `notifications` header popover and Overview cold alert | Local critical count and stock notification; static simulated-weather response banner | GET `/alerts`, `/alerts/summary`, `/dashboard/ai`, `/dashboard/activity` | All roles scoped; AI A/M | Read-only alert categories/severity/freshness and real recorded activity; alert/report migration |
| `riskColors`, `riskOrder`, `fmt`, branding, nav labels, map attribution | Presentation constants, formatting and existing OSM basemap | No business endpoint required | None | Retain UI constants; live value mapping must preserve Unknown/null |
| AI assistant/reallocation | No current frontend assistant or reallocation page and no fake conversation to replace | POST `/ai/assistant/chat`; `/ai/reallocation/recommend`, `/compare`; explicit delivery reassignment separately | A/M assistant scoped; A reallocation | Typed source-attributed answer/advisory result; future AI page work |

No runtime API payload is merged with these mock business values. Mock mode
is globally labelled, and API mode excludes the records altogether.

## Connectivity and verification

Public GET `http://127.0.0.1:5000/api/v1/health` was attempted with PowerShell,
the actual reusable health service (`npm.cmd run check:health`) and Edge. The
backend was unavailable: the client normalized NETWORK_ERROR and Edge recorded
`net::ERR_CONNECTION_REFUSED`. There is no claim of successful live connectivity,
database readiness, live AI availability or authenticated business verification.
No backend service was started or database record changed to manufacture success.

Backend CORS was inspected: default exact origins localhost:5173/5174, allowed
Authorization/Content-Type/X-Request-ID/Idempotency-Key, exposed X-Request-ID,
credentials disabled. Its defaults support the documented frontend startup;
`vite.config.ts` requires no proxy change. Live CORS negotiation could not be
verified with an unavailable backend. The test browser's own ports 15173/15174
are intentionally isolated and are not default approved live origins.

| Executed check | Result |
| --- | --- |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd test` | 152 passed, 4 test files, no failed/skipped/cancelled cases |
| Compile-time historical backend envelope checks | Admin dashboard, unavailable AI dashboard, risk result and assistant result satisfy actual generated contract types |
| `npm.cmd run build` | Passed; 2017 modules, JS about 861.4 kB (gzip 251.5 kB), CSS 36.5 kB (gzip 12.1 kB) |
| Production warning | Vite warns about the existing single large application bundle (>500 kB); route/chart/map splitting is future work |
| `npm.cmd run check:health` | Failed connectivity, correctly exits 1 with sanitized NETWORK_ERROR; real public HTTP attempt |
| `node scripts/browser-check.mjs` | Passed headless Edge desktop 1440x1000 and mobile 390x844 checks |
| `git diff --check` | Passed |
| Environment/verification ignore checks | `.env`, `.env.local`, `.env.development.local`, `.verification` evidence ignored; `.env.example` tracked |

The automated suite uses mocked transports, actual React server rendering and
TypeScript compile checks, with Node 24.21.0 / npm 11.19.0 and existing installed
dependencies. It covers URL/missing config validation, envelopes, malformed JSON,
network errors, all requested HTTP error classes, timeout (including token wait),
pre/in-flight cancellation, query encoding, auth/correlation/idempotency headers,
401 callback, mock/API isolation, no fallback, one dispatch/no retries per mutation,
all 86 non-health route combinations, typed body forwarding, identifier boundaries,
health identity validation, loading/error/empty/warning states, retry recovery,
unmount/superseded-request handling and captured backend contracts. There was no
pre-existing frontend test script/suite to run.

Edge checks exercised all six mock routes, original overview cards/chart/map
markers, local stock addition and persistence in a fresh test profile, mobile
menu open/navigation/close and no horizontal page overflow. API mode showed
unavailable + Retry and pending content, no demo cards, and no business localStorage
access. A separate CDP-intercepted health response then tested Retry recovering to
Connected. That response was explicitly synthetic; it does not change the real
connectivity result. Browser JavaScript exceptions and application console errors
were empty. Image requests aborted during rapid page navigation were recorded;
full external OSM basemap loading was not verified. Screenshots were inspected.

The sandbox initially prevented native esbuild from reading ancestor directories.
The identical production build passed with approved execution outside that sandbox;
no security configuration or dependency changes were needed. Headless browser
checks also used approved native execution. Verification harness startup issues
(watching locked browser cache files and selector quoting) were corrected before
the final successful browser run. Owned browser/server processes were stopped.

## Phase 11.2 readiness and limitations

The integration foundation is ready for authentication work, with a verified
transport/test/build baseline and inspected contracts. Real backend connectivity
must be rechecked when Express is running. Protected endpoints were not called
live; no user JWT, signing secret or credential was needed for this phase.

Phase 11.2 needs trusted profile/permission loading, an in-memory access-token
lifecycle, expiry/401 handling and sign-out, approved demo-vs-Cognito configuration,
route/action permissions from the server, and session cancellation/clearing on
identity or organization changes. The demo role picker must remain confined to
mock mode. Keep secrets and AWS configuration on the backend.

Subsequent page migrations need role-aware DTO mapping, cursor continuation,
resource-specific inventory totals, version/conflict refresh, persistent operation
intent keys where supported, physical handoff confirmation and honest partial/null
rendering. Business DTOs are statically typed; runtime parsing currently validates
transport envelopes and health identity, with business semantic validation still
owned by backend validators. Frontend-specific runtime DTO guards may be added as
pages migrate. No full authentication, dashboard migration, alerts persistence,
AI execution/approval automation, cloud deployment or live AWS testing is included.

Exact PowerShell startup and verification commands are in [README.md](../../../frontend/README.md).
They start only the frontend. Keep existing private backend/engine configuration
unchanged; no database setup/seed/reset command is required for frontend health.
