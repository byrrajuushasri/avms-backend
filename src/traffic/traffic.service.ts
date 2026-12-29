import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { MoreThanOrEqual, Repository } from 'typeorm';

import { SiteVisit } from './site-visit.entity';

export interface VisitInput {
  kind?: unknown;
  path?: unknown;
  referrer?: unknown;
  utm_source?: unknown;
  utm_campaign?: unknown;
}

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

/** utm_source values we recognise, mapped to a display name. */
const UTM_SOURCES: Record<string, string> = {
  instagram: 'Instagram',
  ig: 'Instagram',
  insta: 'Instagram',
  whatsapp: 'WhatsApp',
  wa: 'WhatsApp',
  facebook: 'Facebook',
  fb: 'Facebook',
  google: 'Google',
  youtube: 'YouTube',
  yt: 'YouTube',
  qr: 'QR Poster',
  poster: 'QR Poster',
  email: 'Email',
  sms: 'SMS',
  // start_url of the installed PWA (avms-frontend src/app/manifest.ts).
  app: 'Installed App',
  pwa: 'Installed App',
};

/** Referrer domains, checked as "domain or subdomain of". */
const REFERRER_SOURCES: [RegExp, string][] = [
  [/(^|\.)(mail\.google\.com|outlook\.live\.com)$/, 'Email'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'Facebook'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'WhatsApp'],
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)(bing\.com|yahoo\.com|duckduckgo\.com)$/, 'Other search'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, 'X (Twitter)'],
];

const OWN_SITE = /(^|\.)aaryavysyamahasabha\.com$/;

@Injectable()
export class TrafficService {
  private readonly logger = new Logger(TrafficService.name);

  /** Simple per-IP limit so the public endpoint cannot be flooded. */
  private readonly recent = new Map<string, number[]>();
  private static readonly LIMIT_PER_MINUTE = 30;

  constructor(
    @InjectRepository(SiteVisit)
    private readonly visitRepository: Repository<SiteVisit>,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Whether site_visits has the matrimonial_id column
   * (20261229_site_visits_member.sql). Checked once, and again every
   * 10 minutes while missing, so the site works before and after the
   * migration without a restart.
   */
  private memberColumn: { exists: boolean; checkedAt: number } | null = null;

  private async hasMemberColumn(): Promise<boolean> {
    const cached = this.memberColumn;
    if (cached && (cached.exists || Date.now() - cached.checkedAt < 600_000)) {
      return cached.exists;
    }
    let exists = false;
    try {
      const rows: unknown[] = await this.visitRepository.query(
        "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'site_visits' AND COLUMN_NAME = 'matrimonial_id' LIMIT 1",
      );
      exists = rows.length > 0;
    } catch {
      exists = false;
    }
    this.memberColumn = { exists, checkedAt: Date.now() };
    return exists;
  }

  /** The matrimony member id from a valid "Bearer" token, else null. */
  private memberIdFromToken(authorization: string): number | null {
    const token = /^Bearer\s+(.+)$/i.exec(authorization.trim())?.[1];
    const secret = process.env.JWT_SECRET;
    if (!token || !secret) return null;
    try {
      const payload = this.jwtService.verify<Record<string, unknown>>(token, {
        secret,
      });
      if (payload?.account_type !== 'matrimonial') return null;
      const id = Number(payload.matrimonial_id ?? payload.id ?? payload.sub);
      return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
      // Expired or invalid: count the visit as a guest.
      return null;
    }
  }

  /**
   * Decides where a visit came from. Order: a utm_source in the link,
   * then the in-app browser (Instagram/Facebook add their name to the
   * user agent), then the referring website. WhatsApp sends no referrer,
   * so a visit with nothing at all is "Direct / WhatsApp".
   */
  classify(input: {
    utmSource: string | null;
    referrerHost: string | null;
    userAgent: string;
  }): string {
    const utm = input.utmSource?.toLowerCase();
    if (utm) {
      return UTM_SOURCES[utm] || utm.charAt(0).toUpperCase() + utm.slice(1);
    }
    if (/Instagram/i.test(input.userAgent)) return 'Instagram';
    if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(input.userAgent)) return 'Facebook';
    if (/WhatsApp/i.test(input.userAgent)) return 'WhatsApp';

    const host = input.referrerHost;
    if (host) {
      if (OWN_SITE.test(host)) return 'Direct / WhatsApp';
      const match = REFERRER_SOURCES.find(([pattern]) => pattern.test(host));
      return match ? match[1] : 'Other website';
    }
    return 'Direct / WhatsApp';
  }

