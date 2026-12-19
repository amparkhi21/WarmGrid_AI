import type { RequestHandler } from 'express';
import { AppError } from '../utils/app-error';

// Bounded process-local limiter. API Gateway supplies an additional deployment
// throttle; a distributed per-user limiter is a future deployment concern.
export function createAuthRateLimiter(limit: number, windowMs = 60000): RequestHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    const key = req.socket.remoteAddress ?? 'unknown';
    if (!buckets.has(key) && buckets.size >= 10000) {
      res.set('Retry-After', '60');
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests'));
    }
    const bucket = buckets.get(key) ?? { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket); bucket.count++;
    if (bucket.count > limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests'));
    }
    next();
  };
}
