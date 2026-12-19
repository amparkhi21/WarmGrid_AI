# Synthetic generative AI requests

These nine complete Swagger request bodies contain invented, aggregate data and
`context.synthetic=true`. Calculation outputs come from the existing deterministic
engines with synthetic weather. No AWS or live weather call is needed.

| File | POST path under /api/v1/ai/ | Demonstration |
|---|---|---|
| explain-risk.json | explain/risk | CRITICAL shelter, component contributions and weather |
| explain-demand.json | explain/demand | 40 BLANKET current net need, incoming commitments |
| explain-allocation.json | explain/allocation | Limited supply, priority and fair-share proposals |
| explain-simulation.json | explain/simulation | Hypothetical resource coverage 62.5% to 100% |
| explain-reallocation.json | explain/reallocation | Complete 50-BLANKET bundle and approval boundary |
| action-plan.json | action-plan | Advisory review priorities using risk and demand |
| assistant-en.json | assistant | English question using SH-101 |
| assistant-hi.json | assistant | Hindi question using SH-101 |
| assistant-hinglish.json | assistant | Roman-script Hindi question using SH-101 |

From `ai-engine/`, leave `BEDROCK_ENABLED=false` and run:

```powershell
& .\.venv\Scripts\python.exe -m app
```

Open `http://127.0.0.1:8002/docs`, choose the indicated operation, select
**Try it out**, and paste the entire JSON body. Responses use
`generationMode=DETERMINISTIC_FALLBACK` with `providerExecution=NOT_CALLED`.
Do not enable Bedrock to try these examples. They remain useful after their
timestamps age; outputs disclose older calculations and expired weather.

PowerShell request:

```powershell
Invoke-RestMethod -Method Post `
  -Uri http://127.0.0.1:8002/api/v1/ai/explain/demand `
  -ContentType application/json `
  -InFile .\examples\generative-ai\explain-demand.json
```

Regenerate the complete examples using the fixed synthetic capture clock:

```powershell
& .\.venv\Scripts\python.exe -m scripts.generative_ai_fixture
```

The model-facing context omits raw names, coordinates, free-text explanations,
questions/history and unrelated data. Numerical facts are copied exactly into
application-owned structured fields; generated plans can only select evidence
references and allowed review templates. Unknown or stale information stays
explicit. Generated text cannot approve allocations or operational actions.

These are calculated-output snapshots, not arbitrary database entities. A future
Node adapter must supply only results authorized for the current user and
organization. The AI engine does not authenticate browser tokens or verify
database provenance. See [the Phase 08 report](../../../docs/reports/ai-engine/AI_PHASE08_REPORT.md).
