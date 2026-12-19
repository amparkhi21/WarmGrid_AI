# Synthetic What-If demonstrations

All eight JSON files are fictional, standalone planning inputs. Shelter, centre
and inventory entities have isDemo=true; normalized source weather retains
source=SYNTHETIC_FIXTURE and isSynthetic=true. No file represents a real NGO,
shipment, weather observation, donation receipt or live inventory export.

| File | Use |
|---|---|
| baseline.json | Shared three-shelter, two-centre, BLANKET/JACKET baseline; embed as baseline |
| compare-five-scenarios.json | POST /api/v1/simulation/compare |
| run-additional-donation.json | POST /api/v1/simulation/run |
| run-cold-weather.json | POST /api/v1/simulation/run |
| run-occupancy-increase.json | POST /api/v1/simulation/run |
| run-delivery-delay.json | POST /api/v1/simulation/run |
| run-centre-unavailable.json | POST /api/v1/simulation/run |
| validate-invalid-reduction.json | POST /api/v1/simulation/validate; expect valid=false |

The baseline has blanket requirements 100/80/60, centre stock 90/60, and 20
incoming blankets due at SH-002 in 12 hours. Projected blanket net demand is
220 and source stock 150. Jacket requirements are 40/30/20 and source stock
30/15. All six requirement rows are explicit, including zero quantities.

The five comparison scenarios add 100 blankets, decrease temperatures by 5
Celsius, grow SH-000 projected occupancy by 30%, delay the incoming shipment
from 12 to 36 hours, and exclude CC-001 from new recommendations. Incoming
commitments remain intact when their source centre becomes unavailable.

The occupancy demonstration needs an explicit server planning policy to change
resource need. For a one-blanket-per-person example, set this before startup:

```powershell
$env:DEMAND_CONFIG='{"policies":[{"resourceType":"BLANKET","perPerson":1.0}]}'
& .\.venv\Scripts\python.exe -m app
```

Without this policy, verified requirements remain and the simulation explains
that no per-person rate was invented. Temperature does not add resource demand
unless a separate explicit Phase 04 weather-buffer policy is enabled.

All results are simulationOnly and planningOnly. Show those labels, source
timestamps, assumptions, nullable metrics, manual-review and per-scenario
COMPLETED/PARTIAL/INVALID status. Display coverage changes in percentage points.
COMPLETED describes numerical calculation, not real-world feasibility. A
conditional preference ranks one explicit resource/objective, not all resources
or every possible scenario. Do not submit simulation recommendations to
allocation proposal or approval endpoints.

Files preserve their capture timestamp and support historical replay. Current
source/forecast age is flagged separately without redating old data. To create
a new synthetic capture from the project directory:

```powershell
& .\.venv\Scripts\python.exe -m scripts.simulation_fixture
```

For Swagger, paste a complete run/compare/validate request, not baseline.json
alone. API fields are camelCase and responses use success/message/data. Local
testing uses http://127.0.0.1:8002; production browser access must go through an
authenticated Node adapter, which is outside this phase. Existing CORS policy
does not authenticate callers. Full contracts, PowerShell examples and measured
verification results are in the root README and [the simulation report](../../../docs/reports/ai-engine/AI_PHASE06_REPORT.md).
