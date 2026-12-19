# Frontend response examples

These complete response envelopes were captured from compiled Express, the real
FastAPI service, live Open-Meteo and fictional isolated DynamoDB Local fixtures.
They contain no real users or live AWS inference. The fixture's isDemo=false entity
flags exercise the engine's production-shaped conversion gate; they do not describe
real production records. Existing demo records were untouched and retain isDemo=true.

Files:

- `risk-dashboard.json`: risk ranking, factors and snapshot metadata.
- `demand-dashboard.json`: single-shelter observed demand/incoming.
- `allocation-recommendation.json`: recommended lines, fairness, remaining stock.
- `simulation-comparison.json`: immutable baseline and two hypothetical scenarios.
- `reallocation-recommendation.json`: whole-bundle advisory destination review.
- `assistant-en.json`, `assistant-hi.json`, `assistant-hinglish.json`: engine fallback.
- `proposal-created.json`: explicit AI proposal; no reservation or approval.

Times, IDs, versions and proposal keys are historical examples. HMAC references
are replaced with `<use-fresh-server-reference>`; obtain a new authenticated result
before conversion. Do not replay these payloads as trusted inputs. Display current
weather freshness and manual-review/partial flags. See ../../../docs/reports/backend/PHASE09_REPORT.md for
request selectors and authorization rules.

Snapshot `dataCompleteness` distinguishes missing fields
from record enumeration completeness. Assistant `answer`/`answerGenerationMode`
distinguish the engine summary from explicitly attributed backend inventory facts;
the three supplied conversations are engine-derived demand answers.
