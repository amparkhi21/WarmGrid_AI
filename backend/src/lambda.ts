import serverless from 'serverless-http';
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { createApp } from './app';
import { loadEnvironment } from './config/env';

// Reuse the Express instance across warm invocations; never open a listening port.
const config = loadEnvironment();
if (config.AUTH_MODE === 'demo') throw new Error('Demo authentication is forbidden in Lambda');
export const handler = serverless(createApp(config)) as APIGatewayProxyHandlerV2;
