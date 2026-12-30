import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';
import { ApiExceptionFilter } from './common/errors.js';
import { uuidv7 } from './common/ids.js';

type RequestWithId = Request & { requestId?: string };

/** Assigns a request id (honours a safe incoming X-Request-Id) and echoes it back. */
export function requestIdMiddleware(req: RequestWithId, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  const safe = typeof candidate === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(candidate);
  req.requestId = safe ? candidate : `req_${uuidv7()}`;
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/** Applies the shared middleware, prefix and error rendering to an app instance. */
export function configureApp(app: NestExpressApplication): NestExpressApplication {
  app.setGlobalPrefix('v1');
  app.use(cookieParser());
  app.use(requestIdMiddleware);
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useBodyParser('json', { limit: '5mb' });
  return app;
}

/**
 * Builds the configured Nest application without listening. Used by `main.ts`
 * and by the integration tests, so both exercise the same middleware and pipes.
 */
export async function createApp(options: { logger?: false } = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...(options.logger === false ? { logger: false } : {}),
  });
  configureApp(app);
  app.enableShutdownHooks();
  return app;
}
