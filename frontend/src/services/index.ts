import type { ApiClient } from '../api/client';
import { createHealthService } from './health';
import { createAuthService } from './auth';
import { createDashboardService } from './dashboard';
import { createShelterService } from './shelters';
import { createCollectionCentreService } from './collection-centres';
import { createDonationService } from './donations';
import { createInventoryService } from './inventory';
import { createAllocationService } from './allocations';
import { createVolunteerService } from './volunteers';
import { createDeliveryService } from './deliveries';
import { createAnalyticsService } from './analytics';
import { createAlertService } from './alerts';
import { createAIService } from './ai';
import {createPickupService} from './pickups';
import {createWarmAlertService} from './warmalert';
import {createEmergencyService} from './emergencies';
export function createServices(client: ApiClient) {
  return {
    pickups:createPickupService(client),
    warmalert:createWarmAlertService(client),
    emergencies:createEmergencyService(client),
    health: createHealthService(client), auth: createAuthService(client), dashboard: createDashboardService(client),
    shelters: createShelterService(client), collectionCentres: createCollectionCentreService(client), donations: createDonationService(client),
    inventory: createInventoryService(client), allocations: createAllocationService(client), volunteers: createVolunteerService(client),
    deliveries: createDeliveryService(client), analytics: createAnalyticsService(client), alerts: createAlertService(client), ai: createAIService(client),
  };
}
