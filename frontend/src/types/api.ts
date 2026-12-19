export interface ApiSuccess<T> { success: true; message: string; data: T }
export interface ApiFailure { success: false; message: string; error: { code: string; requestId: string } }
export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;
export interface ApiResult<T> extends ApiSuccess<T> { status: number; requestId?: string }
/** An empty filtered page may still have a next cursor. */
export interface Page<T> { items: T[]; nextCursor: string | null }
export interface PageParams { limit?: number; cursor?: string }
export interface Health { status: 'healthy'; service: 'warmgrid-backend'; version: string }
