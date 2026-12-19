# Phase 11.5A ? Weather freshness and cache reliability

## Root cause

Forecast cache hits returned snapshots for 1800 seconds without requiring fresh
current observations. Analysis correctly marked observations older than the
600-second current limit stale, but the cache path did not attempt a refresh.
`expiresAt` described the forecast fetch TTL rather than the earliest weather
freshness deadline, allowing downstream caches to retain that response too long.
Open-Meteo reports 900-second observation intervals: a successful fetch can still
return an observation older than our unchanged 600-second policy. That remains
stale and cannot be repaired by relabelling its timestamp. No provider timezone
conversion defect was found: transport already requests UTC Unix timestamps.

## Changes

- Independent observation age, current-fetch TTL and forecast-cache TTL checks.
  `WEATHER_OBSERVATION_MAX_AGE_SECONDS` defaults to the configured current TTL
  for compatibility (600 seconds with default settings).
- Refresh current-only data while hourly coverage/cache remain valid; full fetch
  when forecasts expire or cease covering the requested window. Original forecast
  timestamps/absolute age are retained rather than renewed by current refreshes.
- `expiresAt` is the earliest observation/current-cache/forecast deadline. UTC
  normalization preserves actual Unix provider observation instants. `fetchedAt`
  and `cacheAgeSeconds` refer to the oldest retained component of a mixed snapshot.
- Bounded 60-second per-key cooldown for already-stale provider results/failures;
  fresh observations near expiry still refresh immediately when they expire.
  Existing bounded LRU, cancellation-safe single-flight, concurrency limit,
  deadlines and retries remain. Provider Retry-After also applies across requests.
- Failed refresh retains only valid, bounded, explicitly stale fallback with its
  original timestamps and failure reason. Missing measurements stay null.
- Risk scoring checks expiry independently of `isStale`; expired weather remains
  provisional/manual-review and excluded from operational rankings.
- No API fields/routes removed or added. Existing camelCase response shape is
  tested unchanged. Node's existing weather schema accepts these fields.

## Verification

Full regression suite run once: **2960 passed** (all original 2927 plus 33 new),
**97.22% coverage**, in 447.61 seconds. Ruff passed; strict mypy passed for all
84 source files. Focused weather/risk checks: 289 passed.

Live HTTP verification used temporary
loopback port 60448 and stopped afterward, leaving port 8002 untouched.
At 2026-12-18 17:20 UTC, Delhi and Jaipur current/24h/48h requests and cached
repeats all returned 200; forecast coverage was complete. Both cities reported
17:15 UTC observations, correctly fresh until 17:25 UTC. Temperatures were
12.3 C (Delhi) and 14.9 C (Jaipur). These are historical verification readings.
A synthetic shelter request with live Delhi weather produced COMPLETE,
non-provisional risk; incomplete fixture inputs produced null risk and the exact
missing-input issues. No real shelter/database record was changed.

Fixture tests cover expired current with valid forecast, successful current-only
refresh, stale provider timestamps, provider failures and recovery, bounded stale
fallback, Retry-After, concurrent/cancelled callers, partial/missing measurements,
UTC/offset/year boundaries, risk expiry and missing input reporting.
Live evidence: `.tmp/phase11_5a-live.json`. Re-run explicitly with:
`./.venv/Scripts/python.exe -m scripts.verify_weather_freshness_live`.

## Required backend risk inputs

Send trusted organization scope and actual shelter fields: `id`, `organizationId`,
`name`, `area`, `lat`, `lng`, `people`, `needed`, `received`, `temp`, `risk`.
The last four include required legacy aliases; legacy `temp`/`risk` do not replace
weather-derived assessment. Also provide:

- `maxCapacity`: positive integer; absent yields MISSING_CAPACITY.
- `vulnerablePopulation`: known aggregate integer from 0 through `people`;
  absent yields MISSING_VULNERABLE_POPULATION. If supplied, `currentOccupancy`
  must equal `people`.
- `requirements`: JACKET, SWEATER, GLOVES, SOCKS and OTHER each need actual
  `requiredQuantity` and `availableQuantity`; missing entries yield
  MISSING_RESOURCE_REQUIREMENT even when their configured weight is zero.
  BLANKET may use verified legacy `needed`/`received` aliases, or an explicit
  entry matching those aliases. Unknown requirements must not be replaced by zero.
- For positive shortages, authoritative scoped `confirmedIncoming` allocation
  provenance (APPROVED/RESERVED/IN_TRANSIT), or each requirement's verified
  `confirmedIncomingQuantity`. Use an empty provenance list only when the backend
  has established no commitments. Unknown incoming yields MISSING_CONFIRMED_INCOMING.
- Active status and real versions/requirementVersion should accompany operational
  snapshots; versions are needed by downstream proposal safeguards, not by scoring.

These missing-input reports are correct; this patch does not fill unknown values.
Fresh weather alone cannot make an incomplete shelter assessment complete.

## Restart and limits

In the console owning the existing AI service, stop it with Ctrl+C, then:

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
$env:WEATHER_ENABLED = 'true'
$env:BEDROCK_ENABLED = 'false'
& .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8002
```

Restarting drops the process-local cache. The live verifier already checked the
new code on its own temporary port; the existing service was not restarted.
Node's bounded in-memory cache may need to expire before new responses appear.
Provider cadence can legitimately create stale periods under the strict
600-second policy. Cooldown may delay another stale-provider retry by up to 60
seconds. Deduplication/caches are per process and exact existing request key.
No backend, frontend, database or Bedrock changes; no commit/push/deployment.
