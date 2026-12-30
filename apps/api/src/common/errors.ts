import { Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';

/** Field error inside a 422 validation response. */
export interface FieldError {
  readonly path: string;
  readonly code: string;
  readonly message?: string;
}

/** Typed API error rendered as RFC 9457 problem details (API_SPECIFICATION §1.1). */
export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message?: string,
    readonly errors?: readonly FieldError[],
  ) {
    super({ code, message: message ?? code, ...(errors ? { errors } : {}) }, status);
  }
}

export function notFound(message = 'Not found'): ApiError {
  return new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', message);
}

export function forbidden(message = 'Forbidden'): ApiError {
  return new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
}

export function unauthenticated(message = 'Authentication required'): ApiError {
  return new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', message);
}

export function validationFailed(
  errors?: readonly FieldError[],
  message = 'Validation failed',
): ApiError {
  return new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'VALIDATION_FAILED', message, errors);
}

export function conflict(code: string, message?: string): ApiError {
  return new ApiError(HttpStatus.CONFLICT, code, message ?? code);
}

export function paymentRequired(
  code: string,
  message?: string,
  errors?: readonly FieldError[],
): ApiError {
  return new ApiError(HttpStatus.PAYMENT_REQUIRED, code, message ?? code, errors);
}

const TITLES: Record<number, string> = {
  400: 'Bad request',
  401: 'Unauthenticated',
  402: 'Payment required',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload too large',
  422: 'Validation failed',
  423: 'Locked',
  426: 'Upgrade required',
  429: 'Too many requests',
  500: 'Internal server error',
};

interface HttpErrorBody {
  code?: unknown;
  message?: unknown;
  errors?: unknown;
}

function isHttpErrorBody(value: unknown): value is HttpErrorBody {
  return typeof value === 'object' && value !== null;
}

export function problemBody(
  status: number,
  code: string,
  message: string,
  requestId: string,
  errors?: unknown,
): Record<string, unknown> {
  return {
    type: 'about:blank',
    title: TITLES[status] ?? 'Error',
    status,
    code,
    detail: message,
    requestId,
    ...(errors !== undefined ? { errors } : {}),
  };
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<{ requestId?: string; method?: string; url?: string }>();
    const requestId = request.requestId ?? 'req_unknown';
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL';
    let message = 'Internal server error';
    let errors: unknown;

    if (exception instanceof ApiError) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      errors = exception.errors;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
        code = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : 'ERROR';
      } else if (isHttpErrorBody(body)) {
        if (typeof body.code === 'string') code = body.code;
        else code = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : 'ERROR';
        if (typeof body.message === 'string') message = body.message;
        if (body.errors !== undefined) errors = body.errors;
      }
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        code = 'CONFLICT';
        message = 'A unique value is already in use';
      } else if (exception.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        code = 'NOT_FOUND';
        message = 'Not found';
      } else {
        this.logger.error(`Prisma error ${exception.code} on ${request.method} ${request.url}`);
      }
    } else if (exception instanceof Prisma.PrismaClientValidationError) {
      status = HttpStatus.UNPROCESSABLE_ENTITY;
      code = 'VALIDATION_FAILED';
      message = 'Validation failed';
    }

    if (status >= 500) {
      const stack = exception instanceof Error ? exception.stack : undefined;
      this.logger.error(
        `Unhandled error on ${request.method} ${request.url}: ${stack ?? 'unknown'}`,
      );
    }

    response
      .status(status)
      .type('application/problem+json')
      .json(problemBody(status, code, message, requestId, errors));
  }
}
