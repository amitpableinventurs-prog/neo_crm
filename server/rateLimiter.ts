import type { NextFunction, Request, Response } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys?: number;
  keyPrefix?: string;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxTrackedKeys: number;

  constructor(options: { windowMs: number; maxRequests: number; maxTrackedKeys?: number }) {
    this.windowMs = Math.max(1000, options.windowMs);
    this.maxRequests = Math.max(1, options.maxRequests);
    this.maxTrackedKeys = Math.max(100, options.maxTrackedKeys ?? 5000);
  }

  check(key: string, nowMs = Date.now()): RateLimitCheckResult {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    // Memory-bounded eviction so random IP floods cannot exhaust container RAM
    if (!this.buckets.has(key) && this.buckets.size >= this.maxTrackedKeys) {
      this.prune(nowMs);
      if (this.buckets.size >= this.maxTrackedKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) {
          this.buckets.delete(oldestKey);
        }
      }
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  prune(nowMs = Date.now()): number {
    const cutoff = nowMs - this.windowMs;
    let removed = 0;
    for (const [k, timestamps] of this.buckets.entries()) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        this.buckets.delete(k);
        removed++;
      } else if (kept.length !== timestamps.length) {
        this.buckets.set(k, kept);
      }
    }
    return removed;
  }

  size(): number {
    return this.buckets.size;
  }
}

export function extractTrustedClientIp(req: Request): string {
  // With app.set('trust proxy', 1), Express resolves req.ip safely from the immediate reverse proxy
  const raw = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(raw).trim().slice(0, 64) || 'unknown';
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const limiter = new SlidingWindowRateLimiter({
    windowMs: options.windowMs,
    maxRequests: options.maxRequests,
    maxTrackedKeys: options.maxTrackedKeys ?? 5000,
  });
  const prefix = options.keyPrefix || 'api';
  const errorMessage =
    options.message || 'Too many requests. Please pause briefly and try again.';

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    const rawKey = options.keyGenerator
      ? options.keyGenerator(req)
      : extractTrustedClientIp(req);
    const key = `${prefix}:${String(rawKey || 'unknown').slice(0, 128)}`;
    const result = limiter.check(key);

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        error: errorMessage,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }

    next();
  };

  return Object.assign(middleware, { limiter });
}
