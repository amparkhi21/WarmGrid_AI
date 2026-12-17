import type { ApiFailure, ApiSuccess } from '../types/api';

export function successResponse<T>(message: string, data: T): ApiSuccess<T> {
  return { success: true, message, data };
}

export function errorResponse(message: string, code: string, requestId: string): ApiFailure {
  return { success: false, message, error: { code, requestId } };
}
