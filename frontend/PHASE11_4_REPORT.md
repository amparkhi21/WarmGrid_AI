# Phase 11.4 — Functional business workflows

Working application: **http://localhost:5174**. Business sidebar routes now render
dedicated pages rather than the overview or workspace placeholders. Authentication,
permissions, the Winter Intelligence theme and existing dashboards remain intact.

Implemented pages/operations:

- Shelters: actual paginated directory, search/status/risk filters, details,
  creation/editing, assigned-manager access, resource requirement updates and shortages.
- Collection centres: actual directory, search/status filters, creation/editing,
  details and centre inventory. Donors receive only the eligible-centre directory.
- Inventory: resource/centre filtering, physical accounting, frozen/low-stock
  indicators, movement history and pagination; no unsupported direct stock writes.
- Donations: eligible centre/resource/quantity form, own or tenant history,
  details, explicit administrator physical receipt and supported cancellation.
- Allocations: proposal form with actual stock, list/details/status filters,
  fresh validation before approval, explicit acknowledgement, rejection/cancellation.
- Volunteers: administrator directory/details; personal availability preferences,
  custody/assignment information, opportunities and personal delivery event history.
- Deliveries: scoped directory/details/history and state filters; eligible claim,
  withdrawal, pickup request/admin confirmation, start transit, receipt request/
  authorized confirmation, failure and physical return request/admin confirmation.
- Simulations: existing advisory temperature-change endpoint; no operational writes.

Mutation forms serialize submissions, retain an operation key for the same uncertain
intent, carry current versions/revisions, display normalized errors and success,
cancel/discard session-obsolete responses, and refresh their affected reads.
Inventory and dashboard navigation load fresh backend data after mutations.
No unsupported endpoints, role bypasses or automatic mutation retries were added.

Verified the full primary workflow in real headless Edge using all four identities:
admin creates/edits centre, creates assigned shelter and updates requirements;
donor registers 100 blankets; admin physically receives them; admin proposes and
approves 40; volunteer claims and requests pickup; admin confirms pickup; volunteer
starts transit and requests receipt; assigned manager confirms receipt. Shelter
availability became 40; final stock was 60 available, 40 distributed, zero reserved
and zero in transit. The dashboard refreshed to actual stock 60.

Additional real UI checks: administrator volunteer directory, volunteer OFFLINE/
AVAILABLE preferences, donor pending-donation cancellation, allocation cancellation
and mobile availability-page overflow. No application console errors or JavaScript
exceptions were observed. Navigation-cancelled requests were recorded normally.

Separate actual HTTP checks in the same isolated fixture covered pickup/failure/
return: failure retained 20 in transit; volunteer request plus administrator physical
return restored it, preserving final 60 available / 40 distributed. These secondary
failure/return checks are HTTP checks, not claimed as browser button coverage.

Mutation testing never used the existing demo table. A fresh independent Express
listener imported the existing compiled backend without modifying backend files.
Its DynamoDB endpoint was fixed to loopback 8001 and its table name to a random
`warmgrid-test-frontend-11-4-*` prefix. Browser test requests from the real frontend
were redirected only inside the isolated test browser to that listener. Responses
were real Express/DynamoDB responses, not mocked payloads. Test tokens/signing
material stayed in process memory. The latest retained table is
`warmgrid-test-frontend-11-4-2553ebb8-0678-4854-bc07-e5fb95af569c`.
Owned test listeners/browsers were closed; existing services were preserved.

Added src/business/ pages, shared form/pagination/mutation controls and action
policy; updated authenticated route dispatch, global business styles and alert
summary invalidation. Added tests/business.test.mjs (24 focused cases) and
scripts/isolated-business.mjs plus scripts/business-browser.mjs. Browser evidence:
ignored `.verification/business-browser-results.json`. No dependency installation.

Known limits: no unsupported manual volunteer assignment or arbitrary inventory
adjustment exists; assignments come from the claim workflow. Destination reassignment
UI is not included; review-required work remains blocked by backend rules.
Simulation availability depends on the configured AI service. Operation keys are
retained in memory while the page remains open; after reload following an uncertain
write, reconcile the server record before starting another intent. Full production
Cognito, cloud deployment and extensive accessibility audits remain outside scope.

Only frontend files were modified. Existing staged/uncommitted work was preserved.
No commits, pushes, merges, branch changes, deployments or existing demo mutations.

Final verification: **250 tests passed, 0 failed, 0 skipped** (226 regressions plus
24 focused business cases). TypeScript and production build passed; the largest
chunk remains about 398 kB, with no bundle-size warning. `git diff --check` passed,
all changed paths remain under frontend/, and localhost:5174 returned HTTP 200.
