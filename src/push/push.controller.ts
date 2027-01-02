import { Body, Controller, ForbiddenException, Get, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { PushService, type BroadcastInput, type SubscriptionInput } from './push.service';

type AuthUser = {
  id?: number | string;
  email?: string;
  account_type?: string;
  matrimonial_id?: number | null;
  view_as_admin?: number | string | null;
};

/**
 * A super admin viewing the app as a test profile shares the phone with
 * their own admin alerts: that login must not take over or remove them.
 */
const isAdminViewAs = (req: Request) => !!(req.user as AuthUser | undefined)?.view_as_admin;

/** Only super admins send messages to members' phones. */
const SENDER_ROLES = ['super_admin'];

const memberId = (req: Request) => {
  const user = req.user as AuthUser | undefined;
  if (user?.account_type !== 'matrimonial' || !user.matrimonial_id) {
    throw new ForbiddenException('Notifications are for registered Matrimony members.');
  }
  return Number(user.matrimonial_id);
};

const adminId = (req: Request) => {
  const id = Number((req.user as AuthUser | undefined)?.id);
  if (!Number.isInteger(id) || id <= 0) throw new ForbiddenException('Admin account required.');
  return id;
};

const adminLabel = (req: Request) => {
  const user = req.user as AuthUser | undefined;
  return String(user?.email || `Admin #${user?.id ?? '?'}`).slice(0, 120);
};

@Controller('push')
export class PushController {
  constructor(private readonly pushService: PushService) {}

  /** Public: whether push is on, and the VAPID public key for subscribing. */
  @Get('config')
  config() {
    return this.pushService.config();
  }

  /* ---------------- Members ---------------- */

  @Post('subscribe')
  @UseGuards(JwtAuthGuard)
  subscribe(@Req() req: Request, @Body() body: SubscriptionInput) {
    if (isAdminViewAs(req)) return { subscribed: false };
    return this.pushService.subscribe({ matrimonialId: memberId(req) }, body, req.headers['user-agent']);
  }

  @Post('unsubscribe')
  @UseGuards(JwtAuthGuard)
  unsubscribe(@Req() req: Request, @Body() body: { endpoint?: unknown }) {
    if (isAdminViewAs(req)) return { subscribed: false };
    return this.pushService.unsubscribe({ matrimonialId: memberId(req) }, body?.endpoint);
  }

  /* ---------------- Admin: Send Notification ---------------- */

  @Get('admin/stats')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  adminStats(@Req() req: Request) {
    return this.pushService.adminStats(adminId(req));
  }

  /** The admin's own device, for "Send me a test". */
  @Post('admin/subscribe')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  adminSubscribe(@Req() req: Request, @Body() body: SubscriptionInput) {
    return this.pushService.subscribe({ adminId: adminId(req) }, body, req.headers['user-agent']);
  }

  @Post('admin/unsubscribe')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  adminUnsubscribe(@Req() req: Request, @Body() body: { endpoint?: unknown }) {
    return this.pushService.unsubscribe({ adminId: adminId(req) }, body?.endpoint);
  }

  @Post('admin/test')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  sendTest(@Req() req: Request, @Body() body: BroadcastInput) {
    return this.pushService.sendTest(adminId(req), adminLabel(req), body);
  }

  @Post('admin/send')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  broadcast(@Req() req: Request, @Body() body: BroadcastInput) {
    return this.pushService.broadcast(adminLabel(req), body);
  }

  /* ---------------- Admin: message to one member (admin app, per profile) ---------------- */

  @Get('admin/member/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  memberPhoneCount(@Param('id', ParseIntPipe) id: number) {
    return this.pushService.memberPhoneCount(id);
  }

  @Post('admin/member/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...SENDER_ROLES)
  sendToMember(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { title?: unknown; body?: unknown },
  ) {
    return this.pushService.sendToOneMember(adminLabel(req), id, body);
  }
}
