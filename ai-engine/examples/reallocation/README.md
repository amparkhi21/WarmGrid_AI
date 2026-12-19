# Synthetic reallocation requests

All eight JSON files are complete Swagger request bodies. They contain invented
entities, explicit `demonstrationOnly=true`, `isDemo=true` entities and synthetic
weather. They authorize no operational action. Historical demonstration time is
the source capture time; current requests use the server clock and freshness checks.

Start the service from `ai-engine/` with the existing virtual environment:

```powershell
& .\.venv\Scripts\python.exe -m app
Start-Process http://127.0.0.1:8002/docs
```

Expand the indicated operation, select **Try it out**, and paste the entire file.

| File | POST operation under /api/v1/reallocation/ | Expected result |
|---|---|---|
| mid-route-cancellation.json | recommend | Original need zero; move complete 50-blanket bundle |
| whole-bundle-alternatives.json | recommend | Three alternatives: two fit 50, one with need 30 excluded |
| no-eligible-destination.json | recommend | NO_ELIGIBLE_DESTINATION; two needs of 25 cannot split 50 |
| competing-deliveries.json | batch | DL-000 gets 50 of need 60; DL-001 cannot fit remaining 10 |
| same-shelter-reconfirmation.json | recommend | RECONFIRM_CURRENT_DESTINATION with current requirement revision |
| partial-original-requirement.json | recommend | MANUAL_REVIEW_REQUIRED; original still needs 20 of 50 |
| simulate-reassignment.json | simulate | Valid hypothetical commitment shift, inventory unchanged |
| validate-reassignment.json | validate | Snapshot feasibility only, grantsExecutionPermission=false |

Send a complete example from PowerShell:

```powershell
Invoke-RestMethod -Method Post `
  -Uri http://127.0.0.1:8002/api/v1/reallocation/recommend `
  -ContentType application/json `
  -InFile .\examples\reallocation\mid-route-cancellation.json
```

Regenerate synthetic timestamps and bodies with:

```powershell
& .\.venv\Scripts\python.exe -m scripts.reallocation_fixture
```

The two cancellation/alternatives examples intentionally share the same source
to show the cancellation trigger and the complete candidate comparison. No live
weather or external network is needed. Eight generated files were independently
verified through the actual in-process API; the HTTP smoke scripts separately
exercise a real listener on port 8002.

A future Node adapter must whitelist the delivery/allocation DTO fields, attach
trusted tenant/version/requirement metadata and attest complete work records.
Do not forward volunteer names, phone numbers, addresses, tokens or arbitrary
backend entity fields. Current coordinates are optional; an approximate reference
needs a label. The AI does not provide GPS tracking or driving directions.

See [the Phase 07 report](../../../docs/reports/ai-engine/AI_PHASE07_REPORT.md) for the exact backend payload,
trade-offs and approval boundary.
