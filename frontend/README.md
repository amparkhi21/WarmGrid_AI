# WarmGrid frontend

Phase 11.7 adds Emergency SOS for assigned Shelter Managers and an authorized
Emergency Centre for NGO Admins and managers, with live local polling, history,
stock review and protected allocation links. See [PHASE11_7_REPORT.md](../docs/reports/frontend/PHASE11_7_REPORT.md)
for behavior, verification and optional AWS activation requirements. The existing
global snowfall remains enabled across all pages unless the user disables it.

Phase 11.5 adds authenticated weather/risk/demand intelligence, allocation and
reallocation advice, all eight simulation types and a multilingual deterministic
assistant. See [PHASE11_5_REPORT.md](../docs/reports/frontend/PHASE11_5_REPORT.md) for verification and
remaining backend limitations.

Phase 11.4 adds functional shelter, centre, inventory, donation, allocation,
volunteer and delivery pages at **http://localhost:5174**. See
[PHASE11_4_REPORT.md](../docs/reports/frontend/PHASE11_4_REPORT.md) for supported operations and isolated
end-to-end verification. Run `node scripts/business-browser.mjs` only with the
local DynamoDB service and read-only compiled backend reference available; it
creates a new isolated test table and leaves existing demo records untouched.

Phase 11.3: the Winter Intelligence API-mode UI is running at
**http://localhost:5174**. It includes real role dashboards, an interactive shelter
map, scoped alerts/activity and admin analytics. See
[PHASE11_3_REPORT.md](../docs/reports/frontend/PHASE11_3_REPORT.md) for verification and limitations.

React 19, TypeScript, Vite, React Router, Recharts, Leaflet, Lucide and Tailwind.

Phase 11.6 adds the public landing page at `http://localhost:5174/#/landing`,
the default entry for unauthenticated API-mode visitors. It includes sticky mobile
navigation, feature cards, a four-step timeline, an interactive AI showcase,
technology status cards and the project footer. Inter is self-hosted under
`public/fonts/` with its OFL license and scoped to the landing page.

Application links lead guests to `#/login` and signed-in users to their dashboard;
the AI link follows verified permissions. Public navigation retains the session,
and logout returns to the landing page. The hero and login illustration use
one persistent root canvas in `src/components/Snowfall.tsx`: 190 desktop / 70 mobile
dots, 0.5–2 CSS pixels, with no additional dependencies. Snow continues across every
route and while scrolling, adjusts between white and blue-grey for contrast, and
responds to mouse direction and speed with local, damped airflow. Animation pauses
in inactive tabs and for reduced motion. Header snowflake buttons toggle the
effect; only `warmgrid-snowfall-enabled` is saved to localStorage. Storage failures
fall back to an in-memory preference, and other tabs synchronize the preference.
Both original winter image assets are preserved.

With the frontend running, `node scripts/snowfall-browser.mjs` verifies the live
animation in isolated headless Edge, including actual pointer input, all role
routes, resizing, touch scrolling, toggle persistence, real tab switching,
reduced motion and cleanup. Screenshots and results go to the ignored
`.verification/global-snowfall/` directory. Set `EDGE_PATH` to override the browser path.

Phase 11.1 provides the API integration foundation. The original six business
pages remain available in explicitly labelled local mock mode. In API mode,
the application shows verified local demo login, permission-based navigation and
real dashboards, functional business pages and advisory AI workflows.

## Start in PowerShell

Node.js 24 is required for the dependency-free Node test loader. Dependencies
are already installed in this worktree. On a new checkout, run `npm.cmd ci` once.

```powershell
Set-Location .\frontend
$env:VITE_DATA_MODE = 'mock'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:5000/api/v1'
$env:VITE_API_TIMEOUT_MS = '10000'
npm.cmd run dev -- --host localhost --port 5173 --strictPort
```

Open `http://localhost:5173`. To check the Express connection, stop Vite with
Ctrl+C and run:

```powershell
$env:VITE_DATA_MODE = 'api'
npm.cmd run dev -- --host localhost --port 5173 --strictPort
```

