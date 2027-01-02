import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { MoreThan, Repository } from 'typeorm';
import * as webpush from 'web-push';

import { PushBroadcast } from './push-broadcast.entity';
import { PushSubscription } from './push-subscription.entity';

export interface PushPayload {
  title: string;
  body: string;
  /** Page to open when the notification is tapped (same-site path). */
  url?: string;
  /** Notifications with the same tag replace each other on the device. */
  tag?: string;
}

export interface SubscriptionInput {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown } | null;
}

export type Audience = 'all' | 'male' | 'female';

export interface BroadcastInput {
  title?: unknown;
  body?: unknown;
  audience?: unknown;
  url?: unknown;
}

/** Pages an admin message may open. */
export const BROADCAST_PAGES = ['/', '/search', '/contact', '/notifications'] as const;
/** Admin messages (not tests) allowed in any 24 hours. */
export const DAILY_BROADCAST_LIMIT = 3;
export const TITLE_MAX = 60;
export const BODY_MAX = 160;

type Owner = { matrimonialId: number } | { adminId: number };

/**
 * Web Push for the Matrimony app (free: the browsers' own push services).
 *
 * Needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (and optionally
 * VAPID_SUBJECT, a mailto: or https: contact). Without them, push is
 * switched off and everything else works as before. Sending to a member
 * never throws: a failed notification must not fail a request.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly enabled: boolean = false;
  private readonly publicKey: string | null = null;

  constructor(
    @InjectRepository(PushSubscription)
    private readonly subscriptions: Repository<PushSubscription>,
    @InjectRepository(PushBroadcast)
    private readonly broadcasts: Repository<PushBroadcast>,
  ) {
    const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
    const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
    const subject = process.env.VAPID_SUBJECT?.trim() || 'https://www.aaryavysyamahasabha.com';

    if (publicKey && privateKey) {
      try {
        webpush.setVapidDetails(subject, publicKey, privateKey);
        this.enabled = true;
        this.publicKey = publicKey;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Push notifications are off: invalid VAPID settings (${message}).`);
      }
    } else {
      this.logger.log('Push notifications are off: VAPID keys are not set.');
    }
  }

  config() {
    return { enabled: this.enabled, publicKey: this.publicKey };
  }

  private static hash(endpoint: string) {
    return createHash('sha256').update(endpoint).digest('hex');
  }

  private assertEnabled() {
    if (!this.enabled) {
      throw new BadRequestException('Push notifications are not available right now.');
    }
  }

  /** Saves this device for a member or an admin (moves it if it belonged to someone else). */
  async subscribe(owner: Owner, input: SubscriptionInput, userAgent?: string) {
    this.assertEnabled();
    const endpoint = typeof input?.endpoint === 'string' ? input.endpoint.trim() : '';
    const p256dh = typeof input?.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
    const auth = typeof input?.keys?.auth === 'string' ? input.keys.auth.trim() : '';

    let validUrl = false;
    try {
      validUrl = new URL(endpoint).protocol === 'https:';
    } catch {
      validUrl = false;
    }
    if (!validUrl || endpoint.length > 2000 || !p256dh || p256dh.length > 255 || !auth || auth.length > 255) {
      throw new BadRequestException('Invalid push subscription.');
    }

    const endpointHash = PushService.hash(endpoint);
    const existing = await this.subscriptions.findOne({ where: { endpoint_hash: endpointHash } });
    const row = existing ?? this.subscriptions.create({ endpoint, endpoint_hash: endpointHash });
    row.matrimonial_id = 'matrimonialId' in owner ? owner.matrimonialId : null;
    row.admin_id = 'adminId' in owner ? owner.adminId : null;
    row.p256dh = p256dh;
    row.auth = auth;
    row.user_agent = userAgent ? userAgent.slice(0, 255) : null;
    await this.subscriptions.save(row);
    return { subscribed: true };
  }

  /** Removes this device (only if it belongs to the caller). */
  async unsubscribe(owner: Owner, endpoint: unknown) {
    if (typeof endpoint !== 'string' || !endpoint.trim()) return { subscribed: false };
    await this.subscriptions.delete({
      endpoint_hash: PushService.hash(endpoint.trim()),
      ...('matrimonialId' in owner ? { matrimonial_id: owner.matrimonialId } : { admin_id: owner.adminId }),
    });
    return { subscribed: false };
  }

  /** Sends one payload to the given devices; forgets devices that are gone. */
  private async deliver(devices: PushSubscription[], payload: PushPayload) {
    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/notifications',
      tag: payload.tag,
    });
    let sent = 0;
    // Small batches: quick for a few hundred devices without opening too many connections.
    for (let index = 0; index < devices.length; index += 20) {
      const batch = devices.slice(index, index + 20);
      const results = await Promise.allSettled(
        batch.map((device) =>
          webpush.sendNotification(
            { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
            body,
            { TTL: 60 * 60 * 24 },
          ),
        ),
      );
      for (const [position, result] of results.entries()) {
        const device = batch[position];
        if (result.status === 'fulfilled') {
          sent += 1;
          continue;
        }
        const error = result.reason as { statusCode?: number; message?: string };
        if (error?.statusCode === 404 || error?.statusCode === 410) {
          // The device unsubscribed or the app was removed: forget it.
          await this.subscriptions.delete({ id: device.id });
        } else {
          this.logger.warn(`Push to device ${device.id} failed (${error?.statusCode ?? 'no status'}): ${error?.message}`);
        }
      }
    }
    return sent;
  }

  /** Sends to every device of the member. Never throws. */
  async sendToMember(matrimonialId: number, payload: PushPayload): Promise<number> {
    if (!this.enabled) return 0;
    try {
      const devices = await this.subscriptions.find({ where: { matrimonial_id: matrimonialId } });
      return await this.deliver(devices, payload);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Push for member ${matrimonialId} failed: ${message}`);
      return 0;
    }
  }

  /**
   * A profile was approved: tells approved members of the opposite gender
   * (test profiles only reach test profiles, real only real). All use the
   * same tag, so several approvals in a row replace one notification
   * instead of piling up. Never throws.
   */
  async announceNewProfile(
    profile: { id: number; gender?: string | null; is_test?: unknown },
    payload: PushPayload,
  ): Promise<number> {
    if (!this.enabled) return 0;
    const gender = String(profile.gender || '').trim().toLowerCase();
    const opposite = gender === 'male' || gender === 'm' ? 'female' : gender === 'female' || gender === 'f' ? 'male' : null;
    if (!opposite) return 0;
    try {
      const devices = await this.subscriptions
        .createQueryBuilder('s')
        .innerJoin('matrimonial', 'm', 'm.id = s.matrimonial_id')
        .where('s.matrimonial_id IS NOT NULL')
        .andWhere('m.id <> :id', { id: profile.id })
        .andWhere('LOWER(m.gender) = :opposite', { opposite })
        .andWhere("LOWER(m.status) = 'approved'")
        .andWhere('m.is_test = :isTest', { isTest: Number(profile.is_test ?? 0) ? 1 : 0 })
        .getMany();
      return await this.deliver(devices, { ...payload, tag: 'new-profile' });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`New profile push for ${profile.id} failed: ${message}`);
      return 0;
    }
  }

  /**
   * Tells the admins' own devices (the ones that turned on alerts in
   * Admin > Send Notification) about something to act on, such as a new
   * registration waiting for approval. Never throws.
   */
  async notifyAdmins(payload: PushPayload): Promise<number> {
    if (!this.enabled) return 0;
    try {
      const devices = await this.subscriptions
        .createQueryBuilder('s')
        .where('s.admin_id IS NOT NULL')
        .getMany();
      return await this.deliver(devices, payload);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Admin push failed: ${message}`);
      return 0;
    }
  }

  /* ---------------- Admin: Send Notification ---------------- */

  /** Member devices for an audience (joined with the profile's gender). */
  private memberDevices(audience: Audience) {
    const query = this.subscriptions
      .createQueryBuilder('s')
      .innerJoin('matrimonial', 'm', 'm.id = s.matrimonial_id')
      .where('s.matrimonial_id IS NOT NULL')
      // Test (sandbox) profiles never get admin broadcasts.
      .andWhere('m.is_test = 0');
    if (audience === 'male') query.andWhere("LOWER(m.gender) = 'male'");
    if (audience === 'female') query.andWhere("LOWER(m.gender) = 'female'");
    return query;
  }

  private sentInLastDay() {
    return this.broadcasts.count({
      where: { is_test: false, created_at: MoreThan(new Date(Date.now() - 24 * 60 * 60 * 1000)) },
    });
  }

  async adminStats(adminId: number | null) {
    const [all, male, female, sentToday, adminDevices, history] = await Promise.all([
      this.memberDevices('all').getCount(),
      this.memberDevices('male').getCount(),
      this.memberDevices('female').getCount(),
      this.sentInLastDay(),
      adminId ? this.subscriptions.count({ where: { admin_id: adminId } }) : Promise.resolve(0),
      this.broadcasts.find({ order: { created_at: 'DESC' }, take: 15 }),
    ]);
    return {
      enabled: this.enabled,
      devices: { all, male, female },
      admin_devices: adminDevices,
      sent_last_24h: sentToday,
      daily_limit: DAILY_BROADCAST_LIMIT,
      limits: { title: TITLE_MAX, body: BODY_MAX },
      pages: BROADCAST_PAGES,
      history,
    };
  }

  private static clean(value: unknown, max: number, field: string) {
    const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (!text) throw new BadRequestException(`${field} is required.`);
    if ([...text].length > max) throw new BadRequestException(`${field} must be at most ${max} characters.`);
    return text;
  }

  private static parse(input: BroadcastInput) {
    const title = PushService.clean(input?.title, TITLE_MAX, 'Title');
    const body = PushService.clean(input?.body, BODY_MAX, 'Message');
    const audience = (['all', 'male', 'female'] as const).find((value) => value === input?.audience);
    if (!audience) throw new BadRequestException('Choose who should get this message.');
    const url = BROADCAST_PAGES.find((page) => page === input?.url);
    if (!url) throw new BadRequestException('Choose the page to open.');
    return { title, body, audience, url };
  }

  /** Sends the message to the admin's own test devices only. */
  async sendTest(adminId: number, sentBy: string, input: BroadcastInput) {
    this.assertEnabled();
    const message = PushService.parse(input);
    const devices = await this.subscriptions.find({ where: { admin_id: adminId } });
    if (!devices.length) {
      throw new BadRequestException('Turn on alerts on this device first.');
    }
    const sent = await this.deliver(devices, { ...message, tag: `test-${Date.now()}` });
    await this.broadcasts.save(
      this.broadcasts.create({ ...message, audience: 'test', is_test: true, device_count: devices.length, sent_count: sent, sent_by: sentBy }),
    );
    return { sent, total: devices.length };
  }

  /** Sends the message to members' phones (max DAILY_BROADCAST_LIMIT in 24 hours). */
  async broadcast(sentBy: string, input: BroadcastInput) {
    this.assertEnabled();
    const message = PushService.parse(input);
    if ((await this.sentInLastDay()) >= DAILY_BROADCAST_LIMIT) {
      throw new HttpException(
        `Only ${DAILY_BROADCAST_LIMIT} messages can be sent in 24 hours. Please try again later.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const devices = await this.memberDevices(message.audience).getMany();
    const record = await this.broadcasts.save(
      this.broadcasts.create({ ...message, is_test: false, device_count: devices.length, sent_count: 0, sent_by: sentBy }),
    );
    const sent = await this.deliver(devices, { ...message, tag: `broadcast-${record.id}` });
    record.sent_count = sent;
    await this.broadcasts.save(record);
    return { id: record.id, sent, total: devices.length };
  }

  /* ---------------- Admin: message to one member ---------------- */

  /** Personal messages sent to each member in the last 24 hours (in memory). */
  private readonly personalSent = new Map<number, number[]>();
  private static readonly PERSONAL_DAILY_LIMIT = 3;

  /** How many phones one member has alerts on (admin app, per profile). */
  async memberPhoneCount(matrimonialId: number) {
    const devices = this.enabled
      ? await this.subscriptions.count({ where: { matrimonial_id: matrimonialId } })
      : 0;
    return { enabled: this.enabled, devices, limits: { title: TITLE_MAX, body: BODY_MAX } };
  }

  /**
   * A personal message from the admin to one member's phones. Not part of
   * the daily broadcast limit; at most PERSONAL_DAILY_LIMIT per member in
   * 24 hours.
   */
  async sendToOneMember(sentBy: string, matrimonialId: number, input: { title?: unknown; body?: unknown }) {
    this.assertEnabled();
    const title = PushService.clean(input?.title, TITLE_MAX, 'Title');
    const body = PushService.clean(input?.body, BODY_MAX, 'Message');
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const recent = (this.personalSent.get(matrimonialId) ?? []).filter((time) => time > dayAgo);
    if (recent.length >= PushService.PERSONAL_DAILY_LIMIT) {
      throw new HttpException(
        `Only ${PushService.PERSONAL_DAILY_LIMIT} messages can be sent to one member in 24 hours.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const devices = await this.subscriptions.find({ where: { matrimonial_id: matrimonialId } });
    if (!devices.length) {
      throw new BadRequestException('This member has not turned on phone alerts.');
    }
    const sent = await this.deliver(devices, {
      title,
      body,
      url: '/notifications',
      tag: `member-${matrimonialId}-${Date.now()}`,
    });
    this.personalSent.set(matrimonialId, [...recent, Date.now()]);
    this.logger.log(`${sentBy} sent a personal notification to member ${matrimonialId} (${sent}/${devices.length} phones).`);
    return { sent, total: devices.length };
  }
}
