import { loadConfig } from '../src/config/env.ts';
import { createApiClient } from '../src/api/client.ts';
import { createHealthService } from '../src/services/health.ts';
const config = loadConfig({ VITE_DATA_MODE: 'api', VITE_API_BASE_URL: process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:5000/api/v1', VITE_API_TIMEOUT_MS: '5000' });
try {
  const result = await createHealthService(createApiClient(config)).check();
  console.log(JSON.stringify({ verification: 'REAL_HTTP_PUBLIC_HEALTH', status: result.status, data: result.data, requestId: result.requestId }));
} catch (error) {
  console.error(JSON.stringify({ verification: 'REAL_HTTP_PUBLIC_HEALTH', status: 'unavailable', code: error.code, message: error.message })); process.exitCode = 1;
}