Alternatively set these public values in an ignored `.env.local`, following
`.env.example`. Shell variables override environment files. Restart Vite after
changes; build-time variables also require rebuilding deployed assets.
Only `mock` and `api` modes are accepted. A missing mode defaults to labelled mock
mode. API mode requires a nonempty absolute backend base URL ending in `/api/v1`.
HTTPS is accepted; plain HTTP is limited to loopback hosts. Credentials, query
strings and fragments are rejected. Timeout is an integer from 1 to 120000 ms.
Invalid configuration shows a safe configuration error, without printing values.

Never put signing secrets, AWS credentials or private keys in `VITE_*`: Vite
exposes those values to browsers. Tokens are supplied by an optional in-memory
provider and are not persisted by this foundation.

The inspected backend permits `http://localhost:5173` and
`http://localhost:5174` by default. Start the browser at that exact origin.
No Vite proxy or backend CORS change is required for those defaults. A custom
origin needs the backend's exact approved allowlist configuration.

## Use the services

```typescript
import { createApiClient, createServices } from './src/api';
import { loadConfig } from './src/config/env';

const config = loadConfig(import.meta.env);
const services = createServices(createApiClient(config, {
  getAccessToken: () => sessionAccessToken, // supplied by Phase 11.2
  onUnauthorized: () => clearSession(),
}));
const controller = new AbortController();
const response = await services.dashboard.get(
  { resourceType: 'BLANKET' }, { signal: controller.signal },
);
// response.data is the backend dashboard DTO, discriminated by server role.
// response.requestId and response.status are transport metadata.
```

`sessionAccessToken` and `clearSession` above stand for the future application's
session state/functions. No identity UI or token refresh flow is implemented yet.

Services cover inspected routes only. The transport supports GET/POST/PATCH/PUT/
DELETE, JSON, query encoding, envelopes, safe errors, cancellation, timeout,
Bearer tokens, request IDs and idempotency keys. It never retries a mutation.
After an uncertain mutation outcome, retain the original operation key and exact
body; let the business workflow reconcile with the server before retrying. Refresh
and review conflicts instead of creating a new automatic operation. Some existing
routes, such as donation cancellation, do not accept idempotency keys.

Mock mode blocks every API transport request. API mode neither reads nor writes
the demo business localStorage records and never falls back to seed data. Public
process health is polled every 30 seconds, on browser online events and by Retry;
it does not prove DynamoDB or AI readiness. No business call runs automatically.

## Verify

```powershell
Set-Location .\frontend
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run check:health
node scripts/browser-check.mjs
```

`test` uses Node's runner, the installed TypeScript compiler and React server
rendering; no additional test dependency is needed. Its HTTP transports are
mocked. `check:health` makes a real, unauthenticated GET to Express only and exits
nonzero if unavailable. The browser check uses headless Microsoft Edge, isolated
browser storage, temporary Vite listeners on 15173/15174 and ignored artifacts
under `.verification/`. It includes separately labelled synthetic health recovery;
that success is not evidence of live backend connectivity. Override `EDGE_PATH`
if Edge is installed elsewhere. The temporary browser origins are not in the
backend's default CORS allowlist; use `localhost:5173` for manual live checks.

Generated contracts are checked in, so normal tests/builds need no sibling
backend checkout. Optional regeneration uses a read-only sibling backend at the
reviewed baseline with its dependencies installed:

```powershell
npm.cmd run contracts:generate -- ..\backend
```

See [PHASE11_1_REPORT.md](../docs/reports/frontend/PHASE11_1_REPORT.md) for exact endpoint mappings,
the complete mock migration inventory, verification evidence and Phase 11.2 gaps.

## Phase 11.2 authentication

API mode now opens the verified demo login and role-based shell. Explicitly enable
`VITE_LOCAL_DEMO_AUTH_ENABLED=true` in local development and restart Vite. Tokens
stay in memory; refresh returns to login. Production builds do not expose demo
login buttons. The authenticated dashboard preview uses real scoped records;
other authorized pages show integration pending. Mock mode remains unchanged.
See [PHASE11_2_REPORT.md](../docs/reports/frontend/PHASE11_2_REPORT.md) for current live verification,
permission mapping, session behavior and exact startup commands. The browser
check now performs real role logins on approved localhost:5174, rather than the
historical synthetic recovery check described in the Phase 11.1 section above.
