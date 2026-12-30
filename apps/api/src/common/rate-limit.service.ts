import { Injectable } from '@nestjs/common';
import { ApiError } from './errors.js';

interface Window {
  readonly count: number;
  readonly resetAt: number;
}

/**
 * In-memory fixed-window limiter for the public auth endpoints (SECURITY.md
 * §4). A single-instance deployment is the Phase 2 target; a shared store
 * replaces this when the API runs on several machines.
 */
@Injectable()
export class RateLimitService {
  private readonly windows = new Map<string, Window>();

  consume(scope: string, key: string, limit: number, windowMs = 60_000): void {
    const now = Date.now();
    const id = `${scope}:${key}`;
    const current = this.windows.get(id);
    if (!current || current.resetAt <= now) {
      this.windows.set(id, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (current.count >= limit) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests; try again later');
    }
    this.windows.set(id, { count: current.count + 1, resetAt: current.resetAt });
  }

  reset(): void {
    this.windows.clear();
  }
}
