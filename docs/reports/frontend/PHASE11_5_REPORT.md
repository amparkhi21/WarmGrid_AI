# Phase 11.5 — AI integration

Working API frontend: http://localhost:5174. Authentication, role guards, Winter
Intelligence design and business workflows are preserved. Only frontend files
changed; no commits, backend changes or existing demo mutations.

## Working features

- Authorized weather aggregates for 24/48 hours, freshness, risk components,
  demand, shortages, ranking, explanations and refresh/retry.
- Interactive map selects authorized shelter details using actual assessments.
  Unknown scores stay grey; low risk is green.
- Allocation advice shows real stock/requirements, fair-share and priority
  contributions, CURRENT/PROJECTED comparison and explanations. Proposal
  conversion requires backend eligibility, unexpired references, explicit
  confirmation and the server proposal key. NGO approval remains separate.
- Advisory reallocation shows commitments, alternatives, whole-bundle eligibility,
  warnings and before/after impact without executing custody changes.
- All eight simulation types, combined scenarios, saved scenario comparison,
  unit-separated charts, requirements, shortages and available risk deltas.
- English/Hindi/Hinglish assistant with suggestions, clear/retry, bounded history
  and explicit deterministic provenance. Bedrock remains disabled.

## Diagnosis and separate upstream fixes

Real demo assessments return null final scores and PARTIAL/manual-review status.
JACKET, SWEATER, GLOVES, SOCKS and OTHER requirements, vulnerable population and
maximum capacity are missing. Legacy blanket fields cannot establish composite
risk. Critical-shelter counts and final risk colors therefore remain unavailable.
Operators must supply actual missing inputs; population/capacity may require a
backend migration or contract extension. No values were invented.

Initial Open-Meteo responses had complete coverage and no provider failure.
Later responses were stale despite future forecast expiry. In the Python
reference, app/utils/weather_analysis.py checks observation age against
weather_current_cache_ttl (600 seconds), while app/services/weather_service.py
can reuse forecasts for weather_forecast_cache_ttl (1800 seconds). The sampled
provider observation interval is 900 seconds. Express also has a bounded AI cache.
Upstream should refresh stale observations in the cached-forecast path and review
freshness policy against actual provider cadence. A supported refresh contract
would help; frontend refresh cannot invalidate provider caches. Frontend
freshness and eligibility safeguards remain intact.

Frontend fixes include actual contract-field mapping, partial/error states,
conservative freshness display, correct risk colors, authorized requests and a
60-second timeout for long AI calculations.

## Verification

- Full regression run once: **286 passed**, zero failed, including the original
  250 plus 36 new tests. TypeScript and production build passed.
- Real Express/FastAPI integration: 40 checked requests, all eight simulations,
  comparisons, explanations, assistant languages and role restrictions. Fixture
  writes used a newly generated isolated local table. Snapshot fingerprinting
  confirmed advisory analysis did not mutate business data.
- Edge browser verified admin/manager intelligence and scope, donor/volunteer
  route denial, weather horizons, allocation/comparison, reallocation, simulation
  charts/reset and multilingual assistant/clear. No application JavaScript
  exceptions; navigation aborted some map image requests.
- A browser-injected risk-service 503 displayed the safe error state; Retry
  recovered through the real API. This outage was simulated, not a live incident.

## Limits

The backend offers one allocation policy, FAIR_SHARE_THEN_GREEDY_PRIORITY.
CURRENT/PROJECTED compare demand, not invented independent algorithms. Weather
provides aggregates rather than hourly series. A demo commitment lacks its
original expected arrival, so delay simulation requires a qualifying commitment;
isolated fixtures verified that scenario. No eligible live proposal conversion
was available while weather was stale, so conversion was not executed in this
phase. Missing demo assessment inputs still require actual data.
