import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { In, Raw, Repository } from 'typeorm';

import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import type { ActivityLogContext } from '../activity-logs/activity-log.types';
import { EmailService } from '../email/email.service';
import { MatrimonialUser } from '../matrimonial-users/entities/matrimonial-user.entity';
import {
  MatrimonialEmailReminder,
  REMINDER_TYPES,
  type ReminderType,
} from './entities/matrimonial-email-reminder.entity';
import { MatrimonialExtensionRequest } from './entities/matrimonial-extension-request.entity';
import {
  EXTENSION_DAYS,
  FREE_REGISTRATION_DAYS,
  REGISTRATION_POLICY,
  addDays,
  daysRemaining,
  dueReminder,
  istDate,
  nextReminder,
  reminderSchedule,
  type ReminderStageEntry,
  stagesFrom,
} from './validity';

export type RegistrationState = 'active' | 'expired';
export type RegistrationFilter =
  'all' | 'active' | 'expiring' | 'expired' | 'pending' | 'extended';
export type RegistrationSort =
  'expiry_asc' | 'expiry_desc' | 'registered_desc' | 'name';

export interface RegistrationRow {
  id: number;
  member_id: string | null;
  full_name: string | null;
  mobile: string | null;
  email: string | null;
  status: string;
  registration_date: Date | null;
  approved_at: Date | null;
  original_expiry_date: Date | null;
  current_expiry_date: Date | null;
  days_remaining: number | null;
  state: RegistrationState;
  registration_type: 'Free' | 'Extended';
  extension_count: number;
  extension_status: 'None' | 'Pending' | 'Approved' | 'Rejected';
  pending_request_id: number | null;
  last_reminder_at: Date | null;
  last_reminder_type: ReminderType | null;
  next_reminder: { type: ReminderType; date: string } | null;
  /** All six stages of the current expiry cycle, in order. */
  reminder_schedule: ReminderStageEntry[];
}

export interface ApproveExtensionInput {
  contribution_amount?: unknown;
  contribution_date?: unknown;
  contribution_reference?: unknown;
  admin_notes?: unknown;
}

/** Daily job outcome. */
export interface DailyRunResult {
  checked: number;
  expiredMarked: number;
  sent: number;
  failed: number;
  skippedDuplicates: number;
}

const isDuplicateKey = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  ((error as { code?: string }).code === 'ER_DUP_ENTRY' ||
    (error as { driverError?: { code?: string } }).driverError?.code ===
      'ER_DUP_ENTRY');

const text = (value: unknown, max: number) => {
  const result = typeof value === 'string' ? value.trim() : '';
  return result ? result.slice(0, max) : null;
};

const statusKey = (status: unknown) =>
  (typeof status === 'string' ? status : '').trim().toLowerCase();

/** A profile is in the validity system once approved (or expired). */
const hasValidity = (profile: MatrimonialUser) =>
  Boolean(profile.expiry_date) &&
  ['approved', 'expired'].includes(statusKey(profile.status));

@Injectable()
export class MatrimonyRegistrationsService {
  private readonly logger = new Logger(MatrimonyRegistrationsService.name);

  /** Days the expiry email is still sent after a missed expiry date. */
  static readonly EXPIRED_EMAIL_GRACE_DAYS = 7;

  constructor(
    @InjectRepository(MatrimonialUser)
    private readonly profiles: Repository<MatrimonialUser>,
    @InjectRepository(MatrimonialExtensionRequest)
    private readonly extensions: Repository<MatrimonialExtensionRequest>,
    @InjectRepository(MatrimonialEmailReminder)
    private readonly reminders: Repository<MatrimonialEmailReminder>,
    private readonly emailService: EmailService,
    private readonly activityLogs: ActivityLogsService,
  ) {}

  // =========================================================
  // REGISTRATION ROWS (admin table, summary, own dashboard)
  // =========================================================

