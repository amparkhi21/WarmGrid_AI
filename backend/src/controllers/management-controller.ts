import type { Request } from 'express';
import { z } from 'zod';
import { idSchema } from '../models/entities';
import { AppError } from '../utils/app-error';

export function parseManagementInput<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(400, 'INVALID_REQUEST', 'Invalid management request');
  return result.data;
}
export const managementId = (req: Request) => parseManagementInput(idSchema, req.params.id);
