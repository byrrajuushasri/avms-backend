import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  HttpCode,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TrafficService, type VisitInput } from './traffic.service';

/**
 * Visitor IP: the last X-Forwarded-For entry, which the hosting proxy adds
 * (earlier entries can be sent by the browser itself), else the socket.
 */
function clientIp(request: Request): string {
  const forwarded = request.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)
    ?.split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  return (last || request.socket?.remoteAddress || '').slice(0, 45);
}

@Controller('traffic')
export class TrafficController {
  constructor(private readonly trafficService: TrafficService) {}

  /** Public: called by the website when a visitor lands or opens /register. */
  @Post('visit')
  @HttpCode(204)
  async visit(@Body() body: VisitInput, @Req() request: Request) {
    await this.trafficService.record(
      body && typeof body === 'object' ? body : {},
      clientIp(request),
      String(request.headers['user-agent'] || '').slice(0, 500),
      String(request.headers.authorization || ''),
    );
  }

  /** Admin dashboard summary. */
  @Get('summary')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    'admin',
    'super_admin',
    'state_admin',
    'district_admin',
    'mandal_admin',
    'sangam_admin',
  )
  summary(@Query('days', new DefaultValuePipe(30), ParseIntPipe) days: number) {
    return this.trafficService.summary(days);
  }

  /** Admin "Latest visits" page (paged, filterable). */
  @Get('recent')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    'admin',
    'super_admin',
    'state_admin',
    'district_admin',
    'mandal_admin',
    'sangam_admin',
  )
  recent(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('kind') kind?: string,
    @Query('source') source?: string,
    @Query('members') members?: string,
  ) {
    return this.trafficService.recentVisits({
      page,
      limit,
      kind,
      source,
      membersOnly: members === '1',
    });
  }
}
