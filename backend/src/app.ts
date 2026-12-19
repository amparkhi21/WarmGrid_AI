import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { loadEnvironment, type Environment } from './config/env';
import { requestId } from './middleware/request-id';
import { requestLogger } from './middleware/request-logger';
import { errorHandler, notFound } from './middleware/error-handler';
import { apiRouter } from './routes';
import { AppError } from './utils/app-error';
import { createLogger, type Logger } from './utils/logger';
import { createAuthRouter } from './routes/auth';
import { AuthService } from './auth/service';
import { ManagementService } from './services/management-service';
import { createCentreRouter, createShelterRouter } from './routes/management';
import { DonationService } from './services/donation-service';
import { createDonationRouter, createEligibleCentreRouter, createInventoryRouter } from './routes/donations';
import { AllocationService } from './services/allocation-service';
import { createAllocationRouter } from './routes/allocations';
import { DeliveryService } from './services/delivery-service';
import { createDeliveryRouter, createVolunteerRouter } from './routes/deliveries';
import { AIService } from './services/ai-service';
import { createAIRouter } from './routes/ai';
import { DashboardService } from './services/dashboard-service';
import { createDashboardRouter } from './routes/dashboard';
import { AIEngineClient } from './integrations/ai/client';
import {EmergencyService} from './services/emergency-service';
import {createEmergencyRouter} from './routes/emergencies';
import {WarmAlertService} from './services/warmalert-service';
import {createPublicWarmAlertRouter,createWarmAlertRouter} from './routes/warmalert';
import {PickupService} from './services/pickup-service';
import {createPickupRouter} from './routes/pickups';

export function createApp(config: Environment = loadEnvironment(), logger: Logger = createLogger(config.LOG_LEVEL), authService?: AuthService, managementService?: ManagementService, donationService?: DonationService, allocationService?: AllocationService, deliveryService?: DeliveryService, aiService?: AIService, dashboardService?: DashboardService, emergencyService?:EmergencyService) {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || config.CORS_ORIGINS.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new AppError(403, 'CORS_ORIGIN_DENIED', 'Origin is not allowed'));
    },
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-ID'],
    credentials: false,
    maxAge: 600,
  }));
  app.use(express.json({ limit: config.JSON_BODY_LIMIT_BYTES }));
  const authentication = authService ?? new AuthService(config);
  const warmAlert = new WarmAlertService(config);
  app.use('/api/v1/public/warmalert',createPublicWarmAlertRouter(config,warmAlert));
  app.use('/api/v1/auth', createAuthRouter(config, logger, authentication));
  // Unconfigured/disabled mode retains the health-only foundation. Business
  // routes become available only alongside an explicitly configured auth mode.
  if (config.AUTH_MODE !== 'disabled') {
    app.use('/api/v1/pickups',createPickupRouter(config,authentication,logger,new PickupService(config)));
    app.use('/api/v1/warmalert',createWarmAlertRouter(config,authentication,logger,warmAlert));
    const management = managementService ?? new ManagementService(config);
    const donations = donationService ?? new DonationService(config);
    const deliveries = deliveryService ?? new DeliveryService(config);
    const aiClient = new AIEngineClient(config);
    const intelligence = aiService ?? new AIService(config, { client: aiClient, allocations: allocationService ?? new AllocationService(config) });
    app.use('/api/v1/emergencies',createEmergencyRouter(config,authentication,logger,emergencyService??new EmergencyService(config,intelligence)));
    app.use('/api/v1', createDashboardRouter(config, authentication, logger, dashboardService ?? new DashboardService(config, aiService ? { ai: aiService } : { client: aiClient })));
    app.use('/api/v1/ai', createAIRouter(config, authentication, logger, intelligence));
    app.use('/api/v1/deliveries', createDeliveryRouter(config, authentication, logger, deliveries));
    app.use('/api/v1/volunteers', createVolunteerRouter(config, authentication, logger, deliveries));
    app.use('/api/v1/allocations', createAllocationRouter(config, authentication, logger, allocationService ?? new AllocationService(config)));
    app.use('/api/v1/donations', createDonationRouter(config, authentication, logger, donations));
    app.use('/api/v1/inventory', createInventoryRouter(config, authentication, logger, donations));
    app.use('/api/v1/collection-centres/eligible', createEligibleCentreRouter(config, authentication, logger, donations));
    app.use('/api/v1/shelters', createShelterRouter(config, authentication, logger, management));
    app.use('/api/v1/collection-centres', createCentreRouter(config, authentication, logger, management));
  }
  app.use('/api/v1', apiRouter);
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
