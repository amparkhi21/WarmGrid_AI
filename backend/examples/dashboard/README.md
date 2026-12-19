# Dashboard response examples

These are complete JSON response envelopes captured from the compiled Express
backend using actual DynamoDB Local records in an isolated synthetic table.
The AI example used the real FastAPI engine and Open-Meteo; no Bedrock was called.
They are historical examples, not current production data or mutation payloads.

| File | GET endpoint / role |
| --- | --- |
| admin-dashboard.json | /api/v1/dashboard — NGO_ADMIN |
| shelter-manager-dashboard.json | /api/v1/dashboard — SHELTER_MANAGER |
| volunteer-dashboard.json | /api/v1/dashboard — VOLUNTEER |
| donor-dashboard.json | /api/v1/dashboard — DONOR |
| ai-dashboard.json | /api/v1/dashboard/ai — NGO_ADMIN, actual partial AI inputs |
| ai-unavailable.json | /api/v1/dashboard/ai — independent unavailable service configuration |
| inventory-analytics.json | /api/v1/analytics/inventory |
| donation-analytics.json | /api/v1/analytics/donations |
| delivery-analytics.json | /api/v1/analytics/deliveries |
| impact-analytics.json | /api/v1/analytics/impact |
| shelter-analytics.json | /api/v1/analytics/shelters |
| trend-analytics.json | /api/v1/analytics/trends |
| alerts.json | /api/v1/alerts?limit=100 |
| alerts-summary.json | /api/v1/alerts/summary |
| activity-timeline.json | /api/v1/dashboard/activity |

The fixture added one fictional pending donor-owned donation only to the isolated
table so the donor example has established ownership. Anonymous legacy donations
were not assigned to that donor by name. Existing demo records were unchanged.
The captured timeline contains only events actually logged during that fixture's
setup. Unrecorded legacy receipt/completion events are not invented. The database
integration suite separately exercises real receipt/approval/custody/completion
events and verifies their sanitized, deduplicated timeline and trends.

Use role-specific structures; donor/volunteer/manager payloads deliberately omit
admin-only fields. Null historical series and Unknown AI risk are meaningful.
Percentages are per compatible category, and unit RECORDED_CATEGORY_COUNT does not
imply a physical-unit conversion. Stock reservations and incoming commitments
must not be added to freelyAvailable or physical fulfilment.

See [PHASE10_REPORT.md](../../../docs/reports/backend/PHASE10_REPORT.md) for all selectors, formulas,
authorization rules, null reasons, chart mapping and exact testing commands.
