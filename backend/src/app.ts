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
import type { AuthService } from './auth/service';

export function createApp(config: Environment = loadEnvironment(), logger: Logger = createLogger(config.LOG_LEVEL), authService?: AuthService) {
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
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
    exposedHeaders: ['X-Request-ID'],
    credentials: false,
    maxAge: 600,
  }));
  app.use(express.json({ limit: config.JSON_BODY_LIMIT_BYTES }));
  app.use('/api/v1/auth', createAuthRouter(config, logger, authService));
  app.use('/api/v1', apiRouter);
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
