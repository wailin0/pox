import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';

@Controller('health')
export class HealthController {
  /** Reachability probe: 204 with a Date header (API_SPECIFICATION §8). */
  @Get('ping')
  @HttpCode(204)
  ping(@Res() res: Response): void {
    res.status(204).setHeader('Date', new Date().toUTCString()).end();
  }
}
