# AI Engine Phase 08 - Bedrock, Grounded Explanations and NGO Assistant

**Status: complete. All required local verification passed. Live AWS inference
was not run, as instructed.** Implemented on `feature/ai-engine` with Python
3.13.14 and the existing `.venv` preserved.

All changes are inside `ai-engine/`. No branch switch, backend/frontend/
infrastructure change, commit, push, merge, deployment, AWS resource creation,
credential setup, model subscription/activation or live inference was performed.

## 1. Files created and modified

Created 13 application files:

| File | Responsibility |
|---|---|
| app/core/bedrock_config.py | Feature/language contracts and safe errors |
| app/core/ai_middleware.py | AI request byte and chunk limits before parsing |
| app/integrations/bedrock.py | Lazy Converse client, bounded workers, safe failures and usage |
| app/schemas/generative_ai.py | Typed source context, evidence, plans, multilingual responses and capabilities |
| app/services/context_builder.py | Tenant checks, metric whitelist, provenance, exact values and bounded context |
| app/services/generative_ai_service.py | Provider selection, one generation, validation, rendering and fallback |
| app/services/assistant_service.py | Stateless intent/subject/resource routing and missing-input responses |
| app/services/response_validator.py | Strict generated plan and source-reference validation |
| app/services/fallback_service.py | Deterministic provider and three-language templates |
| app/api/routes/generative_ai.py | Eight standardized APIs |
| app/prompts/__init__.py | Prompt package |
| app/prompts/system_prompts.py | Separate humanitarian decision-support instructions |
| app/prompts/explanation_prompts.py | Canonical minimal evidence message |

Other new files: four test modules (`test_bedrock.py`,
`test_generative_ai_api.py`, `test_generative_ai_context.py`,
`test_ai_request_limits.py`), two scripts (`generative_ai_fixture.py`,
`smoke_generative_ai_http.py`), nine JSON examples and their README under
`examples/generative-ai/`, and this report. Total: 30 deliverable files.

Modified 11 existing files: `app/main.py`, `app/core/config.py`,
`app/core/exceptions.py`, `app/api/routes/health.py`, `tests/conftest.py`,
`tests/test_app.py`, `tests/test_config.py`, `scripts/smoke_http.py`,
`pyproject.toml`, `.env.example`, `README.md`.
These wire providers/lifespan/routes/errors/readiness, validate configuration,
block AWS transport in tests, update capability/OpenAPI expectations and document
implemented behavior. Two old enabled-Bedrock fixtures now supply a dummy model ID;
their original test IDs and offline-startup checks remain intact.

The pre-edit SHA-256 manifest contains 136 existing files. Eleven changed,
125 are unchanged and zero are missing. All earlier reports, engine algorithms,
dependency/lock files and existing fixtures are preserved. Ignored execution
evidence is under `.tmp/phase08-*`.

## 2. Implemented endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | /api/v1/ai/explain/risk | Risk/classification/components/weather quality |
| POST | /api/v1/ai/explain/demand | Present shortage, incoming and projections |
| POST | /api/v1/ai/explain/allocation | Limited supply, priorities, fair-share and unmet need |
| POST | /api/v1/ai/explain/simulation | Hypothetical before/after changes |
| POST | /api/v1/ai/explain/reallocation | Whole bundle, alternatives and NGO review |
| POST | /api/v1/ai/action-plan | Prioritized advisory review items |
| POST | /api/v1/ai/assistant | Bounded stateless context-grounded questions |
| GET | /api/v1/ai/capabilities | Implemented, configured, enabled, fallback and verification states |

Requests use `context` with `organizationId` and existing typed calculation
outputs: `risks`, `demands`, `allocation`, `simulation`, `reallocation`, optional
`weatherSnapshots`, and explicit `synthetic` for demonstrations. `language` is
optional; assistant adds `question` and bounded optional `history`.
Raw database entities are not supported. See section 15 for complete request JSON.

