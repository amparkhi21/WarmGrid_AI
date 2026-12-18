import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import type { Environment } from '../config/env';
import * as dto from '../integrations/dashboard-dto';
import { AIEngineClient, type AIRequestContext, type AITransport } from '../integrations/ai/client';
import type { EntityType, Delivery } from '../models/entities';
import { AppError } from '../utils/app-error';
import type { AlertQuery, AnalyticsQuery, ReportQuery } from '../validators/dashboard';
import { severitySchema, alertCategorySchema } from '../validators/dashboard';
import { DashboardDataLoader, authorizedShelters, readonlyRepositories, validateReportScope, type DashboardData } from './dashboard-data';
import { activityTimeline } from './dashboard-activity';
import { currentCharts, trendCharts } from './analytics-charts';
import { generateAlerts } from './dashboard-alerts';
import { dashboardIntelligence, type IntelligenceAI } from './dashboard-intelligence';
import { demandImpact, deliveryCounts, donationSummary, inventoryReport, metric, selectedDeliveries, selectedDonations, shelterCards, workflowImpact } from './impact-calculations';
import { allocationReviews } from './allocation-calculations';
import { DeliveryService } from './delivery-service';
import { deliveryStatus, hasCustody, terminalDelivery } from './delivery-calculations';
import { safeQuantitySum } from './management-calculations';
import { requestFingerprint } from './donation-service';
import { reportingPeriod, type ReportingPeriod } from './reporting-period';

