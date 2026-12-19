# Phase 11.2 � Authentication and role-based frontend access

Implemented only under frontend/ on feature/frontend-integration, preserving the uncommitted Phase 11.1 foundation. No backend, AI Engine, database or container changes, commits, pushes, merges or deployments were performed.

## Live verification

Real HTTP verification against the existing Express process succeeded before implementation. Tokens were extracted only into process memory and never printed or persisted. Each identity logged in once for the HTTP checks. CORS response origin matched http://localhost:5173.

| Identity | Verified role | Login / profile / permissions / dashboard | AI dashboard |
| --- | --- | --- | --- |
| ngo-admin | NGO_ADMIN | All 200 | 200, PARTIAL |
| shelter-manager | SHELTER_MANAGER | All 200 | 200, PARTIAL |
| volunteer | VOLUNTEER | All 200 | 403 |
| donor | DONOR | All 200 | 403 |

Public backend health and independent AI Engine /api/v1/health returned 200. Unauthenticated /auth/me and /dashboard returned 401. The verified organization was Fictional Aurora Winter Relief NGO. PARTIAL intelligence remains explicitly partial, not an authentication failure. No business mutations were called. The only POST was the explicitly authorized demo login.

## Implementation and files

Created src/auth/session.ts, src/auth/AuthApp.tsx, tests/auth.test.mjs and this report. Modified src/main.tsx, src/style.css, src/api/client.ts, .env.example, scripts/browser-check.mjs and README.md. Cancelled requests cannot invoke stale 401 cleanup. All other Phase 11.1 deliverables remain in place.

AuthProvider and useAuth expose a centralized external session store. Login obtains an in-memory token, then verifies /auth/me and /auth/permissions concurrently before granting access. The selected card never determines the authorized role. Roles must match between verified profile and permissions. Missing required self permissions or malformed profiles reject the session.

The token exists only in a private closure and is supplied to the Phase 11.1 client through getAccessToken. No token enters React snapshots, browser storage, URLs, application logs or documentation. An actual expiresIn timer clears the session. Tests inject scheduling to expire instantly. Logout, expiration and 401 clear the profile, permissions and token, abort session requests and invalidate pending login generations. A 403 retains a valid session. There is no refresh token or server revocation endpoint; logout is local only. Refresh returns to login.

Dashboard requests use cancellation and an effect lifetime guard so stale responses cannot restore data after logout or account switching. The preview displays only the server role, page record count, scoped total and completeness/warnings. The full business UI is pending Phase 11.3. AI unavailability does not block login or the ordinary dashboard.

Login uses the existing green theme, typography, cards, icons and focus styles. Four keyboard-accessible buttons describe fictional demo identities, with loading, understandable errors and retry by selecting the role again. No password is collected. The authenticated shell displays verified name, initials, role and organization, permission-filtered navigation and logout. Unknown or unauthorized direct paths render Access denied.

## Permission matrix

Navigation uses the actual /auth/permissions response, not localStorage or card roles. Backend checks remain authoritative. Existing permissions do not define separate analytics/AI/alert strings, so navigation uses the associated verified operational scope, consistent with the inspected backend role routes.

| Role | Navigation scope |
| --- | --- |
| NGO_ADMIN | Dashboard, shelters, centres, inventory, donations, volunteers, allocations, deliveries, analytics, AI, simulations, alerts |
| SHELTER_MANAGER | Dashboard, assigned shelters, allocations/deliveries, assigned AI/risk and alerts |
| VOLUNTEER | Dashboard, own deliveries/history, available opportunities and availability |
| DONOR | Dashboard, own donations and eligible collection centres |

Authorized pages not migrated in this phase show pending integration. No business mutation action is enabled on these pages.

## Actual endpoints

POST /api/v1/auth/demo-login accepts only {identityId}. GET /api/v1/auth/me verifies profile and organization. GET /api/v1/auth/permissions verifies role/permissions. GET /api/v1/dashboard provides the preview. GET /api/v1/health provides independent connectivity. GET /api/v1/dashboard/ai was used only for authorized live diagnostics, with expected 403 results for restricted roles. No invented refresh/logout/Cognito endpoints exist.

## Configuration and startup

Demo buttons require all of: Vite development mode, VITE_LOCAL_DEMO_AUTH_ENABLED=true, API mode, a loopback browser hostname and loopback backend URL. Production builds cannot enable the buttons with that flag. Production Cognito integration is not implemented. Explicit mock mode preserves the original demonstration and never uses this session store for authorization. API failures never switch to mock mode.

```powershell
Set-Location C:\Users\pkpar\WarmGrid_Frontend_Integration\frontend
$env:VITE_DATA_MODE = 'api'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:5000/api/v1'
$env:VITE_LOCAL_DEMO_AUTH_ENABLED = 'true'
npm.cmd run dev -- --host localhost --port 5174 --strictPort
```

Open http://localhost:5174. Port 5174 is in the inspected default CORS allowlist; 5173 can also be used if free. Do not change backend signing keys or stop existing services. Restart Vite after changing environment configuration.

## Verification

All 152 existing Phase 11.1 automated cases are retained. New mocked authentication tests cover four roles, verified profile/permissions, loading and duplicate prevention, invalid identities, HTTP errors, network failure, malformed responses, expiration, logout/refresh, account switching, stale login prevention, role escalation, direct-route permission checks, token-free snapshots, authorization headers, production/local gating, login rendering, and 401 versus 403 session behavior. These are mocked HTTP tests, separate from live verification.

Real headless Edge verification used a fresh profile and the approved localhost:5174 origin. All four actual role logins, real dashboard previews, role switching via logout, verified roles, donor direct-route denial, token-free localStorage and URLs passed. Login screenshots were captured at 1440x1000 and 390x844. Existing mock pages, local inventory persistence and mobile navigation checks also passed in isolated storage, without touching database records. Application console errors and JavaScript exceptions were empty. A few navigation-cancelled requests were recorded. No synthetic authentication or recovery response was used in the real browser run. Browser/server processes owned by the harness were closed.

TypeScript passed. Production build passed (2033 modules, approximately 873 kB JS / 256 kB gzip), with the existing large-bundle warning. No lint script exists. Verification artifacts are ignored under .verification/. The test loader uses existing dependencies; no dependencies were installed.

## Limits and Phase 11.3

No persistent token restoration, production Cognito login, server-side token revocation, complete business pages, analytics migration or paid inference is implemented. Browser fetch cannot reliably distinguish CORS rejection from network failure; diagnostics use the verified origin and backend status separately. Inactive membership and disabled auth are denied by the backend and shown as normalized errors; live backend configuration and database records were not altered to manufacture these failures. No full manual accessibility audit was performed; semantic controls, focus styling and automated rendering/layout checks were verified.

Ready for Phase 11.3 dashboard mapping using verified role-specific DTOs, resource-aware counts, cursor handling and explicit partial/null data. Subsequent authenticated service consumers must pass the session AbortSignal and discard results after session changes, as the preview does.

Final automated result: **185 passed, 0 failed, 0 skipped** across five files: 152 regression cases and 33 new authentication cases. Final TypeScript check passed.
