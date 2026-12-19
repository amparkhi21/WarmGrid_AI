# WarmGrid AI

**Predict the Cold. Deliver the Warmth.**

Winter Hacks 2026 · Bharat Builds Tour · Blanket Run

![React](https://img.shields.io/badge/React-146C94?style=flat-square) ![TypeScript](https://img.shields.io/badge/TypeScript-285AA0?style=flat-square) ![Node.js](https://img.shields.io/badge/Node.js-32754B?style=flat-square) ![FastAPI](https://img.shields.io/badge/FastAPI-087F75?style=flat-square) ![DynamoDB Local](https://img.shields.io/badge/DynamoDB%20Local-244582?style=flat-square) ![AWS SAM](https://img.shields.io/badge/AWS%20SAM-A54B08?style=flat-square)

When two shelters need blankets and a single collection centre has limited stock, which delivery should leave first? WarmGrid helps an NGO compare winter risk, check what is already on the way, and follow each approved shipment through to receipt.

The full application runs locally with four role-based workspaces, a public help form, DynamoDB Local and a Python planning service. The example records are fictional. This prototype does not dispatch emergency services.

## Demo walkthrough

Start with the [local setup](#run-the-full-application-locally). Open the NGO dashboard, choose a shelter on the map and review its outstanding demand. Run a cold-weather simulation and compare the suggested plan with current stock. Then follow the delivery example below in a separate test dataset.

<!-- Add the recorded demo URL here once it is available. -->

## Application gallery

Captured from the running API-mode application at 1920 × 1080, with fictional demo records and the original interactive snowfall. Click an image to view it at full resolution. Simulations and allocation recommendations are advisory; these captures do not apply operational changes.

| Public experience | NGO operations |
| --- | --- |
| [![Winter landing page with relief coordination actions](docs/screenshots/01-landing.jpg)](docs/screenshots/01-landing.jpg)<br>**Landing page** — Winter Intelligence design and public relief entry points. | [![NGO administrator dashboard with live API metrics and shelter priorities](docs/screenshots/02-ngo-dashboard.jpg)](docs/screenshots/02-ngo-dashboard.jpg)<br>**NGO admin dashboard** — Recorded demand, available supplies and shelter priorities. |
| [![Expanded interactive map of five shelters and assessed winter risk](docs/screenshots/03-shelter-risk-map.jpg)](docs/screenshots/03-shelter-risk-map.jpg)<br>**Shelter risk map** — Authorized shelter locations with assessed risk markers. | [![AI Intelligence with weather observations and explainable shelter risk](docs/screenshots/04-ai-intelligence.jpg)](docs/screenshots/04-ai-intelligence.jpg)<br>**AI Intelligence** — Weather freshness, forecast temperatures and explainable risk. |
| [![What-if simulation results comparing baseline and hypothetical outcomes](docs/screenshots/05-what-if-simulation.jpg)](docs/screenshots/05-what-if-simulation.jpg)<br>**What-if simulation** — Actual AI Engine results without changing operational stock. | [![Smart allocation recommendations based on source inventory and shelter requirements](docs/screenshots/06-smart-allocation.jpg)](docs/screenshots/06-smart-allocation.jpg)<br>**Smart allocation** — Review recommendations and their planning restrictions. |
| [![Emergency Centre showing a fictional active shelter SOS request](docs/screenshots/07-emergency-sos.jpg)](docs/screenshots/07-emergency-sos.jpg)<br>**Emergency SOS** — Authorized urgent requests and NGO response coordination. | [![WarmAlert public form for reporting someone in need](docs/screenshots/08-warmalert.jpg)](docs/screenshots/08-warmalert.jpg)<br>**WarmAlert** — Privacy-conscious community reporting without an account. |
| [![WarmPickup doorstep winter donation collection information](docs/screenshots/09-warmpickup.jpg)](docs/screenshots/09-warmpickup.jpg)<br>**WarmPickup** — Doorstep collection process with authenticated donor scheduling. | [![Relief analytics dashboard with recorded resource and delivery charts](docs/screenshots/10-analytics.jpg)](docs/screenshots/10-analytics.jpg)<br>**Analytics dashboard** — Recorded resource accounting and relief activity charts. |

## Follow a blanket from donation to delivery

In one isolated browser test, a donor offered 100 blankets. The NGO recorded the receipt, approved 40 for a shelter and assigned the shipment through the volunteer workflow. The shelter manager confirmed delivery.

| Confirmed event | Available | Reserved | In transit | Distributed |
| --- | ---: | ---: | ---: | ---: |
| Centre receives 100 | 100 | 0 | 0 | 0 |
| NGO approves 40 | 60 | 40 | 0 | 0 |
| Volunteer picks up 40 | 60 | 0 | 40 | 0 |
| Shelter confirms receipt | 60 | 0 | 0 | 40 |

The four columns account for the same 100 blankets throughout. Conditional writes guard against competing updates. Idempotency keys let a client retry a receipt without adding the stock twice.

## Who uses WarmGrid?

| Workspace | What the user can do |
| --- | --- |
| NGO administrator | Compare shelters on the risk map, review alerts, manage centres and approve allocations. |
| Shelter manager | Update assigned shelter needs, report an emergency and confirm incoming supplies. |
| Volunteer | Claim eligible assignments, collect donations, deliver supplies and record handoffs. |
| Donor | Register donations, schedule a doorstep pickup and track progress. |
| Citizen | Report someone in need without an account and follow up with a reference and private code. |

### Three ways to request or offer help

- **WarmAlert** lets a citizen share a landmark, the number of people affected and the supplies needed. No photo or identity document is required. A report outside a confirmed NGO service area stays pending.
- **Emergency SOS** lets a shelter manager flag urgent needs. The NGO sees an in-app alert, reviews the location and decides how to respond.
- **WarmPickup** connects doorstep collection to centre inspection. In an isolated test, a volunteer collected ten sweaters. Staff accepted eight and rejected two. Inventory increased by eight.

## How recommendations work

1. The backend builds an authorized snapshot of shelter requirements, stock and incoming supplies.
2. FastAPI combines weather from Open-Meteo with shelter data. The weighted risk score considers cold exposure, shortages, vulnerable population and occupancy pressure.
3. The planner compares demand against available stock. Administrators can explore eight what-if scenarios without changing inventory.
4. The UI explains the recommendation and displays missing inputs, stale observations and review requirements. Unknown risk remains unknown. An eligible proposal still needs an authorized decision.

The English, Hindi and Hinglish assistant uses a deterministic fallback in the local demo. Live Amazon Bedrock inference is disabled.

## Architecture and AWS usage

![WarmGrid local architecture and proposed cloud services](docs/assets/warmgrid-architecture.png)

The browser talks to Express. The backend reads and updates DynamoDB Local and sends authorized planning inputs to FastAPI, which retrieves weather data from Open-Meteo.

| Component | Implementation and verification |
| --- | --- |
| DynamoDB Local | Docker Compose runs the database on loopback. The backend uses transactions for receipts, inventory, reservations and handoffs. |
| AWS SAM CLI | Used to validate the [infrastructure template](infrastructure/template.yaml) and package the Lambda application locally. |
| AWS Lambda and API Gateway | The repository includes a handler and infrastructure definitions. Cloud deployment has not been verified. |
| Amazon Cognito | Token verification was tested offline. The local demo uses separate, development-only identities. |
| Amazon SNS | The emergency outbox supports optional notifications. External delivery is disabled. |

## Run the full application locally

Use Node.js 24, Python 3.13, Git and Docker with Compose. The commands below use Windows PowerShell. AWS SAM CLI is required for the template check. The local workflow uses no live AWS credentials. Live weather requires internet access.

### 1. Prepare a fresh checkout

```powershell
git clone https://github.com/amparkhi21/WarmGrid_AI.git
Set-Location WarmGrid_AI
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
py -3.13 -m venv ai-engine/.venv
& ./ai-engine/.venv/Scripts/python.exe -m pip install -r ./ai-engine/requirements.lock
```

### 2. Configure a new local demo

Only run the following block in a fresh checkout without existing private configuration. Keep the tracking secret stable so earlier tracking codes continue to work. Do not commit either configuration file.

```powershell
if ((Test-Path backend/.env) -or (Test-Path frontend/.env.local)) {
    throw 'Existing configuration found. Review it before continuing.'
} else {
function New-WarmGridSecret {
    node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
}
@"
NODE_ENV=development
PORT=5000
CORS_ORIGINS=http://localhost:5174
AWS_REGION=ap-south-1
DYNAMODB_TABLE_NAME=warmgrid-local
DYNAMODB_LOCAL_PORT=8001
DYNAMODB_ENDPOINT=http://127.0.0.1:8001
AUTH_MODE=demo
LOCAL_DEMO_AUTH_ENABLED=true
DEMO_TOKEN_SIGNING_KEY=$(New-WarmGridSecret)
AI_ENGINE_ENABLED=true
AI_ENGINE_URL=http://127.0.0.1:8002
AI_RECOMMENDATION_SIGNING_KEY=$(New-WarmGridSecret)
WARMALERT_ENABLED=true
WARMALERT_TRACKING_SECRET=$(New-WarmGridSecret)
EMERGENCY_NOTIFICATIONS_ENABLED=false
"@ | Set-Content -Encoding ascii backend/.env
Copy-Item frontend/.env.example frontend/.env.local
}
```

### 3. Start the database

```powershell
docker compose -f ./infrastructure/docker-compose.yml up -d --wait dynamodb
```

On a **new, empty local database only**, initialize the fictional records. Run these commands from the repository root. If you already have a populated volume, skip initialization and use only the verification command.

```powershell
npm.cmd --prefix backend run db:setup
npm.cmd --prefix backend run db:seed
npm.cmd --prefix backend run auth:seed
npm.cmd --prefix backend run management:seed
npm.cmd --prefix backend run demo:enrich-risk -- --dry-run
```

Review the proposed risk inputs. To apply them to the new fictional dataset, run `npm.cmd --prefix backend run demo:enrich-risk -- --apply`. Verify the dataset with `npm.cmd --prefix backend run db:verify`.

### 4. Start three terminals

Begin each terminal at the repository root. Keep all three running.

**Terminal 1 · AI engine**

```powershell
Set-Location ai-engine
$env:WEATHER_ENABLED = 'true'
$env:BEDROCK_ENABLED = 'false'
& ./.venv/Scripts/python.exe -B -m uvicorn app.main:app --host 127.0.0.1 --port 8002
```

**Terminal 2 · Backend**

```powershell
npm.cmd --prefix backend run dev
```

**Terminal 3 · Frontend**

```powershell
npm.cmd --prefix frontend run dev
```

Open [WarmGrid AI](http://localhost:5174/#/landing) and choose **Open Dashboard**. For citizen reports, sign in as the NGO administrator and confirm a service area under **Emergency Centre → Citizen Reports** before testing a matching location. Use fictional details throughout.

If the dashboard shows missing data, check [backend health](http://127.0.0.1:5000/api/v1/health) and [AI health](http://127.0.0.1:8002/api/v1/health). An available service can still return stale weather. Review the observation time and missing fields before relying on a score.

## Verification and limits

The team’s local QA run reported **4,077 automated tests passed** and browser checks across **37 role and page combinations**. Workflow tests used isolated data. The demo correctly blocked conversion of planning-only AI recommendations. The delivery example above used an approved operational allocation.

To validate the AWS infrastructure definition locally, run this from the repository root.

```powershell
sam validate --lint --template-file ./infrastructure/template.yaml --region ap-south-1
```

Keep local demo sign-in and the AI service on loopback. Public hosting requires verified user identities, persistent storage, protected service communication and operational controls for reports containing locations.

## Technical guides

[Frontend](frontend/README.md) · [Backend and database](backend/README.md) · [AI engine](ai-engine/README.md) · [Emergency workflow](docs/reports/frontend/PHASE11_7_REPORT.md) · [All phase reports](docs/reports/README.md) · [License](LICENSE)
