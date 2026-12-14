import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import { getActivityLogContext } from '../activity-logs/activity-log-context';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  MatrimonyRegistrationsService,
  type ApproveExtensionInput,
  type RegistrationFilter,
  type RegistrationSort,
} from './matrimony-registrations.service';

const MATRIMONY_ADMIN_ROLES = ['super_admin', 'sangam_admin'];

const ownProfileId = (req: Request) => {
  const rawUser: unknown = req.user;
  const user = rawUser as
    { account_type?: string; matrimonial_id?: number } | undefined;
  const id = Number(user?.matrimonial_id);
  if (
    user?.account_type !== 'matrimonial' ||
    !Number.isSafeInteger(id) ||
    id <= 0
  ) {
    throw new ForbiddenException('Please log in with your Matrimony account.');
  }
  return id;
};

/**
 * Registration validity: 99-day free registration, admin-approved
 * 180-day extensions and expiry reminder emails.
 */
@Controller('matrimony-registrations')
export class MatrimonyRegistrationsController {
  constructor(private readonly service: MatrimonyRegistrationsService) {}

  // ---------------- Matrimony user ----------------

  @Get('me')
  @UseGuards(JwtAuthGuard)
  getOwn(@Req() req: Request) {
    return this.service.getOwnRegistration(ownProfileId(req));
  }

  @Post('me/extension-request')
  @UseGuards(JwtAuthGuard)
  requestOwn(@Req() req: Request, @Body() body: { note?: unknown }) {
    return this.service.requestExtension(ownProfileId(req), {
      source: 'user',
      note: body?.note,
      context: getActivityLogContext(req),
    });
  }

  /** For expired registrations, which cannot sign in. */
  @Post('extension-request')
  requestWithCredentials(
    @Req() req: Request,
    @Body() body: { email?: unknown; password?: unknown; note?: unknown },
  ) {
    return this.service.requestExtensionWithCredentials({
      ...body,
      ipAddress: req.ip || req.socket.remoteAddress || null,
    });
  }

  // ---------------- Admin ----------------

  @Get('admin/summary')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  summary() {
    return this.service.getSummary();
  }

  @Get('admin/registrations')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  registrations(
    @Query('search') search?: string,
    @Query('filter') filter?: RegistrationFilter,
    @Query('sort') sort?: RegistrationSort,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('all') all?: string,
  ) {
    return this.service.listRegistrations({
      search,
      filter,
      sort,
      page: Number(page),
      limit: Number(limit),
      all: all === 'true' || all === '1',
    });
  }

  @Get('admin/extension-requests')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  requests(@Query('status') status?: string) {
    return this.service.listRequests(status || 'Pending');
  }

  /** Admin records a request on the user's behalf (e.g. by phone). */
  @Post('admin/profiles/:profileId/extension-requests')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  createRequest(
    @Param('profileId', ParseIntPipe) profileId: number,
    @Body() body: { note?: unknown },
    @Req() req: Request,
  ) {
    return this.service.requestExtension(profileId, {
      source: 'admin',
      note: body?.note,
      context: getActivityLogContext(req),
    });
  }

  @Get('admin/profiles/:profileId/extensions')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  profileExtensions(@Param('profileId', ParseIntPipe) profileId: number) {
    return this.service.profileExtensions(profileId);
  }

  @Put('admin/extension-requests/:id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  approve(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ApproveExtensionInput,
    @Req() req: Request,
  ) {
    return this.service.approveExtension(
      id,
      body ?? {},
      getActivityLogContext(req),
    );
  }

  @Put('admin/extension-requests/:id/reject')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  reject(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { admin_notes?: unknown },
    @Req() req: Request,
  ) {
    return this.service.rejectExtension(
      id,
      body?.admin_notes,
      getActivityLogContext(req),
    );
  }

  @Get('admin/extension-history')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  history(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('all') all?: string,
  ) {
    return this.service.listHistory({
      search,
      status,
      page: Number(page),
      limit: Number(limit),
      all: all === 'true' || all === '1',
    });
  }

  @Get('admin/reminders')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  reminders(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listReminders({
      status,
      type,
      search,
      page: Number(page),
      limit: Number(limit),
    });
  }

  @Post('admin/reminders/:id/resend')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  resend(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    return this.service.resendReminder(id, getActivityLogContext(req));
  }

  /** Runs today's expiry check and reminders now (same as the scheduler). */
  @Post('admin/run-daily-check')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  runNow() {
    return this.service.runDaily();
  }
}