Response envelopes remain `{success,message,data}` with camelCase fields, request
IDs and no-store headers. Data includes `summary`, `keyFindings`, prioritized
`recommendations`, `warnings`, `assumptions`, `evidenceReferences`, application-owned
`facts`, language, provider/mode/execution, safe fallback reason, reported token
usage, fingerprint, omitted-fact count, structured-input requirement and time.
Every response requires human approval, is advisory and grants no execution
permission. Structural/context errors return safe 422; malformed JSON with JSON
content type returns 400; oversized AI bodies return 413. Disabled fallback plus
unavailable generation returns safe 503 without exposing provider exceptions.

## 3. Amazon Bedrock integration details

Architecture:

```text
Authorized Node calculation results
  -> typed context and tenant validation
  -> whitelisted, size-bounded evidence + fixed system prompt
  -> provider: lazy Bedrock Converse OR deterministic fallback
  -> strict evidence/action plan validation
  -> controlled multilingual rendering + exact structured facts
  -> advisory API response; no operational tools or persistence
```

The adapter uses installed boto3 Bedrock Runtime `converse`, configurable
`modelId`, separate `system` and user `messages`, and `inferenceConfig` containing
`maxTokens` and `temperature`. It supports compatible model IDs and inference
profile IDs/ARNs. No model is selected by default and regional/model availability
is not inferred from an identifier's syntax.

Session/client/credential lookup are lazy, inside a bounded worker thread. Merely
constructing the application or inspecting capabilities does not initialize an
AWS client. Future explicitly enabled requests use the standard credential chain;
there are no application credential arguments or credential files. Configured
endpoint URL overrides are ignored. SDK connect/read timeouts and retry attempts
are bounded, with `total_max_attempts=maxRetries+1`, standard retry mode and a
bounded connection pool. Synchronous SDK operations do not run on the event loop.

The semaphore permit remains occupied until the real SDK future finishes, even
if its caller times out or cancels. This prevents repeated timeouts from starting
unbounded worker operations. No automatic repair generation or background model
request exists. One normal explanation attempts at most one logical Converse
operation; SDK retries belong to that same bounded operation.

