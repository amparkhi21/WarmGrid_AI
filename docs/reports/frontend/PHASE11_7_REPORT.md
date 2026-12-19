# Phase 11.7 — Emergency SOS

The existing local app now includes Shelter Manager SOS submission and authorized
Emergency Centre pages at `#/emergencies`. The working global interactive snowfall
is retained above routing, including its saved animation preference.

Managers select an assigned shelter, complete validated emergency details and
explicitly confirm submission. The server derives requester, organization,
location and timestamps. NGO Admins receive in-app alerts, acknowledge requests,
record demand reconciliation, link existing same-shelter allocations, mark work
in progress and resolve or cancel requests. Managers see current status, linked
delivery progress, resolution notes and a persistent activity timeline.

The visible application polls every five seconds, cancels on hide/logout and
refreshes on focus. Requests do not overlap within the poller; notification IDs
are deduplicated in memory. No emergency records or authentication tokens are
stored in localStorage. Existing navigation, login, business and AI flows remain.

Each mutation atomically writes the SOS, versioned history, audit entry and
durable idempotency result. Creation also writes a duplicate-active-request guard
and outbox entry. Closing a request releases its guard. Tenant isolation, assigned
shelter checks, active identity checks, optimistic locking and rate limits apply.

Allocation review reuses the existing shortage and confirmed-incoming calculation
and the AI integration when available. SOS quantities are always shown separately;
they never automatically change requirements. Administrators must explicitly
review/reconcile recorded requirements. Additional demand is entered only through
the existing shelter-requirements workflow. Existing proposal eligibility,
version/freshness checks, human approval and inventory safeguards remain in force.
SOS submission and operational stock review work without the AI/weather service.

Verification commands:

Verified: **336 frontend tests**, **536 backend unit tests**, **211 backend
integration tests**, both TypeScript checks, both production builds and SAM lint
validation passed. The two-context SOS browser workflow passed, including mobile
form loading and layout, automatic NGO notification, acknowledgement, explicit
reconciliation, progress, resolution and history. Existing demo fingerprints
matched before and after; external SNS/email/SMS delivery was not activated.

```powershell
# frontend/
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
node scripts/snowfall-browser.mjs
node scripts/emergency-browser.mjs

# backend/
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run build

# project root
sam.cmd validate --lint --template infrastructure/template.yaml
```

The SOS browser check starts an isolated Vite server and a new DynamoDB Local
fixture table. It uses two independent authenticated Edge browser contexts and
verifies submission, automatic NGO notification, acknowledgement, reconciliation,
resolution, manager updates, responsive layouts, permission checks and persistent
snowfall. Before/after fingerprints verify that the existing `warmgrid-local`
records are unchanged. Artifacts are in `.verification/emergencies/`. Backend
integration tests cover duplicates, races, tenant/role restrictions, AI outage,
notification failure, retries, deduplication, lease recovery and retry exhaustion.

## Optional AWS activation

External notifications remain disabled by default:

```dotenv
EMERGENCY_NOTIFICATIONS_ENABLED=false
EMERGENCY_SNS_TOPIC_ARN=
```

The SAM template adds an optional FIFO SNS topic, scheduled Lambda outbox worker,
dedicated logs and scoped IAM policies, all conditional on the default-false
`EnableEmergencyNotifications` parameter. No subscriptions are created. Future
activation requires an explicitly authorized deployment, production Cognito/API
configuration, the FIFO topic ARN and independently configured approved consumers.
No AWS resources were created or deployed and no real SNS/email/SMS was sent.

Enabled notifications use durable leases, bounded exponential retries and a
stable FIFO deduplication ID. Consumers must also deduplicate the stable
event/emergency ID beyond SNS's deduplication window and review the current SOS
state before acting.
Requests created while notifications are disabled remain externally disabled;
turning on future delivery does not silently notify historical disabled records.
Published messages contain only the event, opaque emergency ID and timestamp.
Descriptions, people, requester details and precise locations are excluded.

UI states distinguish a saved SOS, in-app availability, pending/retrying/failed
external delivery and **SNS acceptance**. SNS acceptance never claims recipient
delivery. Failed external notifications never delete or roll back a saved SOS.
