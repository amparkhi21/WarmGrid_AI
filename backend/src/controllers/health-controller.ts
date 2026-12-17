import type { RequestHandler } from 'express';
import { successResponse } from '../utils/api-response';

export const getHealth: RequestHandler = (_req, res) => {
  res.status(200).json(successResponse('WarmGrid AI backend is running', {
    status: 'healthy',
    service: 'warmgrid-backend',
    version: '1.0.0',
  }));
};
