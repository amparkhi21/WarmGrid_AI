# Phase 11.5C — Final frontend AI integration

Implemented on `feature/frontend-integration` after reading the latest backend
Phase 11.5B report. Existing staged/unstaged frontend work was preserved.

- Shelter create/edit supports capacity, occupancy, optional vulnerability and
  all six resource types. Empty values stay unknown; explicit zeros survive.
  New requirements require both counts; known requirements support updates.
  Population validation permits emergency overcrowding and rejects invalid
  vulnerability/counts. Details and requirements use their respective versioned
  backend APIs; they are saved separately.
- Frontend contracts now reflect the reviewed backend worktree, including
  `recordedRequirements`, `missingResourceTypes` and `dataQualityIssues`.
- Dashboard, priority shelters, AI Intelligence, map markers and shelter details
  display actual backend scores/classifications, including PARTIAL responses.
  Unknown scores remain unknown/grey. No client score/classification is invented.
- Input completeness, provisional status, weather expiry/staleness and mandatory
  review remain visible. Confidence scores are not supplied by the backend;
  the UI states this rather than estimating them.
- Proposal actions require `canCreateProposal=true`, non-planning output and
  valid unexpired references. Disabled actions explain planning restrictions,
  absent authorization or expired references. Confirmation rechecks eligibility.
- Sidebar branding fits its width. Login art stays below the text at desktop,
  tablet and mobile sizes; the Winter Intelligence design is retained.

## Verification

- Focused compatibility/rendering tests: **114 passed**.
- Full regression run **once: 323 passed**, preserving all **286 existing tests**
  and adding **37**. TypeScript and the final production build passed.
- Authenticated Edge verification at **http://localhost:5174** used the actual
  Express backend and FastAPI AI engine: all five shelters, scores, per-marker
  colors, map selection, rankings, demand, allocation/comparison, reallocation,
  simulation/comparison and the English/Hindi/Hinglish assistant.
- Observed scores: SH-101 **62.67**, SH-102 **62.48**, SH-103 **61.63**,
  SH-104 **61.88**, SH-105 **61.51**, all returned as **High**.
  Ranking was SH-101, SH-102, SH-104, SH-103, SH-105 while fresh.
  A subsequent real stale-weather window preserved the returned scores with
  STALE/provisional/review warnings; the UI did not relabel weather as fresh.
- The browser also verified role restrictions and recovery from an explicitly
  browser-injected risk-service 503. No application JavaScript exceptions.
- Creation/editing tests used only newly generated DynamoDB Local fixture tables.
  They checked incomplete requirement rejection, unknown vulnerability, explicit
  zero, population validation, overcrowding and versioned resource updates.
  Inventory, donations, allocations, deliveries, identities and the fixture's
  original five shelters were preserved.
- Original database: all **67 items unchanged**, raw before/after fingerprint
  `503a64349d90d492865a295a43f157cc705c71cedf0a2996d1327bada74132f7`.

Evidence and screenshots are in `.verification/phase115c-*`.
Reproduce UI verification with `node scripts/risk-browser.mjs` and
`node scripts/ai-browser.mjs` while the frontend/backend/AI services are running.

## Remaining limits

High/Critical risk still requires NGO review even with complete inputs.
Missing arrival times cause conservative projected incoming; future occupancy
without evidence remains a baseline scenario. Demo/projected recommendations
remain planning-only and cannot create proposals. Provider cadence can create
legitimate stale-weather periods. Basemap tiles depend on OpenStreetMap
connectivity; markers and the accessible shelter list remain available.

No backend or AI Engine files changed. No existing demo enrichment, commit,
push, merge, deployment or Bedrock enablement.