const forbidden = () => new AppError(403, 'FORBIDDEN', 'Access denied');
const cursorSchema = z.object({ scope: z.string(), version: z.string(), offset: z.number().int().min(0).max(20000) }).strict();
export type AnalyticsSection = 'overview' | 'inventory' | 'donations' | 'deliveries' | 'shelters' | 'impact' | 'trends';
export class DashboardService {
  private readonly loader: DashboardDataLoader;
  constructor(private readonly config: Environment, dependencies: { loader?: DashboardDataLoader; ai?: IntelligenceAI; client?: AITransport } = {}) { this.loader = dependencies.loader ?? new DashboardDataLoader(config); this.ai = dependencies.ai; this.aiClient = dependencies.client ?? new AIEngineClient(config); }
  private readonly ai: IntelligenceAI | undefined;
  private readonly aiClient: AITransport;
  private async read(actor: AuthContext, query: AnalyticsQuery, history: boolean, context: AIRequestContext) {
    const data = await this.loader.load(actor, history, context.signal); validateReportScope(data, actor, query);
    if (actor.role === 'DONOR') data.records.Donation = data.records.Donation.filter(d => d.donorId === actor.userId);
    if (actor.role === 'SHELTER_MANAGER') { data.records.Shelter = authorizedShelters(data, actor); const ids = new Set(data.records.Shelter.map(s => s.id)); data.records.Allocation = data.records.Allocation.filter(a => ids.has(a.shelterId)); data.records.Delivery = data.records.Delivery.filter(d => ids.has(d.shelterId)); }
    return data;
  }
  private metadata(actor: AuthContext, data: DashboardData, period: ReportingPeriod, incomplete = false) {
    return { generatedAt: new Date().toISOString(), readStartedAt: data.readStartedAt, readCompletedAt: data.readCompletedAt, freshness: 'CURRENT_MULTI_READ' as const, transactional: false as const,
      period, dataCompleteness: incomplete ? 'PARTIAL' as const : 'COMPLETE_WITHIN_SCOPE' as const, warnings: [...data.warnings, 'Current state metrics are independent of historical reporting dates. Missing event timestamps are not inferred from record creation.'],
      isDemo: actor.profile.isDemo || Object.values(data.records).some(rows => rows.some(r => r.isDemo)) };
  }
  private page<T>(actor: AuthContext, kind: string, items: T[], query: ReportQuery, versionItems: unknown = items) {
    const { cursor, ...filters } = query, scope = requestFingerprint([actor.organizationId, actor.userId, actor.role, kind, filters]), version = requestFingerprint(versionItems);
    let offset = 0;
    if (cursor) { try { const decoded = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
      if (decoded.scope !== scope) throw new Error(); if (decoded.version !== version) throw new AppError(409, 'DASHBOARD_CHANGED', 'Report data changed; restart pagination'); offset = decoded.offset;
      if (offset > items.length) throw new Error();
    } catch (error) { if (error instanceof AppError) throw error; throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); } }
    const end = offset + query.limit;
    return { items: items.slice(offset, end), totalCount: items.length, nextCursor: end < items.length ? Buffer.from(JSON.stringify({ scope, version, offset: end })).toString('base64url') : null };
  }
  private overview(data: DashboardData, query: AnalyticsQuery, period: ReportingPeriod) {
    const cards = shelterCards(data, query), shelters = cards.filter(s => s.status === 'ACTIVE'), inventory = inventoryReport(data, query, this.config);
    const allocations = data.records.Allocation.filter(a => (!query.shelterId || a.shelterId === query.shelterId) && (!query.collectionCentreId || a.collectionCentreId === query.collectionCentreId) && (!query.resourceType || a.resourceType === query.resourceType));
    const reviewIds = new Set<string>(); for (const s of data.records.Shelter) for (const [id, review] of allocationReviews(s, data.records.Allocation, data.records.Delivery)) if (review.reviewRequired) reviewIds.add(id);
    const centres = data.records.CollectionCentre.filter(c => !query.collectionCentreId || c.id === query.collectionCentreId);
    return { shelters: { total: cards.length, active: shelters.length, recordedOccupancy: safeQuantitySum(shelters.map(s => s.people)), withShortages: shelters.filter(s => s.requirements.some(r => r.netUnmetDemand > 0)).length,
      fulfilledKnownRequirements: shelters.filter(s => s.requirements.length > 0 && s.requirements.every(r => r.physicalShortage === 0)).length,
      requiringAttention: shelters.filter(s => s.reviewRequired || s.requirements.some(r => r.netUnmetDemand > 0 || !r.commitmentConsistent)).length },
      collectionCentres: { total: centres.length, active: centres.filter(c => c.status === 'ACTIVE').length, withLowInventory: new Set(inventory.buckets.filter(i => i.lowStock).map(i => i.centreId)).size }, inventory,
      donations: donationSummary(query.shelterId ? [] : selectedDonations(data, query), query),
      volunteers: { total: data.records.Volunteer.length, active: data.records.Volunteer.filter(v => ['AVAILABLE', 'BUSY'].includes(v.status)).length,
        available: data.records.Volunteer.filter(v => v.status === 'AVAILABLE').length, assigned: data.records.Volunteer.filter(v => data.records.Delivery.some(d => d.volunteerId === v.id && !terminalDelivery(d))).length },
      allocations: { total: allocations.length, pendingApprovals: allocations.filter(a => a.status === 'PROPOSED').length, approved: allocations.filter(a => ['APPROVED', 'RESERVED'].includes(a.status)).length,
        cancelled: allocations.filter(a => a.status === 'CANCELLED').length, requiringReview: allocations.filter(a => reviewIds.has(a.id)).length },
      deliveries: deliveryCounts(selectedDeliveries(data, query)), impact: { resources: demandImpact(cards, query), distributed: inventory, ...workflowImpact(data, query, period) } };
  }
  private readOnlyDeliveries(data: DashboardData) {
    return new DeliveryService(this.config, () => ({ ...readonlyRepositories(data), work: async () => ({ revisions: {}, allocations: data.records.Allocation, deliveries: data.records.Delivery }),
      assignment: async () => data.assignment, history: async () => ({ items: data.history }), replay: async () => undefined,
      commit: async () => { throw new AppError(500, 'READ_ONLY_REPORT', 'Report cannot modify business records'); } }));
  }
  private card(data: DashboardData, d: Delivery, reviewRequired: boolean, eligible: boolean, actions: string[], minimal = false): dto.DeliveryCard {
    const shelter = data.records.Shelter.find(s => s.id === d.shelterId)!, centre = data.records.CollectionCentre.find(c => c.id === d.collectionCentreId)!;
    const location = (r: typeof shelter | typeof centre) => ({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, address: r.address ?? null });
    return { deliveryId: d.id, shelterId: d.shelterId, centreId: d.collectionCentreId, shelter: shelter.name, centre: centre.name, status: deliveryStatus(d) as dto.DeliveryCard['status'], resourceType: d.resourceType, quantity: d.quantity,
      version: d.version, destinationRevision: d.destinationRevision ?? 1, reviewRequired, eligible, nextActions: actions, pickup: minimal ? null : location(centre), destination: minimal ? null : location(shelter),
      custodyStatus: minimal ? null : d.custodyStatus ?? (hasCustody(d) ? 'WITH_VOLUNTEER' : deliveryStatus(d) === 'DELIVERED' ? 'DELIVERED' : deliveryStatus(d) === 'RETURNED' ? 'RETURNED' : 'AT_CENTRE'), updatedAt: d.updatedAt };
  }
  async dashboard(actor: AuthContext, query: ReportQuery, context: AIRequestContext) {
    const period = reportingPeriod(query), data = await this.read(actor, query, true, context), cards = ['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role) ? shelterCards(data, query) : [];
    const metadata = this.metadata(actor, data, period, cards.some(s => s.missingResources.length > 0)), activity = activityTimeline(data, actor, query, period).slice(0, 5);
    const alerts = generateAlerts(data, actor, query, cards, this.config).slice(0, 10), ai = { status: this.config.AI_ENGINE_ENABLED ? 'NOT_REQUESTED' as const : 'DISABLED' as const, endpoint: '/api/v1/dashboard/ai' as const };
    if (actor.role === 'NGO_ADMIN') return dto.dashboardResponseSchema.parse({ role: actor.role, metadata, summary: this.overview(data, query, period), charts: currentCharts(data, cards, query, this.config),
      records: this.page(actor, 'admin-shelters', cards, query), alerts, activity, ai });
    if (actor.role === 'SHELTER_MANAGER') {
      const service = this.readOnlyDeliveries(data), deliveries: dto.DeliveryCard[] = [];
      for (const d of selectedDeliveries(data, query)) {
        try { const result = await service.get(actor, d.id); deliveries.push(this.card(data, d, result.reviewRequired, false, ['VIEW_DELIVERY'])); }
        catch (error) { if (!(error instanceof AppError && error.statusCode === 404)) throw error; metadata.dataCompleteness = 'PARTIAL'; metadata.warnings.push('Some delivery references are unavailable; their details were omitted.'); }
      }
      return dto.dashboardResponseSchema.parse({ role: actor.role, metadata, records: this.page(actor, 'manager-shelters', cards, query),
        deliveries: { items: deliveries.slice(0, 100), totalCount: deliveries.length, hasMore: deliveries.length > 100, directoryEndpoint: '/api/v1/deliveries' }, summary: { shelters: { total: cards.length, active: cards.filter(s => s.status === 'ACTIVE').length }, deliveries: deliveryCounts(selectedDeliveries(data, query)) },
        alerts, activity, ai, charts: currentCharts({ ...data, records: { ...data.records, Inventory: [], CollectionCentre: [], Donation: [], Volunteer: [] } }, cards, query, this.config).filter(c => ['shelter-shortages', 'delivery-status', 'allocation-status', 'stored-risk-distribution'].includes(c.id)) });
    }
    if (actor.role === 'DONOR') {
      const donations = selectedDonations(data, query).toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
      const centres = data.records.CollectionCentre.filter(c => c.status === 'ACTIVE' && (!query.collectionCentreId || c.id === query.collectionCentreId)).toSorted((a, b) => a.id.localeCompare(b.id));
      const items = donations.map(d => ({ id: d.id, collectionCentreId: d.collectionCentreId, resourceType: d.resourceType, quantity: d.quantity, status: d.status, version: d.version, createdAt: d.createdAt, receivedAt: d.receivedAt ?? null, cancelledAt: d.cancelledAt ?? null }));
      return dto.dashboardResponseSchema.parse({ role: actor.role, metadata, profile: { id: actor.userId, name: actor.profile.name }, summary: donationSummary(donations, query), records: this.page(actor, 'donor-donations', items, query),
        eligibleCentres: { items: centres.slice(0, 100).map(c => ({ id: c.id, name: c.name, area: c.area, lat: c.lat, lng: c.lng, address: c.address ?? null })), totalCount: centres.length, directoryEndpoint: '/api/v1/collection-centres/eligible' },
        alerts, activity, attribution: 'DONOR_TO_SHELTER_NOT_RECORDED' });
    }
    const service = this.readOnlyDeliveries(data), profile = await service.volunteer(actor), ownedRows = selectedDeliveries(data, query).filter(d => d.volunteerId === profile.volunteerId), deliveries: dto.DeliveryCard[] = [];
    const free = profile.availability === 'AVAILABLE' && !profile.activeDeliveryId && !profile.custodyDeliveryId && !data.assignment;
    for (const d of ownedRows) {
      let result;
      try { result = await service.get(actor, d.id); }
      catch (error) { if (!(error instanceof AppError && error.statusCode === 404)) throw error; metadata.dataCompleteness = 'PARTIAL'; metadata.warnings.push('Some historical delivery references are unavailable; their details were omitted.'); continue; }
      const status = deliveryStatus(d), actions = ['VIEW_DELIVERY'];
      const busy = profile.availability === 'BUSY' && (!profile.activeDeliveryId || profile.activeDeliveryId === d.id) && (!profile.custodyDeliveryId || profile.custodyDeliveryId === d.id) && (!data.assignment || data.assignment === d.id);
      if (busy && status === 'CLAIMED') { actions.push('UNCLAIM'); if (!result.reviewRequired && !d.pickupRequestedBy) actions.push('REQUEST_PICKUP_CONFIRMATION'); }
      if (busy && !result.reviewRequired && status === 'PICKED_UP') actions.push('START_TRANSIT');
      if (busy && ['PICKED_UP', 'IN_TRANSIT'].includes(status)) actions.push('REPORT_FAILURE');
      if (busy && !result.reviewRequired && status === 'IN_TRANSIT' && !d.completionRequestedBy) actions.push('REQUEST_COMPLETION_CONFIRMATION');
      if (busy && status === 'FAILED' && !d.returnRequestedBy) actions.push('REQUEST_RETURN_CONFIRMATION');
      deliveries.push(this.card(data, d, result.reviewRequired, false, actions));
    }
    const opportunities: dto.DeliveryCard[] = [];
    if (free) { let cursor: string | undefined; do { const page = await service.list(actor, { limit: 100, ...(cursor ? { cursor } : {}), ...(query.resourceType ? { resourceType: query.resourceType } : {}), ...(query.collectionCentreId ? { collectionCentreId: query.collectionCentreId } : {}), ...(query.shelterId ? { shelterId: query.shelterId } : {}) }, 'available');
      for (const item of page.items) { const d = data.records.Delivery.find(d => d.id === item.deliveryId)!; opportunities.push(this.card(data, d, item.reviewRequired, true, ['VIEW_DELIVERY', 'CLAIM'], true)); } cursor = page.nextCursor ?? undefined;
    } while (cursor); }
    return dto.dashboardResponseSchema.parse({ role: 'VOLUNTEER', metadata, profile: { id: profile.id, name: profile.name, availability: profile.availability, version: profile.version,
      activeDeliveryId: profile.activeDeliveryId, custodyDeliveryId: profile.custodyDeliveryId }, summary: { ...deliveryCounts(ownedRows), assigned: ownedRows.length, active: ownedRows.filter(d => !terminalDelivery(d)).length },
      records: this.page(actor, 'volunteer-deliveries', deliveries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.deliveryId.localeCompare(b.deliveryId)), query), opportunities: opportunities.slice(0, 100), opportunitiesTotalCount: opportunities.length, historyEndpoint: '/api/v1/dashboard/activity', alerts, activity });
  }
  async analytics(actor: AuthContext, section: AnalyticsSection, query: AnalyticsQuery, context: AIRequestContext) {
    if (actor.role !== 'NGO_ADMIN') throw forbidden();
    if (query.shelterId && ['inventory', 'donations'].includes(section) || query.collectionCentreId && section === 'shelters') throw new AppError(400, 'UNSUPPORTED_REPORT_FILTER', 'This dimension is not attributable in the requested report');
    const period = reportingPeriod(query), data = await this.read(actor, query, true, context), cards = shelterCards(data, query), overview = this.overview(data, query, period);
    const result = section === 'overview' ? overview : section === 'inventory' ? overview.inventory : section === 'donations' ? overview.donations : section === 'deliveries'
      ? { counts: overview.deliveries, successRate: overview.impact.deliverySuccessRate, averageDuration: overview.impact.averageDeliveryDuration }
      : section === 'shelters' ? { shelters: cards, resources: overview.impact.resources } : section === 'impact' ? overview.impact
      : { historicalInventory: metric(null, null, 'HISTORICAL_INVENTORY', 'HISTORICAL_INVENTORY_SNAPSHOTS_NOT_RECORDED') };
    const chartIds = { inventory: ['inventory-distribution', 'centre-inventory'], shelters: ['shelter-shortages', 'stored-risk-distribution'], impact: ['demand-versus-supply', 'shelter-shortages', 'inventory-distribution'], overview: null, trends: null, donations: ['donations-created', 'donations-received'], deliveries: ['deliveries-completed', 'resources-distributed'] }[section];
    const charts = (section === 'trends' || section === 'donations' || section === 'deliveries' ? trendCharts(data, query, period) : currentCharts(data, cards, query, this.config)).filter(c => !chartIds || chartIds.includes(c.id));
    return dto.analyticsResponseSchema.parse({ metadata: this.metadata(actor, data, period, ['overview', 'shelters', 'impact'].includes(section) && cards.some(s => s.missingResources.length > 0) || charts.some(c => c.completeness !== 'COMPLETE_WITHIN_SCOPE')), result, charts });
  }
  async activity(actor: AuthContext, query: ReportQuery, context: AIRequestContext) {
    const period = reportingPeriod(query), data = await this.read(actor, query, true, context), items = activityTimeline(data, actor, query, period);
    return dto.activityResponseSchema.parse({ metadata: this.metadata(actor, data, period, true), ...this.page(actor, 'activity', items, query) });
  }
  async intelligence(actor: AuthContext, query: { shelterId?: string | undefined; forecastHours: 0 | 24 | 48 }, context: AIRequestContext) {
    if (!['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role)) throw forbidden();
    const q: AnalyticsQuery = { groupBy: 'day', timeZone: 'Asia/Kolkata', ...(query.shelterId ? { shelterId: query.shelterId } : {}) }, period = reportingPeriod(q);
    const data = await this.read(actor, q, false, context), result = await dashboardIntelligence(this.config, data, actor, query.shelterId, query.forecastHours, context, this.ai, this.aiClient);
    return dto.aiDashboardResponseSchema.parse({ metadata: this.metadata(actor, data, period, result.availability !== 'AVAILABLE'), result,
      alerts: generateAlerts(data, actor, q, shelterCards(data, q), this.config, result).filter(a => a.dataSource !== 'DATABASE') });
  }
  async alerts(actor: AuthContext, query: AlertQuery, context: AIRequestContext, summaryOnly = false) {
    if (query.includeAI && !['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role)) throw forbidden();
    const period = reportingPeriod(query), data = await this.read(actor, query, false, context), cards = ['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role) ? shelterCards(data, query) : [];
    const ai = query.includeAI ? await dashboardIntelligence(this.config, data, actor, query.shelterId, 0, context, this.ai, this.aiClient) : null;
    const items = generateAlerts(data, actor, query, cards, this.config, ai ?? undefined).filter(a => (!query.severity || a.severity === query.severity) && (!query.category || a.category === query.category));
    const summary = { total: items.length, bySeverity: Object.fromEntries(severitySchema.options.map(s => [s, items.filter(a => a.severity === s).length])), byCategory: Object.fromEntries(alertCategorySchema.options.map(c => [c, items.filter(a => a.category === c).length])) };
    const common = { metadata: this.metadata(actor, data, period, cards.some(s => s.missingResources.length > 0) || Boolean(ai && ai.availability !== 'AVAILABLE')), summary, ai };
    if (summaryOnly) return dto.alertsSummaryResponseSchema.parse(common);
    return dto.alertsResponseSchema.parse({ ...common, ...this.page(actor, 'alerts', items, query, items.map(a => ({ id: a.id, severity: a.severity, description: a.description, freshness: a.freshness, occurredAt: a.occurredAt, sourceUpdatedAt: a.dataSource === 'DATABASE' ? a.sourceUpdatedAt : null }))) });
  }
}