  private async buildRows(now = new Date()): Promise<RegistrationRow[]> {
    const [profiles, extensions, reminders] = await Promise.all([
      this.profiles.find({
        select: {
          id: true,
          member_id: true,
          full_name: true,
          surname: true,
          mobile: true,
          email: true,
          status: true,
          approved_at: true,
          expiry_date: true,
          created_at: true,
        },
      }),
      this.extensions.find({
        select: {
          id: true,
          profile_id: true,
          status: true,
          extension_days: true,
          previous_expiry_date: true,
          requested_at: true,
          decided_at: true,
        },
        order: { requested_at: 'ASC' },
      }),
      this.reminders.find({
        select: {
          profile_id: true,
          reminder_type: true,
          expiry_date: true,
          status: true,
          sent_at: true,
        },
      }),
    ]);

    const extensionsByProfile = new Map<
      number,
      MatrimonialExtensionRequest[]
    >();
    for (const request of extensions) {
      const list = extensionsByProfile.get(request.profile_id) ?? [];
      list.push(request);
      extensionsByProfile.set(request.profile_id, list);
    }
    const remindersByProfile = new Map<number, MatrimonialEmailReminder[]>();
    for (const reminder of reminders) {
      const list = remindersByProfile.get(reminder.profile_id) ?? [];
      list.push(reminder);
      remindersByProfile.set(reminder.profile_id, list);
    }

    return profiles.filter(hasValidity).map((profile) => {
      const requests = extensionsByProfile.get(profile.id) ?? [];
      const approved = requests.filter((r) => r.status === 'Approved');
      const pending = requests.find((r) => r.status === 'Pending') ?? null;
      const latest = requests[requests.length - 1];
      const expiry = profile.expiry_date as Date;
      const days = daysRemaining(expiry, now);
      const expiryIso = istDate(expiry);
      const own = remindersByProfile.get(profile.id) ?? [];
      const sent = own
        .filter((r) => r.status === 'sent' && r.sent_at)
        .sort((a, b) => +new Date(b.sent_at!) - +new Date(a.sent_at!));
      const cycleTypes = new Set(
        own
          .filter((r) => String(r.expiry_date).slice(0, 10) === expiryIso)
          .map((r) => r.reminder_type),
      );
      const expired = statusKey(profile.status) === 'expired' || days <= 0;
      const original =
        approved[0]?.previous_expiry_date ??
        (profile.approved_at
          ? addDays(profile.approved_at, FREE_REGISTRATION_DAYS)
          : expiry);

      return {
        id: profile.id,
        member_id: profile.member_id,
        full_name:
          [profile.full_name, profile.surname].filter(Boolean).join(' ') ||
          null,
        mobile: profile.mobile,
        email: profile.email,
        status: expired ? 'Expired' : 'Active',
        registration_date: profile.approved_at ?? profile.created_at ?? null,
        approved_at: profile.approved_at,
        original_expiry_date: original,
        current_expiry_date: expiry,
        days_remaining: days,
        state: expired ? 'expired' : 'active',
        registration_type: approved.length ? 'Extended' : 'Free',
        extension_count: approved.length,
        extension_status: pending ? 'Pending' : latest ? latest.status : 'None',
        pending_request_id: pending?.id ?? null,
        last_reminder_at: sent[0]?.sent_at ?? null,
        last_reminder_type: sent[0]?.reminder_type ?? null,
        next_reminder: expired ? null : nextReminder(expiry, cycleTypes, now),
        reminder_schedule: reminderSchedule(expiry, own, now),
      } satisfies RegistrationRow;
    });
  }

  async getSummary(now = new Date()) {
    const rows = await this.buildRows(now);
    const active = rows.filter((r) => r.state === 'active');
    const [pendingRequests, approvedExtensions, extendedUsers] =
      await Promise.all([
        this.extensions.count({ where: { status: 'Pending' } }),
        this.extensions.count({ where: { status: 'Approved' } }),
        this.extensions
          .createQueryBuilder('e')
          .select('COUNT(DISTINCT e.profile_id)', 'count')
          .where("e.status = 'Approved'")
          .getRawOne<{ count: string }>(),
      ]);
    const within = (days: number) =>
      active.filter((r) => (r.days_remaining ?? 0) <= days).length;

    return {
      activeFree: active.filter((r) => r.registration_type === 'Free').length,
      activeTotal: active.length,
      expiringWithin30: within(30),
      expiringWithin15: within(15),
      expiringWithin7: within(7),
      expired: rows.filter((r) => r.state === 'expired').length,
      pendingRequests,
      approvedExtensions,
      extendedUsers: Number(extendedUsers?.count ?? 0),
      policy: REGISTRATION_POLICY,
      generatedAt: now,
    };
  }

