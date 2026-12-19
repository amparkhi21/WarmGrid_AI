import { createApp } from './app';
import { loadEnvironment } from './config/env';
import { createLogger } from './utils/logger';

const config = loadEnvironment();
const logger = createLogger(config.LOG_LEVEL);
const server = createApp(config, logger).listen(config.PORT, config.AUTH_MODE === 'demo' ? '127.0.0.1' : '0.0.0.0', () => {
  logger.info('server_started', { port: config.PORT, environment: config.NODE_ENV });
});

server.on('error', () => {
  logger.error('server_start_failed', { port: config.PORT });
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    const timer = setTimeout(() => process.exit(1), 10000);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
    });
  });
}