  private device(userAgent: string): string {
    if (/iPad|Tablet/i.test(userAgent)) return 'tablet';
    if (/Mobi|Android|iPhone/i.test(userAgent)) return 'mobile';
    return 'desktop';
  }

  private maskIp(ip: string): string {
    if (ip.includes('.')) {
      const parts = ip.replace(/^::ffff:/, '').split('.');
      if (parts.length === 4) return `${parts.slice(0, 3).join('.')}.x`;
    }
    // IPv6: keep the first four groups.
    return `${ip.split(':').slice(0, 4).join(':')}:x`;
  }

  private allowed(ipHash: string): boolean {
    const now = Date.now();
    const times = (this.recent.get(ipHash) || []).filter(
      (time) => now - time < 60_000,
    );
    if (times.length >= TrafficService.LIMIT_PER_MINUTE) return false;
    times.push(now);
    this.recent.set(ipHash, times);
    if (this.recent.size > 5000) this.recent.clear();
    return true;
  }

  async record(
    input: VisitInput,
    ip: string,
    userAgent: string,
    authorization = '',
  ) {
    const kind =
      input.kind === 'register' || input.kind === 'login'
        ? input.kind
        : 'landing';
    const memberId = this.memberIdFromToken(authorization);
    // A "login" row only means something with a known member.
    if (kind === 'login' && !memberId) return { recorded: false };
    const path = text(input.path, 255) || '/';

    let referrerHost: string | null = null;
    const referrer = text(input.referrer, 500);
    if (referrer) {
      try {
        referrerHost = new URL(referrer).hostname.toLowerCase().slice(0, 120);
      } catch {
        referrerHost = null;
      }
    }

    const utmSource = text(input.utm_source, 60);
    const ipHash = ip ? createHash('sha256').update(ip).digest('hex') : null;
    if (ipHash && !this.allowed(ipHash)) return { recorded: false };

    try {
      const result = await this.visitRepository.insert({
        kind,
        source: this.classify({ utmSource, referrerHost, userAgent }),
        path,
        referrer_host: referrerHost,
        utm_source: utmSource,
        utm_campaign: text(input.utm_campaign, 100),
        device: this.device(userAgent),
        ip_masked: ip ? this.maskIp(ip) : null,
        ip_hash: ipHash,
      });
      const visitId = Number(result.identifiers[0]?.id);
      if (memberId && visitId && (await this.hasMemberColumn())) {
        await this.visitRepository.query(
          'UPDATE site_visits SET matrimonial_id = ? WHERE id = ?',
          [memberId, visitId],
        );
      }
      return { recorded: true };
    } catch (error) {
      // Table not created yet, or a database problem: never break the site.
      this.logger.warn(
        `Visit not recorded: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { recorded: false };
    }
  }

  /**
   * Adds the visiting member (id, name, mobile, email) to each visit,
   * read from the matrimonial table; null for guests.
   */
  private async withMembers(items: SiteVisit[], hasMembers: boolean) {
    type Member = {
      id: number;
      name: string | null;
      mobile: string | null;
      email: string | null;
    };
    const byVisit = new Map<number, Member>();
    if (hasMembers && items.length) {
      try {
        const rows: {
          visit_id: number | string;
          id: number | string;
          full_name: string | null;
          mobile: string | null;
          email: string | null;
        }[] = await this.visitRepository.query(
          `SELECT v.id AS visit_id, m.id, m.full_name, m.mobile, m.email
             FROM site_visits v
             JOIN matrimonial m ON m.id = v.matrimonial_id
            WHERE v.id IN (${items.map(() => '?').join(',')})`,
          items.map((visit) => visit.id),
        );
        for (const row of rows) {
          byVisit.set(Number(row.visit_id), {
            id: Number(row.id),
            name: row.full_name?.trim() || null,
            mobile: row.mobile?.trim() || null,
            email: row.email?.trim() || null,
          });
        }
      } catch (error) {
        this.logger.warn(
          `Visit members unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return items.map((visit) => ({
      ...visit,
      member: byVisit.get(visit.id) ?? null,
    }));
  }

  /**
   * Admin "Latest visits" page: newest visits first, paged, optionally
   * filtered by page kind (landing / register / login), source and
   * "members only", plus today's (India time) and last-hour counts.
   * Visits by a logged-in member carry their name, mobile and email.
   */
  async recentVisits(options: {
    page?: number;
    limit?: number;
    kind?: string;
    source?: string;
    membersOnly?: boolean;
  }) {
    const limit = Math.min(Math.max(Math.round(options.limit || 50), 10), 200);
    const page = Math.max(Math.round(options.page || 1), 1);
    const kind =
      options.kind === 'landing' ||
      options.kind === 'register' ||
      options.kind === 'login'
        ? options.kind
        : undefined;
    const source = options.source?.trim().slice(0, 40) || undefined;

    // Midnight in India (UTC+5:30), as a real instant.
    const IST_OFFSET_MS = 330 * 60 * 1000;
    const nowIst = new Date(Date.now() + IST_OFFSET_MS);
    nowIst.setUTCHours(0, 0, 0, 0);
    const todayStart = new Date(nowIst.getTime() - IST_OFFSET_MS);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const sourcesSince = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    const empty = {
      tracked: false,
      page,
      limit,
      total: 0,
      items: [],
      today: { visits: 0, register_visits: 0, visitors: 0 },
      last_hour: 0,
      sources: [] as string[],
    };

    try {
      const listQuery = this.visitRepository
        .createQueryBuilder('v')
        // ip_hash is internal (unique counts) and never sent to the browser.
        .select([
          'v.id',
          'v.kind',
          'v.source',
          'v.path',
          'v.referrer_host',
          'v.utm_campaign',
          'v.device',
          'v.ip_masked',
          'v.created_at',
        ])
        .orderBy('v.created_at', 'DESC')
        .addOrderBy('v.id', 'DESC')
        .skip((page - 1) * limit)
        .take(limit);
      if (kind) listQuery.andWhere('v.kind = :kind', { kind });
      if (source) listQuery.andWhere('v.source = :source', { source });
      const hasMembers = await this.hasMemberColumn();
      if (options.membersOnly) {
        // Before the migration no visit has a member.
        listQuery.andWhere(
          hasMembers ? 'v.matrimonial_id IS NOT NULL' : '1 = 0',
        );
      }

      const [[items, total], todayRow, lastHourRow, sourceRows] =
        await Promise.all([
          listQuery.getManyAndCount(),
          this.visitRepository
            .createQueryBuilder('v')
            .select("SUM(v.kind = 'landing')", 'visits')
            .addSelect("SUM(v.kind = 'register')", 'register_visits')
            .addSelect('COUNT(DISTINCT v.ip_hash)', 'visitors')
            .where('v.created_at >= :todayStart', { todayStart })
            .getRawOne<{
              visits: string | number | null;
              register_visits: string | number | null;
              visitors: string | number | null;
            }>(),
          this.visitRepository
            .createQueryBuilder('v')
            .select('COUNT(*)', 'count')
            .where('v.created_at >= :hourAgo', { hourAgo })
            .andWhere("v.kind <> 'login'")
            .getRawOne<{ count: string | number | null }>(),
          this.visitRepository
            .createQueryBuilder('v')
            .select('DISTINCT v.source', 'source')
            .where('v.created_at >= :sourcesSince', { sourcesSince })
            .getRawMany<{ source: string }>(),
        ]);

      return {
        tracked: true,
        page,
        limit,
        total,
        items: await this.withMembers(items, hasMembers),
        today: {
          visits: Number(todayRow?.visits ?? 0),
          register_visits: Number(todayRow?.register_visits ?? 0),
          visitors: Number(todayRow?.visitors ?? 0),
        },
        last_hour: Number(lastHourRow?.count ?? 0),
        sources: sourceRows
          .map((row) => row.source)
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b)),
      };
    } catch (error) {
      this.logger.warn(
        `Latest visits unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return empty;
    }
  }

  /** Admin summary for the last `days` days (1-365). */
  async summary(days: number) {
    const period = Math.min(Math.max(Math.round(days) || 30, 1), 365);
    const since = new Date(Date.now() - period * 24 * 60 * 60 * 1000);

    try {
      const [bySource, byDay, uniqueRow, recent] = await Promise.all([
        this.visitRepository
          .createQueryBuilder('v')
          .select('v.source', 'source')
          .addSelect("SUM(v.kind = 'landing')", 'visits')
          .addSelect("SUM(v.kind = 'register')", 'register_visits')
          .addSelect('COUNT(DISTINCT v.ip_hash)', 'visitors')
          .where('v.created_at >= :since', { since })
          .groupBy('v.source')
          .getRawMany<{
            source: string;
            visits: string | number | null;
            register_visits: string | number | null;
            visitors: string | number;
          }>(),
        this.visitRepository
          .createQueryBuilder('v')
          // Formatted in SQL so the driver does not shift the day by timezone.
          .select("DATE_FORMAT(v.created_at, '%Y-%m-%d')", 'date')
          .addSelect("SUM(v.kind = 'landing')", 'visits')
          .addSelect("SUM(v.kind = 'register')", 'register_visits')
          .where('v.created_at >= :since', { since })
          .groupBy("DATE_FORMAT(v.created_at, '%Y-%m-%d')")
          .orderBy('date', 'ASC')
          .getRawMany<{
            date: string;
            visits: string | number | null;
            register_visits: string | number | null;
          }>(),
        this.visitRepository
          .createQueryBuilder('v')
          .select('COUNT(DISTINCT v.ip_hash)', 'count')
          .where('v.created_at >= :since', { since })
          .getRawOne<{ count: string | number }>(),
        this.visitRepository.find({
          where: { created_at: MoreThanOrEqual(since) },
          order: { created_at: 'DESC' },
          take: 50,
          // ip_hash is internal (unique counts) and never sent to the browser.
          select: {
            id: true,
            kind: true,
            source: true,
            path: true,
            referrer_host: true,
            utm_campaign: true,
            device: true,
            ip_masked: true,
            created_at: true,
          },
        }),
      ]);

      const sources = bySource
        .map((row) => ({
          source: row.source,
          visits: Number(row.visits ?? 0),
          register_visits: Number(row.register_visits ?? 0),
          visitors: Number(row.visitors ?? 0),
        }))
        .sort(
          (a, b) =>
            b.visits + b.register_visits - (a.visits + a.register_visits),
        );

      return {
        tracked: true,
        days: period,
        totals: {
          visits: sources.reduce((sum, row) => sum + row.visits, 0),
          register_visits: sources.reduce(
            (sum, row) => sum + row.register_visits,
            0,
          ),
          visitors: Number(uniqueRow?.count ?? 0),
        },
        sources,
        by_day: byDay.map((row) => ({
          date: String(row.date).slice(0, 10),
          visits: Number(row.visits ?? 0),
          register_visits: Number(row.register_visits ?? 0),
        })),
        recent,
      };
    } catch (error) {
      this.logger.warn(
        `Traffic analytics unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        tracked: false,
        days: period,
        totals: { visits: 0, register_visits: 0, visitors: 0 },
        sources: [],
        by_day: [],
        recent: [],
      };
    }
  }
}