  async listRegistrations(
    options: {
      search?: string;
      filter?: RegistrationFilter;
      sort?: RegistrationSort;
      page?: number;
      limit?: number;
      all?: boolean;
    },
    now = new Date(),
  ) {
    let rows = await this.buildRows(now);
    const search = options.search?.trim().toLowerCase().replace(/^#/, '');
    if (search) {
      rows = rows.filter((r) =>
        [String(r.id), r.member_id, r.full_name, r.email, r.mobile].some(
          (value) => value && value.toLowerCase().includes(search),
        ),
      );
    }
    const filter = options.filter ?? 'all';
    rows = rows.filter((r) => {
      switch (filter) {
        case 'active':
          return r.state === 'active';
        case 'expiring':
          return r.state === 'active' && (r.days_remaining ?? 0) <= 30;
        case 'expired':
          return r.state === 'expired';
        case 'pending':
          return r.extension_status === 'Pending';
        case 'extended':
          return r.extension_count > 0;
        default:
          return true;
      }
    });

    const expiryTime = (r: RegistrationRow) =>
      r.current_expiry_date ? +new Date(r.current_expiry_date) : 0;
    const sorters: Record<
      RegistrationSort,
      (a: RegistrationRow, b: RegistrationRow) => number
    > = {
      // Nearest upcoming expiry first; expired ones after, most recent first.
      expiry_asc: (a, b) =>
        a.state !== b.state
          ? a.state === 'active'
            ? -1
            : 1
          : a.state === 'active'
            ? expiryTime(a) - expiryTime(b)
            : expiryTime(b) - expiryTime(a),
      expiry_desc: (a, b) => expiryTime(b) - expiryTime(a),
      registered_desc: (a, b) =>
        +new Date(b.registration_date ?? 0) -
        +new Date(a.registration_date ?? 0),
      name: (a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? ''),
    };
    rows.sort(sorters[options.sort ?? 'expiry_asc'] ?? sorters.expiry_asc);

    const total = rows.length;
    if (options.all) {
      return { items: rows, page: 1, limit: total, total, totalPages: 1 };
    }
    const limit = Math.min(Math.max(Number(options.limit) || 25, 1), 100);
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const page = Math.min(Math.max(Number(options.page) || 1, 1), totalPages);
    return {
      items: rows.slice((page - 1) * limit, page * limit),
      page,
      limit,
      total,
      totalPages,
    };
  }

  // =========================================================
  // EXTENSION REQUESTS
  // =========================================================

  private async findProfileOrFail(profileId: number) {
    const profile = await this.profiles.findOne({ where: { id: profileId } });
    if (!profile) throw new NotFoundException('Matrimonial profile not found.');
    return profile;
  }

  private assertExtendable(profile: MatrimonialUser) {
    if (!hasValidity(profile)) {
      throw new BadRequestException(
        'Only approved or expired registrations can be extended.',
      );
    }
  }

  /**
   * Records a request. It never changes the expiry date: an admin must
   * approve it. A profile can only have one pending request.
   */
  async requestExtension(
    profileId: number,
    input: {
      source: 'user' | 'admin';
      note?: unknown;
      context?: ActivityLogContext;
    },
  ) {
    const profile = await this.findProfileOrFail(profileId);
    this.assertExtendable(profile);

    let saved: MatrimonialExtensionRequest;
    try {
      saved = await this.extensions.save(
        this.extensions.create({
          profile_id: profile.id,
          status: 'Pending',
          pending_lock: 1,
          request_source: input.source,
          request_note: text(input.note, 2000),
          requested_at: new Date(),
          extension_days: EXTENSION_DAYS,
        }),
      );
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException(
          'An extension request is already pending for this registration.',
        );
      }
      throw error;
    }

    await this.log(
      input.source === 'user'
        ? {
            userId: null,
            userName: `${profile.full_name || profile.email || 'Matrimony user'} (#${profile.id})`,
            module: 'matrimony-user',
            ipAddress: input.context?.ipAddress,
          }
        : { ...input.context, module: 'matrimony' },
      'extension_requested',
      input.source === 'user'
        ? 'Requested a 180-day registration extension.'
        : `Recorded a 180-day extension request for ${profile.full_name || `profile ${profile.id}`} (#${profile.id}).`,
    );

    return {
      success: true,
      message: 'Extension request recorded.',
      data: saved,
    };
  }

