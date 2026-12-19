# Phase 11.5B — Backend risk inputs and AI integration

Read the AI worktree's `AI_PHASE11_5A_REPORT.md`, Python schemas and scoring,
demand/allocation services directly. Changes are confined to `backend/`.

## Fixes

- Existing shelter models already supported capacity, occupancy, vulnerability
  and six resource types. Create/update validation and persistence now preserve
  unknown vulnerability and omitted requirements instead of turning them into
  confirmed zeros. New resource entries require both quantities; partial updates
  remain valid for known entries. Creation requires known occupancy and blanket
  quantities. Positive capacity, safe nonnegative integers, vulnerability within
  occupancy and matching blanket/population aliases remain enforced. Emergency
  overcrowding remains valid.
- Snapshots include explicit resource requirements and authoritative incoming
  summaries, with legacy blanket fallback. Five explicit non-blanket entries plus
  legacy blanket aliases count as complete requirements. Missing categories are
  identified individually. Delivery completion no longer persists fabricated
  zero requirements for unrelated resources.
- Incoming uses active APPROVED/RESERVED/IN_TRANSIT allocations once per ID;
  deliveries corroborate quantities and destinations. Completed/returned stock,
  cancelled work, duplicate delivery links, missing explicit references, terminal
  custody and conflicting destinations cannot become new incoming stock.
  Inconsistent commitments fail closed with `AI_COMMITMENT_INCONSISTENT`.
  Donation pledges are excluded. Confirmed empty incoming lists follow complete
  scoped database reads.
- Shelter APIs expose `recordedRequirements` and `missingResourceTypes` alongside
  the compatible legacy numeric requirement view. Dashboard risk cards expose
  `dataQualityIssues` with engine issue codes/messages.

## Actual API verification

Used DynamoDB Local **8001** and the actual FastAPI service **8002**, Bedrock off.
Only newly generated isolated test tables were enriched or used for proposals.
Weather, risk, ranking, current/projected demand, allocation and dashboard APIs
returned **200** through authenticated backend HTTP requests.

At 2026-12-19 04:18 UTC, fictional enriched shelter copies with real, fresh
Open-Meteo weather returned COMPLETE, non-provisional risk inputs/results:

| Shelter | Score | Level |
|---|---:|---|
| SH-101 | 62.67 | High |
| SH-102 | 62.48 | High |
| SH-103 | 61.63 | High |
| SH-104 | 61.88 | High |
| SH-105 | 61.51 | High |

Ranking: SH-101, SH-102, SH-104, SH-103, SH-105. These are historical test
results from fictional inputs, not asserted real-world shelter assessments.
Incomplete records correctly returned null risk with MISSING_CAPACITY,
MISSING_VULNERABLE_POPULATION and MISSING_RESOURCE_REQUIREMENT.

Demo recommendations remained planning-only. A separate, explicitly fictional
operational-path fixture in another isolated table produced an eligible actual
AI recommendation: **100 blankets → HTTP 201 PROPOSED**. Replaying returned the
same proposal, with inventory, deliveries and identities unchanged. No approval
or stock movement was performed. That fixture uses `isDemo=false` solely to test
the operational contract; none of the five demo shelters was promoted.

## Remaining PARTIAL causes and limits

- Dashboard PARTIAL with complete risk data is expected: the engine sets
  `manualReviewRequired=true` for High/Critical risk. Scores and ranking remain
  visible; this does not indicate an unavailable engine.
- AL-1/DL-1 and AL-2/DL-2 have no recorded arrival time. Their **80** and **60**
  blankets count once in current incoming; projected timing conservatively
  excludes them (`CONSERVATIVE_INCOMING_TIMING`). Snapshot completeness therefore
  remains PARTIAL. Enrichment does not invent delivery ETAs.
- Without authorized future occupancy evidence, 24-hour demand is a labeled
  BASELINE_SCENARIO, not a trend forecast. Projected/demo recommendations remain
  planning-only by engine policy.
- Open-Meteo's 15-minute observation cadence can exceed the unchanged 10-minute
  freshness limit. A live 04:11 UTC check returned a correctly stale 04:00
  observation, despite complete forecast coverage. Expired/stale weather is
  never relabeled or retained in the backend weather cache.
- Existing real/historical unknown inputs remain unknown. No automatic migration
  can establish whether old zero-filled entries were explicitly confirmed.

## Opt-in fictional demo enrichment

`demo:enrich-risk` defaults to dry-run and prints complete before/after shelter
records. Apply is atomic across changed shelters and idempotent. It requires an
active demo organization, exact original IDs/names/coordinates and demo flags,
and an HTTP loopback DynamoDB endpoint on port 8001. It refuses incompatible
occupancy or unresolved stock/commitment records. Known values and legacy blanket
totals are preserved; only missing shelter inputs are filled. Fictional new
non-blanket available quantities are zero; OTHER requirement is explicitly zero.

| Shelter | Capacity | Vulnerable | Jacket | Sweater | Gloves | Socks | Other |
|---|---:|---:|---:|---:|---:|---:|---:|
| SH-101 | 200 | 65 | 110 | 100 | 140 | 180 | 0 |
| SH-102 | 160 | 50 | 90 | 85 | 110 | 145 | 0 |
| SH-103 | 140 | 35 | 70 | 65 | 90 | 120 | 0 |
| SH-104 | 110 | 30 | 55 | 50 | 70 | 95 | 0 |
| SH-105 | 60 | 10 | 20 | 20 | 30 | 40 | 0 |

Exact PowerShell commands (npm.cmd avoids this machine's npm.ps1 policy):

```powershell
Set-Location C:\Users\pkpar\WarmGrid_Backend_Integration\backend
$env:DYNAMODB_ENDPOINT = 'http://127.0.0.1:8001'
$env:DYNAMODB_TABLE_NAME = 'warmgrid-local'
npm.cmd run demo:enrich-risk -- --dry-run
npm.cmd run demo:enrich-risk -- --apply
```

The requested `npm run demo:enrich-risk` entry point is also available wherever
the npm shell launcher is enabled. **Enrichment was not executed against the
existing demo table.** Raw before/after comparison preserved all **67** original
items, including identities and business records (fingerprint
`88daf33a7db118944f2095d0649c53cccce28476a7a5a6a54f5c6596bc86486f`).

## Checks and frontend work

- All **699 existing tests preserved**, plus **29 new tests**: 531 unit and
  197 isolated database integration tests. TypeScript, production build and
  `sam validate --lint` pass.
- Reproduce live workflow without enriching the existing database:
  `npm.cmd run verify:risk-workflow -- --require-fresh`. It creates isolated
  tables; stale/incomplete provider weather intentionally prevents success.
  Run without `--require-fresh` to inspect current freshness safeguards.
- Detailed local evidence: `.tmp/phase11_5b-fresh-evidence.json`.
- Frontend files were untouched. Forms should collect capacity, occupancy,
  optional known vulnerability and both quantities for each known resource.
  Use `recordedRequirements`/`missingResourceTypes` to distinguish unknown from
  explicit zero. Render null scores as unknown, show `dataQualityIssues` and
  manual-review/freshness flags, retain numeric scores on PARTIAL dashboards,
  and enable conversion only when `canCreateProposal=true`.

No database reset, Bedrock enablement, commit, push, merge or deployment.
