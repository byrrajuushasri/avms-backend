import {
  Controller,
  DefaultValuePipe,
  Get,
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
import { getActivityLogContext } from './activity-log-context';
import { ActivityLogsService } from './activity-logs.service';
import type { ActivityLogFilters } from './activity-logs.service';

@Controller('activity-logs')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  'admin',
  'super_admin',
  'state_admin',
  'district_admin',
  'mandal_admin',
  'sangam_admin',
)
export class ActivityLogsController {
  constructor(private readonly activityLogsService: ActivityLogsService) {}

  @Get()
  findLatest(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('scope') scope?: string,
    @Query('module') module?: string,
    @Query('action') action?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const filters: ActivityLogFilters = {
      scope:
        scope === 'admin' || scope === 'matrimony-user' ? scope : 'all',
      module: typeof module === 'string' ? module : undefined,
      action: typeof action === 'string' ? action : undefined,
      search: typeof search === 'string' ? search : undefined,
      from: typeof from === 'string' ? from : undefined,
      to: typeof to === 'string' ? to : undefined,
    };
    return this.activityLogsService.findLatest(page, limit, filters);
  }

  @Get('facets')
  getFacets() {
    return this.activityLogsService.getFacets();
  }

  @Post('logout')
  recordLogout(@Req() req: Request) {
    return this.activityLogsService.record({
      ...getActivityLogContext(req),
      action: 'logout',
      module: 'auth',
      description: 'User logged out.',
    });
  }
}