  /** Expired users cannot sign in, so they confirm email + password. */
  async requestExtensionWithCredentials(input: {
    email?: unknown;
    password?: unknown;
    note?: unknown;
    ipAddress?: string | null;
  }) {
    const email =
      typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    if (!email || !password) {
      throw new BadRequestException('Email and password are required.');
    }
    const profile = await this.profiles.findOne({
      where: {
        email: Raw((column) => `LOWER(TRIM(${column})) = :email`, { email }),
      },
    });
    const valid =
      profile?.password && (await bcrypt.compare(password, profile.password));
    if (!profile || !valid) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return this.requestExtension(profile.id, {
      source: 'user',
      note: input.note,
      context: {
        userId: null,
        userName: null,
        ipAddress: input.ipAddress ?? null,
      },
    });
  }

  private parseApproval(input: ApproveExtensionInput) {
    const amount = Number(input.contribution_amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 99999.99) {
      throw new BadRequestException('Enter the contribution amount received.');
    }
    const date =
      typeof input.contribution_date === 'string'
        ? input.contribution_date.trim()
        : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
      throw new BadRequestException(
        'Enter the contribution date (YYYY-MM-DD).',
      );
    }
    if (date > istDate(new Date())) {
      throw new BadRequestException(
        'The contribution date cannot be in the future.',
      );
    }
    return {
      amount: amount.toFixed(2),
      date,
      reference: text(input.contribution_reference, 150),
      notes: text(input.admin_notes, 2000),
    };
  }

  /**
   * Approves a pending request in one transaction: adds 180 days to the
   * current expiry date, reactivates the profile and records the history.
   * The registration (approval) date is never changed.
   */
  async approveExtension(
    requestId: number,
    input: ApproveExtensionInput,
    context?: ActivityLogContext,
    now = new Date(),
  ) {
    const details = this.parseApproval(input);

    const { request, profile } = await this.extensions.manager.transaction(
      async (manager) => {
        const requests = manager.getRepository(MatrimonialExtensionRequest);
        const profileRepo = manager.getRepository(MatrimonialUser);
        const pending = await requests.findOne({
          where: { id: requestId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!pending)
          throw new NotFoundException('Extension request not found.');
        if (pending.status !== 'Pending') {
          throw new ConflictException(
            `This extension request is already ${pending.status.toLowerCase()}.`,
          );
        }
        const target = await profileRepo.findOne({
          where: { id: pending.profile_id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!target)
          throw new NotFoundException('Matrimonial profile not found.');
        this.assertExtendable(target);

        const previous = target.expiry_date;
        const days = pending.extension_days || EXTENSION_DAYS;
        const next = addDays(previous ?? now, days);

        target.expiry_date = next;
        target.status = 'Approved';
        await profileRepo.save(target);

        pending.status = 'Approved';
        pending.pending_lock = null;
        pending.contribution_amount = details.amount;
        pending.contribution_date = details.date;
        pending.contribution_reference = details.reference;
        pending.admin_notes = details.notes;
        pending.previous_expiry_date = previous;
        pending.new_expiry_date = next;
        pending.decided_at = now;
        pending.decided_by_id = context?.userId ?? null;
        pending.decided_by_name = context?.userName?.slice(0, 150) ?? null;
        await requests.save(pending);
        return { request: pending, profile: target };
      },
    );

    let emailStatus: 'sent' | 'failed' = 'failed';
    if (profile.email) {
      const result = await this.emailService
        .sendMatrimonyExtensionApprovedEmail({
          email: profile.email,
          name: profile.full_name || 'Member',
          previousExpiry: request.previous_expiry_date,
          newExpiry: request.new_expiry_date as Date,
          extensionDays: request.extension_days,
        })
        .catch((error: unknown) => ({
          sent: false,
          error: error instanceof Error ? error.message : String(error),
        }));
      emailStatus = result.sent ? 'sent' : 'failed';
    }
    await this.extensions.update(request.id, {
      confirmation_email_status: emailStatus,
    });
    request.confirmation_email_status = emailStatus;

    await this.log(
      { ...context, module: 'matrimony' },
      'extension_approved',
      `Approved a ${request.extension_days}-day extension for ${profile.full_name || `profile ${profile.id}`} (#${profile.id}): contribution ₹${details.amount}, new expiry ${istDate(request.new_expiry_date as Date)}.`,
    );

    return {
      success: true,
      message:
        emailStatus === 'sent'
          ? 'Extension approved and confirmation email sent.'
          : 'Extension approved, but the confirmation email could not be sent.',
      data: request,
    };
  }

  async rejectExtension(
    requestId: number,
    notes: unknown,
    context?: ActivityLogContext,
  ) {
    const request = await this.extensions.findOne({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Extension request not found.');
    if (request.status !== 'Pending') {
      throw new ConflictException(
        `This extension request is already ${request.status.toLowerCase()}.`,
      );
    }
    request.status = 'Rejected';
    request.pending_lock = null;
    request.admin_notes = text(notes, 2000);
    request.decided_at = new Date();
    request.decided_by_id = context?.userId ?? null;
    request.decided_by_name = context?.userName?.slice(0, 150) ?? null;
    await this.extensions.save(request);

    await this.log(
      { ...context, module: 'matrimony' },
      'extension_rejected',
      `Rejected extension request #${request.id} for profile #${request.profile_id}.`,
    );
    return {
      success: true,
      message: 'Extension request rejected.',
      data: request,
    };
  }

  private async withProfiles<T extends { profile_id: number }>(rows: T[]) {
    const ids = [...new Set(rows.map((r) => r.profile_id))];
    const profiles = ids.length
      ? await this.profiles.find({
          where: { id: In(ids) },
          select: {
            id: true,
            member_id: true,
            full_name: true,
            surname: true,
            email: true,
            mobile: true,
            status: true,
            expiry_date: true,
          },
        })
      : [];
    const byId = new Map(profiles.map((p) => [p.id, p]));
    return rows.map((row) => {
      const p = byId.get(row.profile_id);
      return {
        ...row,
        profile: p
          ? {
              id: p.id,
              member_id: p.member_id,
              full_name:
                [p.full_name, p.surname].filter(Boolean).join(' ') || null,
              email: p.email,
              mobile: p.mobile,
              status: p.status,
              expiry_date: p.expiry_date,
              days_remaining: p.expiry_date
                ? daysRemaining(p.expiry_date)
                : null,
            }
          : null,
      };
    });
  }

  async listRequests(status: string = 'Pending') {
    const where = ['Pending', 'Approved', 'Rejected'].includes(status)
      ? { status: status as MatrimonialExtensionRequest['status'] }
      : {};
    const rows = await this.extensions.find({
      where,
      order: { requested_at: 'DESC' },
      take: 500,
    });
    const counts = await this.extensions
      .createQueryBuilder('e')
      .select('e.profile_id', 'profile_id')
      .addSelect('COUNT(*)', 'count')
      .where("e.status = 'Approved'")
      .groupBy('e.profile_id')
      .getRawMany<{ profile_id: number; count: string }>();
    const approvedCount = new Map(
      counts.map((c) => [Number(c.profile_id), Number(c.count)]),
    );
    return (await this.withProfiles(rows)).map((row) => ({
      ...row,
      previous_extensions: approvedCount.get(row.profile_id) ?? 0,
    }));
  }

  /** Decided requests (approved and rejected): the extension history. */
  async listHistory(options: {
    search?: string;
    status?: string;
    page?: number;
    limit?: number;
    all?: boolean;
  }) {
    const qb = this.extensions
      .createQueryBuilder('e')
      .leftJoin(MatrimonialUser, 'p', 'p.id = e.profile_id')
      .where("e.status IN ('Approved', 'Rejected')")
      .orderBy('e.decided_at', 'DESC');
    if (options.status === 'Approved' || options.status === 'Rejected') {
      qb.andWhere('e.status = :status', { status: options.status });
    }
    const search = options.search?.trim().replace(/^#/, '');
    if (search) {
      const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      qb.andWhere(
        '(p.member_id LIKE :like OR p.full_name LIKE :like OR p.surname LIKE :like OR p.email LIKE :like OR CAST(p.id AS CHAR) = :exact)',
        { like, exact: search },
      );
    }
    const total = await qb.getCount();
    const limit = options.all
      ? Math.max(total, 1)
      : Math.min(Math.max(Number(options.limit) || 25, 1), 100);
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const page = options.all
      ? 1
      : Math.min(Math.max(Number(options.page) || 1, 1), totalPages);
    const rows = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();
    return {
      items: await this.withProfiles(rows),
      page,
      limit,
      total,
      totalPages,
    };
  }

  async profileExtensions(profileId: number) {
    return this.extensions.find({
      where: { profile_id: profileId },
      order: { requested_at: 'DESC' },
    });
  }

  /** What a Matrimony user sees about their own registration. */
  async getOwnRegistration(profileId: number, now = new Date()) {
    const profile = await this.findProfileOrFail(profileId);
    const history = await this.profileExtensions(profileId);
    const row = (await this.buildRows(now)).find((r) => r.id === profileId);
    return {
      policy: REGISTRATION_POLICY,
      free_days: FREE_REGISTRATION_DAYS,
      extension_days: EXTENSION_DAYS,
      status: profile.status,
      registration: row
        ? {
            registration_date: row.registration_date,
            original_expiry_date: row.original_expiry_date,
            current_expiry_date: row.current_expiry_date,
            days_remaining: row.days_remaining,
            state: row.state,
            registration_type: row.registration_type,
          }
        : null,
      pending_request: history.find((r) => r.status === 'Pending') ?? null,
      extensions: history
        .filter((r) => r.status === 'Approved')
        .map((r) => ({
          id: r.id,
          approved_at: r.decided_at,
          previous_expiry_date: r.previous_expiry_date,
          new_expiry_date: r.new_expiry_date,
          extension_days: r.extension_days,
        })),
    };
  }

  // =========================================================
  // EMAIL REMINDERS
  // =========================================================

  async listReminders(options: {
    status?: string;
    type?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const qb = this.reminders
      .createQueryBuilder('r')
      .leftJoin(MatrimonialUser, 'p', 'p.id = r.profile_id')
      .orderBy('r.updated_at', 'DESC');
    if (['sent', 'failed', 'sending'].includes(options.status ?? '')) {
      qb.andWhere('r.status = :status', { status: options.status });
    }
    if ((REMINDER_TYPES as readonly string[]).includes(options.type ?? '')) {
      qb.andWhere('r.reminder_type = :type', { type: options.type });
    }
    const search = options.search?.trim().replace(/^#/, '');
    if (search) {
      const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      qb.andWhere(
        '(r.email LIKE :like OR r.member_id LIKE :like OR p.full_name LIKE :like OR CAST(r.profile_id AS CHAR) = :exact)',
        { like, exact: search },
      );
    }
    const total = await qb.getCount();
    const limit = Math.min(Math.max(Number(options.limit) || 25, 1), 100);
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const page = Math.min(Math.max(Number(options.page) || 1, 1), totalPages);
    const rows = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();

    const [counts, upcoming] = await Promise.all([
      this.reminders
        .createQueryBuilder('r')
        .select('r.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .groupBy('r.status')
        .getRawMany<{ status: string; count: string }>(),
      this.upcomingReminders(),
    ]);
    return {
      items: await this.withProfiles(rows),
      page,
      limit,
      total,
      totalPages,
      counts: Object.fromEntries(
        counts.map((c) => [c.status, Number(c.count)]),
      ),
      upcoming,
    };
  }

  /** Next scheduled reminder of each active registration, soonest first. */
  async upcomingReminders(limit = 20) {
    const rows = await this.buildRows();
    return rows
      .filter((r) => r.next_reminder && r.email)
      .sort((a, b) =>
        a.next_reminder!.date.localeCompare(b.next_reminder!.date),
      )
      .slice(0, limit)
      .map((r) => ({
        profile_id: r.id,
        member_id: r.member_id,
        full_name: r.full_name,
        email: r.email,
        current_expiry_date: r.current_expiry_date,
        reminder_type: r.next_reminder!.type,
        scheduled_for: r.next_reminder!.date,
      }));
  }

  private async deliver(
    reminder: MatrimonialEmailReminder,
    profile: MatrimonialUser,
    now: Date,
  ): Promise<boolean> {
    if (!reminder.email) {
      reminder.status = 'failed';
      reminder.failure_reason = 'The profile has no email address.';
      await this.reminders.save(reminder);
      return false;
    }
    const expiry = profile.expiry_date as Date;
    const result = await this.emailService
      .sendMatrimonyExpiryReminderEmail({
        email: reminder.email,
        name: profile.full_name || 'Member',
        reminderType: reminder.reminder_type,
        expiryDate: expiry,
        daysLeft: Math.max(daysRemaining(expiry, now), 0),
      })
      .catch((error: unknown) => ({
        sent: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    reminder.status = result.sent ? 'sent' : 'failed';
    reminder.failure_reason = result.sent
      ? null
      : (result.error || 'The email service did not accept the message.').slice(
          0,
          500,
        );
    reminder.sent_at = result.sent ? now : reminder.sent_at;
    await this.reminders.save(reminder);
    return result.sent;
  }

  /**
   * Claims a reminder by inserting its row first: the unique key on
   * (profile, type, expiry date) means a second run, or a second server,
   * can never send the same reminder again.
   */
  private async claimAndSend(
    profile: MatrimonialUser,
    type: ReminderType,
    now: Date,
  ): Promise<'sent' | 'failed' | 'duplicate'> {
    let reminder: MatrimonialEmailReminder;
    try {
      reminder = await this.reminders.save(
        this.reminders.create({
          profile_id: profile.id,
          member_id: profile.member_id,
          email: profile.email?.trim() || null,
          reminder_type: type,
          expiry_date: istDate(profile.expiry_date as Date),
          status: 'sending',
          attempts: 1,
          triggered_by: 'auto',
        }),
      );
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
    return (await this.deliver(reminder, profile, now)) ? 'sent' : 'failed';
  }

  /** Admin retry of a failed (or stuck) reminder. */
  async resendReminder(
    id: number,
    context?: ActivityLogContext,
    now = new Date(),
  ) {
    const reminder = await this.reminders.findOne({ where: { id } });
    if (!reminder) throw new NotFoundException('Reminder not found.');
    const stuck =
      reminder.status === 'sending' &&
      now.getTime() - new Date(reminder.updated_at).getTime() > 60 * 60 * 1000;
    if (reminder.status !== 'failed' && !stuck) {
      throw new ConflictException('Only failed reminders can be resent.');
    }
    const profile = await this.findProfileOrFail(reminder.profile_id);
    if (!profile.expiry_date) {
      throw new BadRequestException(
        'This profile no longer has an expiry date.',
      );
    }
    reminder.email = profile.email?.trim() || null;
    reminder.attempts += 1;
    reminder.triggered_by = 'manual';
    reminder.status = 'sending';
    await this.reminders.save(reminder);
    const sent = await this.deliver(reminder, profile, now);

    await this.log(
      { ...context, module: 'matrimony' },
      'reminder_resent',
      `Resent the ${reminder.reminder_type} expiry reminder to profile #${profile.id}: ${sent ? 'sent' : 'failed'}.`,
    );
    return {
      success: sent,
      message: sent
        ? 'Reminder sent.'
        : `Reminder failed: ${reminder.failure_reason}`,
      data: reminder,
    };
  }

  // =========================================================
  // DAILY JOB
  // =========================================================

  /**
   * Marks registrations whose date has passed as Expired (never deletes
   * anything) and sends the reminder due today to each registration.
   * Safe to run any number of times a day.
   */
  async runDaily(now = new Date()): Promise<DailyRunResult> {
    const result: DailyRunResult = {
      checked: 0,
      expiredMarked: 0,
      sent: 0,
      failed: 0,
      skippedDuplicates: 0,
    };
    const profiles = (await this.profiles.find()).filter(hasValidity);
    const reminders = await this.reminders.find({
      select: { profile_id: true, reminder_type: true, expiry_date: true },
    });
    const sentInCycle = new Map<string, Set<ReminderType>>();
    for (const r of reminders) {
      const key = `${r.profile_id}|${String(r.expiry_date).slice(0, 10)}`;
      const set = sentInCycle.get(key) ?? new Set<ReminderType>();
      set.add(r.reminder_type);
      sentInCycle.set(key, set);
    }

    for (const profile of profiles) {
      result.checked += 1;
      try {
        const expiry = profile.expiry_date as Date;
        const days = daysRemaining(expiry, now);

        if (days <= 0 && statusKey(profile.status) === 'approved') {
          // Conditional update: a profile extended meanwhile stays active.
          const update = await this.profiles
            .createQueryBuilder()
            .update(MatrimonialUser)
            .set({ status: 'Expired' })
            .where(
              'id = :id AND LOWER(status) = :approved AND expiry_date = :expiry',
              {
                id: profile.id,
                approved: 'approved',
                expiry,
              },
            )
            .execute();
          if (update.affected) {
            result.expiredMarked += 1;
            profile.status = 'Expired';
            await this.log(
              {
                userId: null,
                userName: 'System (daily job)',
                module: 'matrimony',
              },
              'registration_expired',
              `Registration expired for ${profile.full_name || `profile ${profile.id}`} (#${profile.id}); profile kept, marked Expired.`,
            );
          }
        }

        const due = dueReminder(days);
        if (!due) continue;
        if (
          due === 'expired' &&
          days < -MatrimonyRegistrationsService.EXPIRED_EMAIL_GRACE_DAYS
        ) {
          continue; // long expired before this job existed: no late email
        }
        if (due !== 'expired' && statusKey(profile.status) !== 'approved')
          continue;

        const sent = sentInCycle.get(`${profile.id}|${istDate(expiry)}`);
        if (sent && stagesFrom(due).some((type) => sent.has(type))) continue;

        const outcome = await this.claimAndSend(profile, due, now);
        if (outcome === 'sent') result.sent += 1;
        else if (outcome === 'failed') result.failed += 1;
        else result.skippedDuplicates += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.error(
          `Daily validity check failed for profile ${profile.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    this.logger.log(`Matrimony daily validity run: ${JSON.stringify(result)}`);
    return result;
  }

  // =========================================================

  private async log(
    actor: {
      userId?: number | null;
      userName?: string | null;
      ipAddress?: string | null;
      module: string;
    },
    action: string,
    description: string,
  ) {
    try {
      await this.activityLogs.record({
        userId: actor.userId ?? null,
        userName: actor.userName ?? null,
        action,
        module: actor.module,
        description,
        ipAddress: actor.ipAddress ?? null,
      });
    } catch (error) {
      this.logger.warn(
        `Could not record activity log: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
