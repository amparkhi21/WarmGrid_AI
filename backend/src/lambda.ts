import serverless from 'serverless-http';
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { createApp } from './app';

// Reuse the Express instance across warm invocations; never open a listening port.
export const handler = serverless(createApp()) as APIGatewayProxyHandlerV2;