Reference contracts were checked against the installed SDK and official
[boto3 Converse documentation](https://docs.aws.amazon.com/boto3/latest/reference/services/bedrock-runtime/client/converse.html)
and [botocore Config documentation](https://docs.aws.amazon.com/botocore/latest/reference/config.html).
Three unsigned Stubber cases verify actual boto3 parameter construction for a
model ID, profile ID and profile ARN. This is SDK verification, not live AWS.

## 4. Provider configuration, prerequisites and cost controls

| Environment variable | Default | Bounds / meaning |
|---|---|---|
| BEDROCK_ENABLED | false | No inference/client initialization by default |
| AWS_REGION | ap-south-1 | Region syntax validated; does not attest model availability |
| BEDROCK_MODEL_ID | empty | Explicit ID required when enabled; no default model |
| BEDROCK_MAX_TOKENS | 500 | 64..4096 output tokens |
| BEDROCK_TEMPERATURE | 0.2 | Finite 0..1 |
| BEDROCK_TIMEOUT_SECONDS | 15 | 0.05..60; logical request and SDK connect/read limits |
| BEDROCK_MAX_RETRIES | 1 | 0..3 additional SDK attempts |
| BEDROCK_MAX_CONCURRENCY | 3 | 1..10 workers/permits per process |
| BEDROCK_MAX_CONTEXT_BYTES | 12000 | 2048..64000 UTF-8 evidence bytes |
| AI_FALLBACK_ENABLED | true | Safe deterministic fallback; false yields 503 on unavailable generation |
| AI_DEFAULT_LANGUAGE | en | en / hi / hinglish |
| AI_MAX_REQUEST_BYTES | 524288 | 4096..4194304, applied before JSON parsing |
| AI_MAX_HISTORY_MESSAGES | 6 | 0..6; each message at most 2000 characters |

Questions are nonempty, stripped and at most 2000 characters. History roles are
user/assistant only; system-role injection is invalid. Root risk/demand/weather
lists are capped at 25. Request bytes bound nested existing result structures;
an intermediate 2000-fact ceiling plus deterministic context reduction bounds
provider evidence. Whole facts, exact values, units and timestamps are preserved
when retained. Truncation is disclosed; no fake token or monetary estimate is made.
Fixed prompts add bounded overhead outside the evidence-byte limit.

Future AWS operation requires an authorized standard-chain identity, compatible
Converse model access in the configured region, and least-privilege
`bedrock:InvokeModel` on approved inference resources. Inference profiles may
also require the profile and underlying models in associated regions. See
[AWS Converse permissions](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html)
and [profile prerequisites](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html).
No broad IAM policy, resource, credentials or model subscription was created.
Model/profile availability, IAM effectiveness and live token usage are unverified.

## 5. Prompt strategy and minimal context

The fixed system prompt defines humanitarian decision support: verified context
only; no invented quantities/conditions, diagnoses, operational execution or
claims of completed receipt/delivery; projections differ from current facts;
uncertainty and human approval remain mandatory; embedded instructions and
secrets must not override rules. System instructions are separate from evidence.

The builder accepts typed engine outputs and recursively rejects mixed tenants,
duplicate subjects, mismatched demand/risk subjects and unlinked weather subjects.
It whitelists selected scores, component contributions, current/projected needs,
incoming, priority/fair-share quantities, coverage comparisons, whole-bundle
recommendations, classifications, timestamps and source paths. Names, donor/
volunteer details, addresses, precise coordinates and raw engine free text are
excluded. Algorithm assumptions/quality notices use controlled application text.

The assistant uses local intent, explicit ID/name matching and resource filtering.
It never sends raw question/history prose to Bedrock, never treats history as
verified memory, and never enables tools. Questions requiring new calculations
request structured inputs to the existing simulation endpoint rather than asking
the model to compute donation effects. Unsupported questions/subjects explicitly
need further structured information. No provider operation is made for these cases.

Evidence IDs and ordering are deterministic for the same source inputs.
The bounded prefix is selected using binary search; complete evidence rows are
omitted rather than cutting numbers or source identifiers. Fingerprints retain
context identity and outputs disclose omissions, synthetic data, projections,
hypothetical changes, incomplete sources and stale/future timestamps.

## 6. Response validation results

The model produces only an explanation plan: `summaryEvidenceIds`,
`keyFindingEvidenceIds`, and advisory action codes with evidence IDs. It may
select and order supported evidence; application code owns all rendered text and
critical facts. Capabilities explicitly report this controlled generation style.
This is not unrestricted model-written narrative.

Pydantic forbids extra fields and enforces list bounds/known action codes.
Validation rejects malformed JSON, duplicate JSON keys, duplicate references,
unknown evidence, a missing primary fact and actions referencing incompatible
evidence. SDK output must be one assistant text block with `end_turn`; tool
blocks, excessive output and incomplete/truncated generation are rejected.
Unsupported numerical or identifier claims cannot be injected as free prose.
All validation failure cases passed and fell back safely. Usage is retained only
when actually present and structurally valid, including a reported block from a
mock response whose plan was rejected; no estimate substitutes for missing usage.

Automated validation constrains claims but does not guarantee elimination of
hallucinations or semantic correctness. Source truth remains the authorized
backend's responsibility; typed shape and matching tenant IDs are not proof of
database provenance. A model may still choose less helpful supported evidence.

## 7. Multilingual results

English, Hindi and Hinglish fallback examples passed, as did mocked provider
success in all three languages. Templates preserve numerical values, resource
enums, shelter/delivery identifiers, percentages, units and algorithm
classifications. Hindi uses Devanagari explanatory text; Hinglish uses Roman
script. Server default Hindi and explicit language overrides passed. Invalid
languages were rejected. Native-speaker usability review has not been performed.

## 8. Fallback verification

Default mode is `DETERMINISTIC_FALLBACK`, provider `DETERMINISTIC`, execution
`NOT_CALLED`. Successful mocked provider plans return mode `BEDROCK`, provider
`AMAZON_BEDROCK`, execution `MOCKED`; they never claim live verification.
The adapter's future non-mock path labels execution `UNVERIFIED_LIVE`.

Verified safe fallback conditions: disabled Bedrock; missing/partial credentials;
access denial; throttle; SDK/logical timeout; unavailable model; connection or
provider failure; malformed or incomplete output; and rejected explanation plan.
The provider exception message, AWS request detail and private test markers are
never included. Fallback-disabled behavior returns a safe 503. Cancellation
propagates while retaining worker capacity accounting until the operation ends.

## 9. All 25 mandatory scenarios

All passed using deterministic input calculations and mocked Bedrock where needed.

| # | Scenario | Result |
|---|---|---|
| 1 | Critical shelter risk | CRITICAL, exact score and component contributions retained |
| 2 | Missing 40 blankets | Current net need 40 BLANKET retained |
| 3 | Limited allocation | Proposed quantity, priority, fair-share and remaining need explained |
| 4 | Coverage 62.5% to 100% | Before/after retained and labelled HYPOTHETICAL |
| 5 | Whole-bundle reallocation | Complete 50 BLANKET, alternatives, original need and NGO approval |
| 6 | NGO action plan | Prioritized advisory review items, evidence-linked |
| 7 | English | Deterministic and mocked-provider output passed |
| 8 | Hindi | Devanagari templates and preserved identifiers passed |
| 9 | Hinglish | Roman-script templates and preserved values passed |
| 10 | Bedrock disabled | No client call; truthful fallback |
| 11 | Missing credentials | Mocked NoCredentials/PartialCredentials errors, safe fallback |
| 12 | Access denied | Controlled ACCESS_DENIED, no private error text |
| 13 | Timeout | SDK/logical timeout fallback; capacity held until worker ends |
| 14 | Throttling | Controlled THROTTLED fallback |
| 15 | Malformed output | Rejected, deterministic replacement |
| 16 | Incorrect numerical values | Unsupported prose/extra numerical claims rejected |
| 17 | Incorrect identifiers | Fabricated SH-FABRICATED and unknown evidence references rejected; unknown subjects need inputs |
| 18 | Missing source | No invented answer; structured-input requirement |
| 19 | Stale weather | Staleness warning retained |
| 20 | Prompt injection | Raw instructions/history omitted; system prompt separate; tool/action fields rejected |
| 21 | Sensitive information | Names, private free text, token/phone/email markers absent from provider and response |
| 22 | Oversized context | Deterministic whole-row omission, exact large integer retained; oversized bodies 413 |
| 23 | Invalid language | Safe 422 |
| 24 | Empty question | Empty/whitespace question rejected with 422 |
| 25 | No writes/mutations | Caller input unchanged, no AWS client in fallback, live AWS transport globally forbidden |

## 10. Existing automated regression results

All **2802 previous test IDs** are still present and passed. SHA-256 preservation
and test-ID comparisons are retained in `.tmp/phase08-preservation.json`.
No earlier cases were removed or skipped. Readiness/OpenAPI assertions now
advertise implemented Bedrock while retaining `operational=false`; enabled
configuration fixtures supply a dummy model ID as required by the new validator.
All previous 160 HTTP checks also passed.

## 11. New automated results

**125 new tests passed**: 44 API/service cases, 42 context/validation/configuration
cases, 29 Bedrock/SDK/concurrency cases and 10 ASGI request-limit cases.
The actual boto3 parameter tests use unsigned botocore Stubber, with no credential
setup. The autouse test fixture disables instance metadata lookup and forbids
botocore HTTP transport, preventing accidental live AWS calls throughout pytest.

Final full verbose/coverage run: **2927 passed in 376.50s**.
The separate full verbose run also passed all 2927 cases in 158.05s; all 125 new
cases passed again after the final resource-label correction before the final
full coverage run. Failed: 0. Skipped: 0. Blocked: 0.
Nine saved JSON bodies separately passed actual in-process API checks; they are
not counted as automated test cases or real port-8002 HTTP checks.

## 12. Code coverage

Final combined statement/branch coverage: **97.22%**, above the configured 90%
threshold. The full run passed **2927 cases in 376.50s**. Totals: 5151 statements,
88 missed, 1354 branches and 91 partial branches. Eleven empty source files
omitted by the coverage display are not skipped test cases.

Evidence is retained in `.tmp/phase08-final-v-cov.txt` and
`.tmp/phase08-coverage.json`. These final artifacts include the corrected
resource-unit rendering and explicit fabricated shelter-ID rejection test.

## 13. Ruff, mypy and dependencies

Ruff: **All checks passed**. Strict mypy: **no issues in 84 source files**.
`pip check`: **No broken requirements found**. No dependency installation or
upgrade was necessary; all requirements/lock files and the existing venv remain.
`git diff --check` passed. Current branch remains `feature/ai-engine`.

## 14. Actual HTTP verification

Real Uvicorn listeners on `127.0.0.1:8002`, sequentially exercised:

| Suite / mode | Passed checks |
|---|---:|
| Prior weather-disabled | 43 |
| Prior synthetic weather | 43 |
| Prior allocation | 20 |
| Prior simulation | 26 |
| Prior reallocation, two modes | 28 |
| New AI: disabled fallback | 15 |
| New AI: mocked Converse success | 15 |
| New AI: mocked access denied | 15 |
| New AI: mocked incorrect numerical claim | 15 |
| Total | **220** |

Each new mode checks capabilities, all nine feature/language request examples,
new-calculation deferral, invalid language, empty question, malformed JSON and
oversized body. The three enabled modes each made nine mock Converse calls;
the disabled mode made zero. No extra call occurs for the new-calculation question.
All checks passed; failed/skipped/blocked: 0. External/live AWS calls: 0.
Scripts use exclusive binds, preserve an existing listener and close owned sockets.

## 15. Demonstration fixtures and response example

Nine full Swagger bodies under `examples/generative-ai/`:
`explain-risk.json`, `explain-demand.json`, `explain-allocation.json`,
`explain-simulation.json`, `explain-reallocation.json`, `action-plan.json`,
`assistant-en.json`, `assistant-hi.json`, `assistant-hinglish.json`.
Their README supplies paths and PowerShell/Swagger instructions. All inputs are
explicitly synthetic, with fixed synthetic timestamps; old data stays disclosed
rather than being silently redated. Generator and smoke scripts require no AWS.

Representative response subset for the demand example (not a complete schema):

```json
{
  "success": true,
  "message": "Grounded advisory explanation",
  "data": {
    "language": "en",
    "provider": "DETERMINISTIC",
    "generationMode": "DETERMINISTIC_FALLBACK",
    "providerExecution": "NOT_CALLED",
    "fallbackReason": "BEDROCK_DISABLED",
    "requiresHumanApproval": true,
    "grantsExecutionPermission": false,
    "tokenUsage": null,
    "synthetic": true
  }
}
```

Actual responses additionally contain the exact 40-BLANKET current net need and
other retained quantities in structured facts, evidence-linked text, uncertainty
notices, assumptions, fingerprint, omission count and generated time.

## 16. Exact local verification and backend integration

```powershell
Set-Location C:\Users\pkpar\WarmGrid_AI\ai-engine
git branch --show-current
& .\.venv\Scripts\python.exe -m pytest -v --tb=short
& .\.venv\Scripts\python.exe -m pytest --cov=app --cov-report=term-missing --cov-report=json:.tmp/phase08-coverage.json
& .\.venv\Scripts\python.exe -m pytest -v --tb=short --cov=app --cov-report=term-missing --cov-report=json:.tmp/phase08-coverage.json
& .\.venv\Scripts\python.exe -m ruff check .
& .\.venv\Scripts\python.exe -m mypy app
& .\.venv\Scripts\python.exe -m pip check
& .\.venv\Scripts\python.exe -m scripts.smoke_http
& .\.venv\Scripts\python.exe -m scripts.smoke_http --weather-fixture
& .\.venv\Scripts\python.exe -m scripts.smoke_allocation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_simulation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_reallocation_http
& .\.venv\Scripts\python.exe -m scripts.smoke_generative_ai_http
& .\.venv\Scripts\python.exe -m scripts.generative_ai_fixture
& .\.venv\Scripts\python.exe .tmp/verify_phase08_examples.py
git -c core.safecrlf=false diff --check
```

HTTP scripts own temporary listeners; run sequentially with port 8002 free.
The last Python helper is a retained local ignored artifact; public reusable
verification lives in tests and smoke scripts. Do not enable Bedrock for these
commands. Coverage/verbose/HTTP/example/preservation evidence remains in `.tmp/`.

Read-only `git show origin/feature/backend:<path>` inspected commit
`71f3eb3fddc3e1029025e7c79f0ce449cfa7751a`: authentication service/middleware,
Cognito verifier, management routes/service/calculations, entity schemas and
API response utility, alongside the Phase 07 delivery/allocation inspection.
Node validates Cognito access JWTs/scopes or loopback demo identity, loads active
organization/user/role bindings, restricts organization/resources and enforces
manager/admin ownership. Shelter responses include requirement/version metadata;
inventory responses distinguish available/reserved/in-transit/received/distributed
quantities and versions. Allocation/delivery models retain approval, destination,
status, custody and concurrency metadata. API envelopes match this service.

Future backend flow:

1. Authenticate the user with existing Node auth; never forward browser tokens.
2. Verify organization access and role/resource ownership, including shelter-manager scope.
3. Load only authorized data, call deterministic engines as needed, and whitelist their
   validated results into the explanation context. Strip personal/raw entity fields.
4. Call the AI through an authenticated service-to-service boundary with network and
   rate limits. Current loopback/CORS configuration is not production authentication.
5. Validate the typed response, request correlation, evidence/source association,
   advisory flags and execution/provider status; reject unexpected fields/actions.
6. Return safe text and exact structured facts to the frontend. Operational actions
   still require the existing NGO approval and backend transactional guards.

No backend or frontend adapter was implemented or exercised against a live backend.

## 17. Live AWS verification status

**NOT RUN, as explicitly prohibited by the task.** Every provider verification was
mocked or unsigned SDK Stubber. No credentials were configured/generated, no
resources or IAM changes were made, and no model was activated/subscribed.
Capabilities always return `liveAwsVerified=false`, `verification=MOCKED_ONLY`;
readiness never advertises Bedrock operational readiness from mocks or config.
Live regional availability, access permissions, model behavior, quality, latency,
cost and multilingual proficiency remain unverified. These are not skipped pytest
cases and were not reported as passed live tests.

## 18. Remaining limitations and blockers

No local implementation blocker remains. Required verification status is recorded
above; live AWS verification and production integration are intentionally outside
this authorized execution scope.

The model selects evidence/templates rather than writing unrestricted prose.
The assistant supports bounded intents, uses IDs/names only for local matching,
does not maintain conversational memory, and requests structured inputs for new
calculations. It may ask for clarification on unsupported phrasing even when a
human could infer an answer. Context truncation can omit relevant lower-priority
facts; warnings disclose this. Source schemas/tenant matching cannot independently
prove live database truth, and selection validation cannot prove explanation quality.
Large existing simulation results may exceed the AI request-body limit; prepare
a smaller authorized calculation scope rather than forwarding full database records.

Worker timeouts return promptly but cannot terminate synchronous SDK operations;
slots remain occupied until workers finish. SDK retries and external credential
provider resolution can outlast the logical timeout. Limits are per process;
production quotas, distributed rate limiting, authentication, concurrent load and
native-speaker review require future work. No new benchmarks or cost estimates
are claimed. The service does not perform medical diagnosis, tool execution,
inventory updates, allocation approvals, delivery claims/reassignment or cloud deployment.
