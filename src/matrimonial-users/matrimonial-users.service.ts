import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  HttpException,
  Logger,
  Optional,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { In, IsNull, MoreThan, Raw, Repository } from 'typeorm';

import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';

import { MatrimonialUser } from './entities/matrimonial-user.entity';
import { MatrimonialInterestRequest } from './entities/matrimonial-interest-request.entity';
import { MatrimonialProfileView } from './entities/matrimonial-profile-view.entity';

import { EmailService, type SuggestedProfile } from '../email/email.service';
import { PushService } from '../push/push.service';
import { StorageService } from '../storage/storage.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { PasswordResetToken } from '../auth/password-reset-token.entity';
import { daysRemaining } from '../matrimony-registrations/validity';
import type { ActivityLogContext } from '../activity-logs/activity-log.types';

@Injectable()
export class MatrimonialUsersService {
  private readonly logger = new Logger(MatrimonialUsersService.name);

  constructor(
    @InjectRepository(MatrimonialUser)
    private readonly userRepository: Repository<MatrimonialUser>,

    @InjectRepository(MatrimonialInterestRequest)
    private readonly interestRequestRepository: Repository<MatrimonialInterestRequest>,

    private readonly emailService: EmailService,
    private readonly activityLogsService: ActivityLogsService,
    private readonly storageService: StorageService,

    @InjectRepository(MatrimonialProfileView)
    private readonly profileViewRepository: Repository<MatrimonialProfileView>,

    // Optional so the service also works (and is tested) without push.
    @Optional()
    private readonly pushService?: PushService,
  ) {}

  /**
   * Audit log entry for something a Matrimony user did themselves.
   * Never fails the request.
   */
  private async logMatrimonyUserEvent(
    profile: { id: number; full_name?: string | null; email?: string | null },
    action: string,
    description: string,
    ipAddress?: string | null,
  ) {
    try {
      await this.activityLogsService.record({
        userId: null,
        userName: `${profile.full_name || profile.email || 'Matrimony user'} (#${profile.id})`,
        action,
        module: 'matrimony-user',
        description,
        ipAddress: ipAddress ?? null,
      });
    } catch (error) {
      this.logger.warn(
        `Could not record Matrimony audit log: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // =========================================================
  // ADMIN ANALYTICS
  // =========================================================

  /**
   * Every interest request ("invitation") with both the sender's and
   * the receiver's profile summary, newest first. Each invitation is a
   * single row, so analytics never count it twice.
   */
  async getAdminInvitations() {
    const requests = await this.interestRequestRepository.find({
      order: { created_at: 'DESC' },
    });

    const profileIds = [
      ...new Set(
        requests.flatMap((request) => [
          request.sender_profile_id,
          request.recipient_profile_id,
        ]),
      ),
    ];

    const profiles = profileIds.length
      ? await this.userRepository.find({
          where: { id: In(profileIds) },
          select: {
            id: true,
            full_name: true,
            surname: true,
            gender: true,
            photo: true,
            status: true,
            date_of_birth: true,
            location: true,
          },
        })
      : [];

    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    const summary = (id: number) => {
      const profile = byId.get(id);
      return {
        id,
        name: profile
          ? [profile.full_name, profile.surname].filter(Boolean).join(' ') ||
            null
          : null,
        gender: profile?.gender ?? null,
        photo: profile?.photo ?? null,
        status: profile?.status ?? null,
        date_of_birth: profile?.date_of_birth ?? null,
        location: profile?.location ?? null,
        deleted: !profile,
      };
    };

    return requests.map((request) => ({
      id: request.id,
      status: request.status,
      created_at: request.created_at,
      updated_at: request.updated_at,
      sender: summary(request.sender_profile_id),
      receiver: summary(request.recipient_profile_id),
    }));
  }

  /**
   * Profile view totals. Returns tracked: false when the
   * matrimonial_profile_views table has not been created yet.
   */
  async getAdminProfileViews() {
    try {
      const [total, uniqueRow, byProfile, byDay] = await Promise.all([
        this.profileViewRepository.count(),
        this.profileViewRepository
          .createQueryBuilder('pv')
          .select(
            'COUNT(DISTINCT pv.viewer_profile_id, pv.viewed_profile_id)',
            'count',
          )
          .getRawOne<{ count: string | number }>(),
        this.profileViewRepository
          .createQueryBuilder('pv')
          .select('pv.viewed_profile_id', 'profile_id')
          .addSelect('COUNT(pv.id)', 'views')
          .addSelect('COUNT(DISTINCT pv.viewer_profile_id)', 'viewers')
          .groupBy('pv.viewed_profile_id')
          .getRawMany<{
            profile_id: string | number;
            views: string | number;
            viewers: string | number;
          }>(),
        this.profileViewRepository
          .createQueryBuilder('pv')
          // Formatted in SQL so the driver does not shift the day by timezone.
          .select("DATE_FORMAT(pv.created_at, '%Y-%m-%d')", 'date')
          .addSelect('COUNT(pv.id)', 'views')
          .groupBy("DATE_FORMAT(pv.created_at, '%Y-%m-%d')")
          .orderBy('date', 'ASC')
          .getRawMany<{ date: string | Date; views: string | number }>(),
      ]);

      return {
        tracked: true,
        total,
        unique: Number(uniqueRow?.count ?? 0),
        by_profile: byProfile.map((row) => ({
          profile_id: Number(row.profile_id),
          views: Number(row.views),
          viewers: Number(row.viewers),
        })),
        by_day: byDay.map((row) => ({
          date:
            row.date instanceof Date
              ? row.date.toISOString().slice(0, 10)
              : String(row.date).slice(0, 10),
          views: Number(row.views),
        })),
      };
    } catch (error) {
      this.logger.warn(
        `Profile view analytics unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { tracked: false, total: 0, unique: 0, by_profile: [], by_day: [] };
    }
  }

  /**
   * Records a profile view. Repeat views of the same profile by the same
   * viewer within 30 minutes are ignored. Never fails the request.
   */
  private async recordProfileView(viewerProfileId: number, viewedProfileId: number) {
    try {
      const recent = await this.profileViewRepository.findOne({
        where: {
          viewer_profile_id: viewerProfileId,
          viewed_profile_id: viewedProfileId,
          created_at: MoreThan(new Date(Date.now() - 30 * 60 * 1000)),
        },
      });
      if (recent) return;

      await this.profileViewRepository.save(
        this.profileViewRepository.create({
          viewer_profile_id: viewerProfileId,
          viewed_profile_id: viewedProfileId,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Could not record profile view: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Uploads a profile photo to the storage bucket and returns its key
   * (e.g. "matrimonial/<uuid>.jpg"). The frontend turns the key into a
   * URL through GET /storage/image.
   */
  private async uploadPhoto(photo: Express.Multer.File): Promise<string> {
    try {
      const { key } = await this.storageService.uploadImage(photo, 'matrimonial');
      return key;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      this.logger.error('Matrimonial photo upload failed', error as Error);
      throw new BadRequestException(
        'Photo upload failed. Please try again with a smaller JPG or PNG photo, or save without changing the photo.',
      );
    }
  }

  /** Readable names for profile columns, used in save error messages. */
  private static readonly FIELD_LABELS: Record<string, string> = {
    full_name: 'Full name',
    surname: 'Surname',
    mobile: 'Mobile number',
    email: 'Email',
    gender: 'Gender',
    date_of_birth: 'Date of birth',
    occupation: 'Occupation',
    gotram: 'Gotram',
    location: 'Location',
    profile_category: 'Profile category',
    marital_status: 'Marital status',
    number_of_children: 'Number of children',
    physical_status: 'Physical status',
    family_status: 'Family status',
    father_name: "Father's name",
    mother_name: "Mother's name",
    father_gotram: "Father's gotram",
    mother_gotram: "Mother's gotram",
    grandmother_gotram: "Grandmother's gotram",
    nakshatram: 'Nakshatram',
    padham: 'Padham',
    rasi: 'Rasi',
    color: 'Complexion',
    height: 'Height',
    education: 'Education',
    annual_income: 'Annual income',
    father_occupation: "Father's occupation",
    mother_occupation: "Mother's occupation",
    preference_name: 'Area volunteer name',
    preference_phone: 'Area volunteer phone',
    preference_area: 'Area volunteer position / area',
  };

  /**
   * Turns a database error on saving a profile into a message the admin
   * can act on (instead of "Internal server error"). Returns null when the
   * error is not one of the known input problems.
   */
  private friendlySaveError(error: unknown): HttpException | null {
    const driverError = (error as { driverError?: unknown })?.driverError ?? error;
    const { errno, sqlMessage } = (driverError ?? {}) as {
      errno?: number;
      sqlMessage?: string;
    };
    // MySQL: "for column 'height'"; MariaDB: "for column `db`.`table`.`height`".
    const column = /column\s+(?:`[^`]*`\.)*[`']([^`']+)[`']/i.exec(
      sqlMessage || '',
    )?.[1];
    const label = column
      ? MatrimonialUsersService.FIELD_LABELS[column] || column
      : 'One of the fields';
    const length = column
      ? this.userRepository.metadata.findColumnWithDatabaseName(column)?.length
      : undefined;

    switch (errno) {
      case 1406: // ER_DATA_TOO_LONG
        return new BadRequestException(
          `${label} is too long${length ? ` (maximum ${length} characters)` : ''}. Please shorten it and save again.`,
        );
      case 1292: // ER_TRUNCATED_WRONG_VALUE (e.g. a bad date)
      case 1366: // ER_TRUNCATED_WRONG_VALUE_FOR_FIELD (e.g. text in a number)
        return new BadRequestException(
          `${label} has an invalid value. Please correct it and save again.`,
        );
      case 1048: // ER_BAD_NULL_ERROR
        return new BadRequestException(`${label} is required.`);
      case 1062: // ER_DUP_ENTRY
        return new ConflictException(
          'Another matrimonial profile already uses this value (email or membership ID).',
        );
      default:
        return null;
    }
  }

  private async findRequestProfileSummary(profileId: number) {
    const profile = await this.userRepository.findOne({
      where: { id: profileId },
    });
    if (!profile) return null;

    return {
      id: profile.id,
      member_id: profile.member_id,
      name: profile.full_name || null,
      full_name: profile.full_name || null,
      surname: profile.surname || null,
      photo: profile.photo || null,
    };
  }

  /**
   * Resolves the caller's Matrimony profile from a Matrimony login token.
   * Membership IDs are not accepted: Matrimony access requires a Matrimony
   * account.
   */
  /** Approved, but its validity date has passed (job not run yet). */
  private isPastExpiry(profile: MatrimonialUser) {
    return Boolean(
      profile.expiry_date && daysRemaining(profile.expiry_date) <= 0,
    );
  }

  /** Browsing and sending interest need an active registration. */
  private assertActiveRegistration(profile: MatrimonialUser) {
    const status = String(profile.status || '').trim().toLowerCase();
    if (status === 'expired' || (status === 'approved' && this.isPastExpiry(profile))) {
      throw new ForbiddenException(
        'Your free registration has expired. You can request a 180-day extension.',
      );
    }
  }

  private async getAuthenticatedProfile(user?: {
    account_type?: string;
    matrimonial_id?: number;
    member_id?: string;
  }): Promise<MatrimonialUser> {
    let profile: MatrimonialUser | null = null;

    if (user?.account_type === 'matrimonial' && user.matrimonial_id) {
      profile = await this.userRepository.findOne({
        where: { id: user.matrimonial_id },
      });
    }

    if (!profile) {
      throw new ForbiddenException(
        'A registered matrimonial profile is required for this action.',
      );
    }

    return profile;
  }

  async sendInterestRequest(
    recipientProfileId: number,
    user?: {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
      role?: string;
    },
    ipAddress?: string | null,
  ) {
    const sender = await this.getAuthenticatedProfile(user);
    this.assertActiveRegistration(sender);

    if (sender.id === recipientProfileId) {
      throw new BadRequestException(
        'You cannot send an interest request to your own profile.',
      );
    }

    const recipient = await this.userRepository.findOne({
      where: { id: recipientProfileId },
    });

    // Real members never see or reach test profiles.
    if (!recipient || !this.canSeeInSearch(sender, recipient)) {
      throw new NotFoundException('Matrimonial profile not found.');
    }

    // Test profiles may view real profiles but never send them requests.
    if (!this.sameSandbox(sender, recipient)) {
      throw new ForbiddenException(
        'This is a test profile: it can view real profiles but cannot send them interest requests.',
      );
    }

    const existingRequest = await this.interestRequestRepository.findOne({
      where: {
        sender_profile_id: sender.id,
        recipient_profile_id: recipient.id,
      },
    });

    if (existingRequest) {
      return {
        message: 'Interest request already exists.',
        request: existingRequest,
      };
    }

    const request = this.interestRequestRepository.create({
      sender_profile_id: sender.id,
      recipient_profile_id: recipient.id,
      status: 'Pending',
    });
    const savedRequest = await this.interestRequestRepository.save(request);

    await this.logMatrimonyUserEvent(
      sender,
      'interest_sent',
      `Sent an interest request to ${recipient.full_name || 'a profile'} (#${recipient.id}).`,
      ipAddress,
    );

    // Phone notification for the recipient (does not wait, never fails the request).
    void this.pushService?.sendToMember(recipient.id, {
      title: '💌 New interest request',
      body: `${sender.full_name || 'A member'} sent you an interest request. Tap to view.`,
      url: '/notifications',
      tag: `request-${savedRequest.id}`,
    });

    return {
      message: 'Interest request sent successfully.',
      request: savedRequest,
    };
  }

  async getReceivedRequests(user?: {
    account_type?: string;
    matrimonial_id?: number;
    member_id?: string;
  }) {
    const profile = await this.getAuthenticatedProfile(user);
    const requests = await this.interestRequestRepository.find({
      where: { recipient_profile_id: profile.id },
      order: { created_at: 'DESC' },
    });

    const requestProfiles = await Promise.all(
      requests.map(async (request) => ({
        id: request.id,
        status: request.status,
        created_at: request.created_at,
        profile: await this.findRequestProfileSummary(request.sender_profile_id),
      })),
    );

    const pendingCount = requests.filter(
      (request) => request.status === 'Pending',
    ).length;

    return {
      counts: {
        likes: requests.length,
        requests: pendingCount,
        accepted: requests.filter((request) => request.status === 'Accepted')
          .length,
      },
      requests: requestProfiles,
    };
  }

  async getSentRequests(user?: {
    account_type?: string;
    matrimonial_id?: number;
    member_id?: string;
  }) {
    const profile = await this.getAuthenticatedProfile(user);
    const requests = await this.interestRequestRepository.find({
      where: { sender_profile_id: profile.id },
      order: { created_at: 'DESC' },
    });

    return Promise.all(
      requests.map(async (request) => ({
        id: request.id,
        status: request.status,
        created_at: request.created_at,
        profile: await this.findRequestProfileSummary(request.recipient_profile_id),
      })),
    );
  }

  async getAdminRequestCounts() {
    const [sentRows, receivedRows] = await Promise.all([
      this.interestRequestRepository
        .createQueryBuilder('request')
        .select(
          'request.sender_profile_id',
          'profile_id',
        )
        .addSelect('COUNT(request.id)', 'request_count')
        .addSelect(
          'SUM(CASE WHEN request.status = :acceptedStatus THEN 1 ELSE 0 END)',
          'accepted_count',
        )
        .setParameter('acceptedStatus', 'Accepted')
        .groupBy('request.sender_profile_id')
        .getRawMany<{
          profile_id: number | string;
          request_count: number | string;
          accepted_count: number | string;
        }>(),
      this.interestRequestRepository
        .createQueryBuilder('request')
        .select(
          'request.recipient_profile_id',
          'profile_id',
        )
        .addSelect('COUNT(request.id)', 'request_count')
        .addSelect(
          'SUM(CASE WHEN request.status = :acceptedStatus THEN 1 ELSE 0 END)',
          'accepted_count',
        )
        .setParameter('acceptedStatus', 'Accepted')
        .groupBy('request.recipient_profile_id')
        .getRawMany<{
          profile_id: number | string;
          request_count: number | string;
          accepted_count: number | string;
        }>(),
    ]);

    const countsByProfileId = new Map<
      number,
      {
        requests_sent: number;
        requests_sent_accepted: number;
        requests_received: number;
        requests_received_accepted: number;
      }
    >();
    const getCounts = (profileId: number) => {
      let counts = countsByProfileId.get(profileId);
      if (!counts) {
        counts = {
          requests_sent: 0,
          requests_sent_accepted: 0,
          requests_received: 0,
          requests_received_accepted: 0,
        };
        countsByProfileId.set(profileId, counts);
      }
      return counts;
    };

    for (const row of sentRows) {
      getCounts(Number(row.profile_id)).requests_sent = Number(
        row.request_count,
      );
      getCounts(Number(row.profile_id)).requests_sent_accepted = Number(
        row.accepted_count,
      );
    }

    for (const row of receivedRows) {
      getCounts(Number(row.profile_id)).requests_received = Number(
        row.request_count,
      );
      getCounts(Number(row.profile_id)).requests_received_accepted = Number(
        row.accepted_count,
      );
    }

    return Array.from(countsByProfileId, ([profile_id, counts]) => ({
      profile_id,
      ...counts,
    })).sort((first, second) => first.profile_id - second.profile_id);
  }

  async sendRequestReminder(profileId: number) {
    const profile = await this.userRepository.findOne({
      where: { id: profileId },
    });
    if (!profile) {
      throw new NotFoundException('Matrimonial profile not found.');
    }

    const email = profile.email?.trim();
    if (!email) {
      throw new BadRequestException(
        'This member does not have an email address.',
      );
    }

    const counts = (await this.getAdminRequestCounts()).find(
      (item) => item.profile_id === profile.id,
    );
    const emailSent = await this.emailService.sendMatrimonyRequestReminderEmail(
      {
        email,
        name: profile.full_name || 'Member',
        requestsSent: counts?.requests_sent ?? 0,
        requestsSentAccepted: counts?.requests_sent_accepted ?? 0,
        requestsReceived: counts?.requests_received ?? 0,
        requestsReceivedAccepted: counts?.requests_received_accepted ?? 0,
      },
    );

    return {
      email_sent: emailSent,
      message: emailSent
        ? 'Matrimony profile reminder email sent successfully.'
        : 'The reminder email could not be sent. Please check the email service configuration.',
    };
  }

  async acceptInterestRequest(
    requestId: number,
    user?: {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
    },
    ipAddress?: string | null,
  ) {
    const recipient = await this.getAuthenticatedProfile(user);
    const request = await this.interestRequestRepository.findOne({
      where: { id: requestId },
    });

    if (!request) {
      throw new NotFoundException('Interest request not found.');
    }

    if (request.recipient_profile_id !== recipient.id) {
      throw new ForbiddenException(
        'You can only accept requests sent to your profile.',
      );
    }

    let emailSent: boolean | null = null;
    if (request.status === 'Pending') {
      request.status = 'Accepted';
      await this.interestRequestRepository.save(request);

      await this.logMatrimonyUserEvent(
        recipient,
        'interest_accepted',
        `Accepted the interest request from profile #${request.sender_profile_id}.`,
        ipAddress,
      );

      // Phone notification for the requester (does not wait, never fails).
      void this.pushService?.sendToMember(request.sender_profile_id, {
        title: '✅ Request accepted',
        body: `${recipient.full_name || 'A member'} accepted your interest request. You can now see their details.`,
        url: `/profile/${recipient.id}`,
        tag: `accepted-${request.id}`,
      });

      try {
        const requester = await this.userRepository.findOne({
          where: { id: request.sender_profile_id },
        });
        const requesterEmail = requester?.email?.trim();

        if (requesterEmail && requester) {
          emailSent =
            await this.emailService.sendInterestRequestAcceptedEmail({
              email: requesterEmail,
              name: requester.full_name || 'Member',
              acceptedByName: recipient.full_name || 'Another member',
            });
        } else {
          this.logger.warn(
            `Could not notify requester for accepted interest request ${request.id}: requester email is missing.`,
          );
          emailSent = false;
        }
      } catch (emailError: unknown) {
        const message =
          emailError instanceof Error ? emailError.message : String(emailError);
        this.logger.error(
          `Could not send acceptance email for interest request ${request.id}: ${message}`,
        );
        emailSent = false;
      }
    } else if (request.status !== 'Accepted') {
      throw new BadRequestException(
        `This request cannot be accepted because it is ${request.status.toLowerCase()}.`,
      );
    }

    return {
      message:
        emailSent === null
          ? 'Interest request accepted.'
          : emailSent
            ? 'Interest request accepted. The requester has been notified by email.'
            : 'Interest request accepted, but the requester could not be notified by email.',
      email_sent: emailSent,
      request,
      profile: await this.findOne(request.sender_profile_id, user),
    };
  }

  async getConnections(user?: {
    account_type?: string;
    matrimonial_id?: number;
    member_id?: string;
  }) {
    const profile = await this.getAuthenticatedProfile(user);
    const requests = await this.interestRequestRepository.find({
      where: [
        { sender_profile_id: profile.id, status: 'Accepted' },
        { recipient_profile_id: profile.id, status: 'Accepted' },
      ],
      order: { updated_at: 'DESC' },
    });

    return Promise.all(
      requests.map(async (request) => {
        const connectedProfileId =
          request.sender_profile_id === profile.id
            ? request.recipient_profile_id
            : request.sender_profile_id;

        return {
          request_id: request.id,
          connected_at: request.updated_at,
          profile: await this.findOne(connectedProfileId, user),
        };
      }),
    );
  }

  // =========================================================
  // EMAIL HELPERS
  // =========================================================

  private static readonly EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  /** How long the "set your password" link in the approval email works. */
  private static readonly SET_PASSWORD_LINK_DAYS = 7;

  /**
   * Profiles without a password (older profiles created before Matrimony
   * had its own login) get a one-time link to set it when approved. It uses the same token table and
   * /reset-password page as "Forgot password", so sign-in is unchanged.
   * Returns null if the link could not be created; approval still succeeds.
   */
  private async createSetPasswordUrl(
    profile: MatrimonialUser,
  ): Promise<string | null> {
    try {
      const tokens =
        this.userRepository.manager.getRepository(PasswordResetToken);
      const accountKey = `MAT-${profile.id}`;
      const now = new Date();
      const token = randomBytes(32).toString('hex');

      await tokens.update(
        { member_id: accountKey, used_at: IsNull() },
        { used_at: now },
      );
      await tokens.save(
        tokens.create({
          token_hash: createHash('sha256').update(token).digest('hex'),
          member_id: accountKey,
          account_type: 'matrimonial',
          expires_at: new Date(
            now.getTime() +
              MatrimonialUsersService.SET_PASSWORD_LINK_DAYS * 86_400_000,
          ),
          used_at: null,
        }),
      );

      const url = new URL(
        '/reset-password',
        process.env.FRONTEND_URL || 'https://www.aaryavysyamahasabha.com',
      );
      url.searchParams.set('token', token);
      return url.toString();
    } catch (error) {
      this.logger.warn(
        `Could not create a set-password link for profile ${profile.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }


  /** Case-insensitive lookup of a Matrimony account by email. */
  private findByEmail(email: string) {
    return this.userRepository.findOne({
      where: {
        email: Raw((column) => `LOWER(TRIM(${column})) = :email`, {
          email: email.trim().toLowerCase(),
        }),
      },
    });
  }

  /** New registration waiting for approval: phone alert + email to the administration. Never throws. */
  private async notifyAdminsOfRegistration(user: MatrimonialUser) {
    try {
      const name = [user.full_name, user.surname].filter(Boolean).join(' ').trim() || `Profile #${user.id}`;
      const gender = user.gender ? String(user.gender).trim() : null;
      await Promise.all([
        this.pushService?.notifyAdmins({
          title: '🆕 New Matrimony registration',
          body: `${name}${gender ? ` (${gender})` : ''} is waiting for approval. Tap to review.`,
          url: '/admin/matrimony',
          tag: `registration-${user.id}`,
        }),
        this.emailService.sendAdminNewRegistrationEmail({
          matrimonialId: user.id,
          name,
          gender,
          location: user.location || null,
          mobile: user.mobile || null,
          email: user.email || null,
        }),
      ]);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Admin alert for registration ${user.id} failed: ${message}`);
    }
  }

  // =========================================================
  // REGISTER MATRIMONIAL MEMBER
  //
  // Matrimony registration is independent of Membership: no
  // Membership ID, Membership approval or Membership record is
  // required, read or linked.
  // =========================================================

  async register(
    data: any,
    photo?: Express.Multer.File,
    activityContext?: ActivityLogContext,
  ) {
    console.log('========== MATRIMONIAL REGISTER ==========');

    console.log('Received photo:', photo?.filename || 'No photo');

    const password =
      typeof data?.password === 'string' ? data.password.trim() : '';

    if (password.length < 6) {
      throw new BadRequestException(
        'A password with at least 6 characters is required.',
      );
    }

    const requiredFields: Array<[string, string]> = [
      ['full_name', 'Full Name'],
      ['surname', 'Surname'],
      ['mobile', 'Mobile Number'],
      ['email', 'Email Address'],
      ['gender', 'Gender'],
      ['date_of_birth', 'Date of Birth'],
      ['occupation', 'Occupation'],
      ['gotram', 'Gotram'],
      ['location', 'Location'],
    ];

    for (const [field, label] of requiredFields) {
      if (typeof data?.[field] !== 'string' || !data[field].trim()) {
        throw new BadRequestException(`${label} is required.`);
      }
    }

    const email = String(data.email).trim().toLowerCase();
    if (!MatrimonialUsersService.EMAIL_PATTERN.test(email)) {
      throw new BadRequestException('Please enter a valid Email Address.');
    }

    if (!photo) {
      throw new BadRequestException('Member Photo is required.');
    }

    // -------------------------------------------------------
    // DUPLICATE CHECK (email must be unique; mobile is also a
    // sign-in identifier, so it must not be shared either)
    // -------------------------------------------------------

    if (await this.findByEmail(email)) {
      return {
        success: false,
        canRegister: false,
        alreadyRegistered: true,
        message:
          'An account with this email address already exists. Please log in or reset your password.',
      };
    }

    const mobile = String(data.mobile).trim();
    if (await this.userRepository.findOne({ where: { mobile } })) {
      return {
        success: false,
        canRegister: false,
        alreadyRegistered: true,
        message:
          'This mobile number is already registered for Matrimony. Please log in with your email address.',
      };
    }

    // =======================================================
    // CREATE MATRIMONIAL USER
    // =======================================================

    const user = new MatrimonialUser();

    // -------------------------------------------------------
    // MEMBER ID
    //
    // Matrimony accounts are not linked to Membership. The column is
    // kept (nullable) only so that older linked profiles keep their data.
    // -------------------------------------------------------

    user.member_id = null;

    user.full_name = String(data.full_name).trim();
    user.surname = String(data.surname).trim();
    user.mobile = mobile;
    user.email = email;
    user.gender = String(data.gender).trim();
    user.date_of_birth = String(data.date_of_birth).trim();
    user.occupation = String(data.occupation).trim();
    user.gotram = String(data.gotram).trim();
    user.location = String(data.location).trim();

    // -------------------------------------------------------
    // PROFILE CATEGORY
    // -------------------------------------------------------

    user.profile_category = data?.profile_category || null;

    // -------------------------------------------------------
    // FAMILY DETAILS
    // -------------------------------------------------------

    user.father_name =
      typeof data?.father_name === 'string' ? data.father_name.trim() : '';

    if (!user.father_name) {
      throw new BadRequestException("Father's Name is required.");
    }

    user.mother_name = data?.mother_name || null;

    // =======================================================
    // FATHER OCCUPATION
    // =======================================================

    user.father_occupation = data?.father_occupation
      ? String(data.father_occupation).trim()
      : null;

    // =======================================================
    // MOTHER OCCUPATION
    // =======================================================

    user.mother_occupation = data?.mother_occupation
      ? String(data.mother_occupation).trim()
      : null;

    // -------------------------------------------------------
    // GOTRAM
    // -------------------------------------------------------

    user.father_gotram = data?.father_gotram || null;

    user.mother_gotram = data?.mother_gotram || null;

    user.grandmother_gotram = data?.grandmother_gotram || null;

    // -------------------------------------------------------
    // NAKSHATRAM
    // -------------------------------------------------------

    user.nakshatram = data?.nakshatram || null;

    // -------------------------------------------------------
    // PADHAM
    // -------------------------------------------------------

    if (
      data?.padham === '' ||
      data?.padham === null ||
      data?.padham === undefined
    ) {
      user.padham = null;
    } else {
      const padhamNumber = Number(data.padham);

      user.padham = Number.isNaN(padhamNumber) ? null : padhamNumber;
    }

    // -------------------------------------------------------
    // RASI
    // -------------------------------------------------------

    user.rasi = data?.rasi || null;

    // -------------------------------------------------------
    // PERSONAL DETAILS
    // -------------------------------------------------------

    user.color = data?.color || null;

    user.height = data?.height || null;

    user.education = data?.education || null;

    user.annual_income = data?.annual_income || null;

    // =======================================================
    // MARITAL STATUS
    // =======================================================

    const maritalStatus = data?.marital_status
      ? String(data.marital_status).trim()
      : '';

    if (!maritalStatus) {
      throw new BadRequestException('Please select Marital Status.');
    }

    user.marital_status = maritalStatus;

    // =======================================================
    // NUMBER OF CHILDREN
    // =======================================================

    const childrenValue = data?.number_of_children;

    if (maritalStatus === 'Divorced' || maritalStatus === 'Awaiting Divorce') {
      if (
        childrenValue === '' ||
        childrenValue === null ||
        childrenValue === undefined
      ) {
        throw new BadRequestException('Please enter Number of Children.');
      }

      const children = Number(childrenValue);

      if (!Number.isInteger(children) || children < 0) {
        throw new BadRequestException(
          'Number of Children must be a whole number greater than or equal to 0.',
        );
      }

      user.number_of_children = children;
    } else {
      user.number_of_children = 0;
    }

    // =======================================================
    // PREVIOUS MARRIAGE CONDITIONS
    // =======================================================

    user.previous_marriage_conditions =
      maritalStatus === 'Divorced' || maritalStatus === 'Awaiting Divorce'
        ? data?.previous_marriage_conditions
          ? String(data.previous_marriage_conditions).trim()
          : null
        : null;

    // =======================================================
    // PHYSICAL STATUS
    // =======================================================

    user.physical_status = data?.physical_status
      ? String(data.physical_status).trim()
      : 'Normal';

    // =======================================================
    // FAMILY STATUS
    // =======================================================

    user.family_status = data?.family_status
      ? String(data.family_status).trim()
      : null;

    // =======================================================
    // ADDITIONAL DETAILS
    // =======================================================

    user.additional_details = data?.additional_details
      ? String(data.additional_details).trim()
      : null;

    // -------------------------------------------------------
    // ADDRESS
    // -------------------------------------------------------

    user.address = data?.address || null;

    // -------------------------------------------------------
    // FAMILY DETAILS
    // -------------------------------------------------------

    user.family_details = data?.family_details || null;

    // -------------------------------------------------------
    // BROTHER DETAILS
    // -------------------------------------------------------

    user.brother_details = data?.brother_details || null;

    // -------------------------------------------------------
    // SISTER DETAILS
    // -------------------------------------------------------

    user.sister_details = data?.sister_details || null;

    // -------------------------------------------------------
    // PROPERTY DETAILS
    // -------------------------------------------------------

    user.property_details = data?.property_details || null;

    // -------------------------------------------------------
    // PREFERRED REQUIREMENTS
    // -------------------------------------------------------

    user.preferred_requirements = data?.preferred_requirements || null;

    // =======================================================
    // AREA VOLUNTEER
    // =======================================================

    user.preference_name = data?.preference_name
      ? String(data.preference_name).trim()
      : null;

    user.preference_phone = data?.preference_phone
      ? String(data.preference_phone).trim()
      : null;

    user.preference_area = data?.preference_area
      ? String(data.preference_area).trim()
      : null;

    // =======================================================
    // CONSENT
    // =======================================================

    user.consent =
      data?.consent === true ||
      data?.consent === 'true' ||
      data?.consent === '1' ||
      data?.consent === 1
        ? 1
        : 0;

    // =======================================================
    // PASSWORD
    // =======================================================

    user.password = await bcrypt.hash(password, 10);

    // =======================================================
    // STATUS
    // =======================================================

    // Always Pending during registration.
    // Admin approval is required.
    user.status = 'Pending';

    // Approval dates remain NULL until Admin approves.
    user.approved_at = null;
    user.expiry_date = null;

    // =======================================================
    // PHOTO
    // =======================================================

    // Stored only on the Matrimony record (never copied to Membership).
    user.photo = await this.uploadPhoto(photo);

    // =======================================================
    // SAVE MATRIMONIAL USER
    // =======================================================

    try {
      const savedUser = await this.userRepository.save(user);

      console.log('Matrimonial record saved:', savedUser.id);

      await this.activityLogsService.record({
        userId: activityContext?.userId ?? null,
        userName: activityContext?.userId
          ? activityContext.userName ?? null
          : `${savedUser.full_name || savedUser.email || 'Matrimony user'} (#${savedUser.id})`,
        action: 'registration',
        // Self-registration (no admin session) is a Matrimony user action.
        module: activityContext?.userId ? 'matrimony' : 'matrimony-user',
        description: activityContext?.userId
          ? `Matrimony profile ${savedUser.id} added by an administrator.`
          : `Registered a new Matrimony profile (#${savedUser.id}).`,
        ipAddress: activityContext?.ipAddress,
      });

      const registrationEmail = savedUser.email?.trim();
      const emailSent = registrationEmail
        ? await this.emailService.sendMatrimonySubmissionEmail({
            email: registrationEmail,
            name: savedUser.full_name || 'Member',
            memberId: savedUser.member_id,
            matrimonialId: savedUser.id,
          })
        : false;

      // A member registered on the website: tell the administration (phone
      // alert + email). Not when an admin added the profile themselves.
      if (!activityContext?.userId) {
        void this.notifyAdminsOfRegistration(savedUser);
      }

      console.log('Matrimonial registered successfully.');

      console.log('Status:', savedUser.status);

      // =====================================================
      // RETURN SUCCESS RESPONSE
      // =====================================================

      return {
        success: true,

        message: emailSent
          ? 'Matrimonial registration submitted. Confirmation email sent; waiting for admin approval.'
          : 'Matrimonial registration submitted. Waiting for admin approval; confirmation email could not be sent.',

        email_sent: emailSent,

        data: {
          id: savedUser.id,

          member_id: savedUser.member_id,

          member_source_id: savedUser.member_id,

          full_name: savedUser.full_name || null,

          name: savedUser.full_name || null,

          mobile: savedUser.mobile || null,

          email: savedUser.email || null,

          gender: savedUser.gender || null,

          occupation: savedUser.occupation || null,

          date_of_birth:
            savedUser.date_of_birth || null,

          photo: savedUser.photo || null,

          matrimonial_photo: savedUser.photo || null,

          father_occupation: savedUser.father_occupation || null,

          mother_occupation: savedUser.mother_occupation || null,

          status: savedUser.status,

          approved_at: savedUser.approved_at,

          expiry_date: savedUser.expiry_date,
        },
      };
    } catch (error) {
      // A concurrent registration with the same email hit the unique index.
      if ((error as { code?: string })?.code === 'ER_DUP_ENTRY') {
        return {
          success: false,
          canRegister: false,
          alreadyRegistered: true,
          message:
            'An account with this email address already exists. Please log in or reset your password.',
        };
      }

      console.error('========== MATRIMONIAL DATABASE ERROR ==========');

      console.error(error);

      console.error('================================================');

      throw error;
    }
  }

  // =========================================================
  // APPROVE MATRIMONIAL PROFILE
  // =========================================================

  async approve(id: number, activityContext?: ActivityLogContext) {
    console.log('========== APPROVE MATRIMONIAL PROFILE ==========');

    console.log('Matrimonial ID:', id);

    // =======================================================
    // FIND MATRIMONIAL USER
    // =======================================================

    const matrimonial = await this.userRepository.findOne({
      where: {
        id,
      },
    });

    if (!matrimonial) {
      throw new NotFoundException('Matrimonial member not found');
    }

    // =======================================================
    // ALREADY APPROVED
    // =======================================================

    // An expired registration is renewed only through an approved 180-day
    // extension; approving it again would restart the free period.
    if (String(matrimonial.status).toLowerCase() === 'expired') {
      throw new BadRequestException(
        'This registration has expired. Approve a 180-day extension under Matrimony → Registrations & Extensions to reactivate it.',
      );
    }

    if (String(matrimonial.status).toLowerCase() === 'approved') {
      return {
        success: false,

        alreadyApproved: true,

        message: 'This matrimonial profile is already approved.',

        data: {
          id: matrimonial.id,

          member_id: matrimonial.member_id,

          status: matrimonial.status,

          approved_at: matrimonial.approved_at,

          expiry_date: matrimonial.expiry_date,
        },
      };
    }

    // Approval is independent of Membership: no Membership record is
    // required or consulted.

    // =======================================================
    // APPROVAL DATE
    // =======================================================

    const approvedAt = new Date();

    // First approval only (re-activating an Inactive profile keeps its
    // approval date and is not announced again).
    const firstApproval = !matrimonial.approved_at;

    // =======================================================
    // EXPIRY DATE = 99 DAYS
    // =======================================================

    const expiryDate = new Date(approvedAt);

    expiryDate.setDate(expiryDate.getDate() + 99);

    // =======================================================
    // UPDATE STATUS + DATES
    // =======================================================

    matrimonial.status = 'Approved';

    matrimonial.approved_at = approvedAt;

    matrimonial.expiry_date = expiryDate;

    // =======================================================
    // SAVE APPROVAL
    // =======================================================

    const approvedUser = await this.userRepository.save(matrimonial);

    await this.activityLogsService.record({
      userId: activityContext?.userId,
      userName: activityContext?.userName,
      action: 'approval',
      module: 'matrimony',
      description: `Matrimony profile approved for ${approvedUser.full_name || `profile ${approvedUser.id}`}.`,
      ipAddress: activityContext?.ipAddress,
    });

    // Phone alert for members of the opposite gender (does not wait,
    // never fails the approval).
    if (firstApproval) {
      const female = this.normalizeGender(approvedUser.gender) === 'female';
      const firstName = (approvedUser.full_name || '').trim().split(/\s+/)[0] || 'A new member';
      const age = this.ageFrom(approvedUser.date_of_birth);
      const details = [age ? `${age} yrs` : '', approvedUser.location || ''].filter(Boolean).join(' · ');
      void this.pushService?.announceNewProfile(approvedUser, {
        title: female ? '💐 New bride profile' : '💐 New groom profile',
        body: `${firstName}${details ? ` (${details})` : ''} has just joined. Tap to see new profiles.`,
        url: '/search',
      });
    }

    console.log('Matrimonial profile approved:', approvedUser.id);

    console.log('Approved At:', approvedAt);

    console.log('Expiry Date:', expiryDate);

    // =======================================================
    // SEND APPROVAL EMAIL
    // =======================================================

    const registrationEmail = String(
      approvedUser.email || '',
    ).trim();

    let emailSent = false;

    if (registrationEmail) {
      console.log('========== SENDING APPROVAL EMAIL ==========');

      console.log('Email:', registrationEmail);

      console.log('Member ID:', approvedUser.member_id);

      console.log('Matrimonial ID:', approvedUser.id);

      try {
        const setPasswordUrl = approvedUser.password
          ? null
          : await this.createSetPasswordUrl(approvedUser);

        const suggestions = await this.findSuggestedProfiles(approvedUser);

        emailSent = await this.emailService.sendMatrimonyRegistrationEmail({
          email: registrationEmail,

          suggestions,

          setPasswordUrl,

          setPasswordLinkDays: MatrimonialUsersService.SET_PASSWORD_LINK_DAYS,

          name: approvedUser.full_name || 'Member',

          memberId: approvedUser.member_id,

          matrimonialId: approvedUser.id,

          registrationDate: approvedAt,

          expiryDate: expiryDate,
        });

        console.log('Approval email process completed.');
      } catch (emailError) {
        console.error('========== APPROVAL EMAIL ERROR ==========');

        console.error(emailError);

        console.error('==========================================');

        emailSent = false;
      }
    } else {
      console.log('Approval email not sent: member email is empty.');
    }

    // =======================================================
    // RETURN APPROVAL RESPONSE
    // =======================================================

    return {
      success: true,

      alreadyApproved: false,

      message: emailSent
        ? 'Matrimonial profile approved and email sent successfully.'
        : 'Matrimonial profile approved, but email was not sent.',

      data: {
        id: approvedUser.id,

        member_id: approvedUser.member_id,

        full_name: approvedUser.full_name || null,

        email: approvedUser.email || null,

        status: approvedUser.status,

        approved_at: approvedUser.approved_at,

        expiry_date: approvedUser.expiry_date,

        email_sent: emailSent,
      },
    };
  }

  // =========================================================
  // ACCESS HELPERS
  // =========================================================

  private static readonly ADMIN_ROLES = [
    'admin',
    'super_admin',
    'state_admin',
    'district_admin',
    'mandal_admin',
    'sangam_admin',
  ];

  /** True for a test (sandbox) profile. */
  private isTestProfile(profile?: { is_test?: unknown } | null) {
    return !!Number(profile?.is_test ?? 0);
  }

  /**
   * Who a viewer may see in search: test profiles see everyone (to check
   * the site with real data); real members never see test profiles.
   */
  private canSeeInSearch(
    viewer?: { is_test?: unknown } | null,
    candidate?: { is_test?: unknown; email?: string | null } | null,
  ) {
    // The hidden admin preview profiles (Male App / Female App) never show.
    if (
      String(candidate?.email || '')
        .toLowerCase()
        .endsWith('@preview.avms.invalid')
    ) {
      return false;
    }
    return this.isTestProfile(viewer) || !this.isTestProfile(candidate);
  }

  /** Test profiles only meet test profiles; real profiles only meet real ones. */
  private sameSandbox(
    a?: { is_test?: unknown } | null,
    b?: { is_test?: unknown } | null,
  ) {
    return this.isTestProfile(a) === this.isTestProfile(b);
  }

  private isAdmin(user?: { role?: string }) {
    return MatrimonialUsersService.ADMIN_ROLES.includes(
      String(user?.role || '').toLowerCase(),
    );
  }

  /** How many "Profiles You May Like" cards the approval email shows. */
  private static readonly SUGGESTION_LIMIT = 6;

  /**
   * Profiles to suggest in the approval email: the same set a member sees
   * in search (approved, not expired, opposite gender), closest in age
   * first, then most recently approved. Never throws: on any error
   * the email is sent without suggestions.
   */
  private async findSuggestedProfiles(
    profile: MatrimonialUser,
  ): Promise<SuggestedProfile[]> {
    try {
      const ownGender = this.normalizeGender(profile.gender);
      if (!ownGender) return [];
      const oppositeGender = ownGender === 'male' ? 'female' : 'male';
      const ownAge = this.ageFrom(profile.date_of_birth);

      const candidates = (await this.userRepository.find()).filter(
        (candidate) =>
          candidate.id !== profile.id &&
          String(candidate.status || '')
            .trim()
            .toLowerCase() === 'approved' &&
          !this.isPastExpiry(candidate) &&
          this.sameSandbox(candidate, profile) &&
          this.normalizeGender(candidate.gender) === oppositeGender,
      );

      const ageGap = (candidate: MatrimonialUser) => {
        const age = this.ageFrom(candidate.date_of_birth);
        return ownAge === null || age === null ? 99 : Math.abs(age - ownAge);
      };

      candidates.sort(
        (a, b) =>
          ageGap(a) - ageGap(b) ||
          new Date(b.approved_at || 0).getTime() -
            new Date(a.approved_at || 0).getTime(),
      );

      return candidates
        .slice(0, MatrimonialUsersService.SUGGESTION_LIMIT)
        .map((candidate) => {
          return {
            id: candidate.id,
            // First name only: emails can be forwarded.
            firstName:
              (candidate.full_name || '').trim().split(/\s+/)[0] || 'Member',
            age: this.ageFrom(candidate.date_of_birth),
            education: candidate.education || null,
            occupation: candidate.occupation || null,
            location: candidate.location || null,
          };
        });
    } catch (error) {
      this.logger.warn(
        `Could not load suggested profiles: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  private ageFrom(dateOfBirth?: string | null): number | null {
    if (!dateOfBirth) return null;
    const birth = new Date(dateOfBirth);
    if (Number.isNaN(birth.getTime())) return null;
    const now = new Date();
    let age = now.getFullYear() - birth.getFullYear();
    const monthGap = now.getMonth() - birth.getMonth();
    if (monthGap < 0 || (monthGap === 0 && now.getDate() < birth.getDate())) {
      age -= 1;
    }
    return age > 0 && age < 120 ? age : null;
  }

  private normalizeGender(gender?: string | null): 'male' | 'female' | undefined {
    const normalizedGender = gender?.trim().toLowerCase();
    if (normalizedGender === 'male' || normalizedGender === 'm') return 'male';
    if (normalizedGender === 'female' || normalizedGender === 'f') {
      return 'female';
    }
    return undefined;
  }

  /** Removes credentials and private contact details from a profile. */
  private toPublicProfile(matrimonial: MatrimonialUser) {
    const {
      email: _email,
      mobile: _mobile,
      password: _password,
      preference_phone: _preferencePhone,
      ...safeMatrimonial
    } = matrimonial;

    return {
      ...safeMatrimonial,
      name: matrimonial.full_name || null,
    };
  }

  // =========================================================
  // FIND ALL
  //
  // Admin: every Matrimony registration with all fields (except the
  // password hash), including contact details.
  //
  // Matrimony user: approved profiles of the opposite gender, without
  // contact details. Access requires a Matrimony login.
  // =========================================================

  async findAll(user?: {
    account_type?: string;
    matrimonial_id?: number;
    gender?: 'Male' | 'Female';
    member_id?: string;
    role?: string;
  }) {
    if (this.isAdmin(user)) {
      const matrimonialUsers = await this.userRepository.find({
        order: { created_at: 'DESC' },
      });

      return matrimonialUsers.map((matrimonial) => {
        const { password: _password, ...adminProfile } = matrimonial;
        return {
          ...adminProfile,
          name: matrimonial.full_name || null,
          registered_at: matrimonial.created_at,
        };
      });
    }

    const ownProfile = await this.getAuthenticatedProfile(user);
    this.assertActiveRegistration(ownProfile);
    const ownGender =
      this.normalizeGender(ownProfile.gender) ||
      this.normalizeGender(user?.gender);

    if (!ownGender) {
      throw new ForbiddenException(
        'Unable to determine your gender. Please update your matrimonial profile.',
      );
    }

    const oppositeGender = ownGender === 'male' ? 'female' : 'male';

    const matrimonialUsers = await this.userRepository.find({
      order: { created_at: 'DESC' },
    });

    return matrimonialUsers
      .filter(
        (matrimonial) =>
          matrimonial.id !== ownProfile.id &&
          String(matrimonial.status || '').trim().toLowerCase() ===
            'approved' &&
          !this.isPastExpiry(matrimonial) &&
          this.canSeeInSearch(ownProfile, matrimonial) &&
          this.normalizeGender(matrimonial.gender) === oppositeGender,
      )
      .map((matrimonial) => this.toPublicProfile(matrimonial));
  }

  // =========================================================
  // FIND ONE
  //
  // Full details (with contact details) are visible to the profile
  // owner, to admins and to profiles with an accepted interest request.
  // =========================================================

  async findOne(
    id: number | string,
    user?: {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
      role?: string;
    },
  ) {
    const profileId = Number(id);
    if (!Number.isSafeInteger(profileId) || profileId <= 0) {
      throw new NotFoundException('Matrimonial profile not found.');
    }

    const matrimonial = await this.userRepository.findOne({
      where: { id: profileId },
    });

    if (!matrimonial) {
      throw new NotFoundException('Matrimonial profile not found.');
    }

    const isAdmin = this.isAdmin(user);

    const authenticatedProfileId = Number(user?.matrimonial_id);
    const viewerProfileId =
      user?.account_type === 'matrimonial' &&
      Number.isSafeInteger(authenticatedProfileId) &&
      authenticatedProfileId > 0
        ? authenticatedProfileId
        : undefined;

    const isProfileOwner = viewerProfileId === matrimonial.id;

    const hasAcceptedRequest =
      !!viewerProfileId &&
      !isProfileOwner &&
      !!(await this.interestRequestRepository.findOne({
        where: [
          {
            sender_profile_id: viewerProfileId,
            recipient_profile_id: matrimonial.id,
            status: 'Accepted',
          },
          {
            sender_profile_id: matrimonial.id,
            recipient_profile_id: viewerProfileId,
            status: 'Accepted',
          },
        ],
      }));

    if (!isProfileOwner && !hasAcceptedRequest && !isAdmin) {
      throw new ForbiddenException(
        'This profile is available after the owner accepts your interest request.',
      );
    }

    if (viewerProfileId && !isProfileOwner && !isAdmin) {
      await this.recordProfileView(viewerProfileId, matrimonial.id);
    }

    return {
      ...this.toPublicProfile(matrimonial),
      email: matrimonial.email || null,
      mobile: matrimonial.mobile || null,
      ...(isAdmin
        ? {
            preference_phone: matrimonial.preference_phone || null,
            registered_at: matrimonial.created_at,
          }
        : {}),
    };
  }

  // =========================================================
  // UPDATE
  // =========================================================

  async updateOwnProfile(
    id: number,
    data: any,
    photo: Express.Multer.File | undefined,
    user: {
      account_type?: string;
      matrimonial_id?: number;
    },
    activityContext?: ActivityLogContext,
  ) {
    if (user.account_type !== 'matrimonial' || user.matrimonial_id !== id) {
      throw new ForbiddenException(
        'You can only edit your own matrimonial profile.',
      );
    }

    if (
      typeof data?.password === 'string' &&
      data.password.trim() !== '' &&
      data.password.trim().length < 6
    ) {
      throw new BadRequestException(
        'Password must contain at least 6 characters.',
      );
    }

    const result = await this.update(id, data, photo, activityContext, {
      skipAdminLog: true,
    });

    const changedFields = Object.keys(data ?? {}).filter(
      (key) => key !== 'password',
    );
    await this.logMatrimonyUserEvent(
      { id, full_name: (result as { data?: { full_name?: string | null } })?.data?.full_name ?? null },
      'profile_updated',
      [
        'Updated their own profile',
        changedFields.length ? `(${changedFields.slice(0, 12).join(', ')})` : '',
        photo ? 'and uploaded a new photo' : '',
        typeof data?.password === 'string' && data.password.trim() ? 'and changed the password' : '',
      ]
        .filter(Boolean)
        .join(' ') + '.',
      activityContext?.ipAddress,
    );

    return result;
  }

  async update(
    id: number,
    data: any,
    photo?: Express.Multer.File,
    activityContext?: ActivityLogContext,
    options?: { skipAdminLog?: boolean },
  ) {
    console.log('========== MATRIMONIAL UPDATE ==========');

    console.log('Matrimonial ID:', id);

    console.log('New photo:', photo?.filename || 'No new photo');

    // =======================================================
    // FIND MATRIMONIAL
    // =======================================================

    const matrimonial = await this.userRepository.findOne({
      where: {
        id,
      },
    });

    if (!matrimonial) {
      throw new NotFoundException('Matrimonial member not found');
    }

    // Fields that are mandatory at registration are never blanked by an
    // edit: an empty value (for example from a photo-only update, or a
    // form that does not show the field) keeps what is stored.
    const keepIfBlank = (value: unknown, current: string | null) =>
      (typeof value === 'string' ? value.trim() : '') || current;

    if (data?.full_name !== undefined) {
      matrimonial.full_name = keepIfBlank(
        data.full_name,
        matrimonial.full_name,
      );
    }
    if (data?.surname !== undefined) {
      matrimonial.surname = keepIfBlank(data.surname, matrimonial.surname);
    }
    if (data?.mobile !== undefined) {
      matrimonial.mobile = keepIfBlank(data.mobile, matrimonial.mobile);
    }
    // A blank email keeps the stored one (older profiles may have none),
    // so the account's sign-in email is never erased by an edit.
    const emailInput =
      typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
    if (emailInput) {
      const email = emailInput;
      if (!MatrimonialUsersService.EMAIL_PATTERN.test(email)) {
        throw new BadRequestException('Please enter a valid Email Address.');
      }
      const existing = await this.findByEmail(email);
      if (existing && existing.id !== matrimonial.id) {
        throw new ConflictException(
          'Another matrimonial account already uses this email address.',
        );
      }
      matrimonial.email = email;
    }
    if (data?.gender !== undefined) {
      matrimonial.gender = keepIfBlank(data.gender, matrimonial.gender);
    }
    if (data?.date_of_birth !== undefined) {
      matrimonial.date_of_birth = keepIfBlank(
        data.date_of_birth,
        matrimonial.date_of_birth,
      );
    }
    if (data?.occupation !== undefined) {
      matrimonial.occupation = String(data.occupation).trim() || null;
    }
    if (data?.gotram !== undefined) {
      matrimonial.gotram = String(data.gotram).trim() || null;
    }
    if (data?.location !== undefined) {
      matrimonial.location = String(data.location).trim() || null;
    }

    // =======================================================
    // PROFILE CATEGORY
    // =======================================================

    if (data?.profile_category !== undefined) {
      matrimonial.profile_category = data.profile_category;
    }

    // =======================================================
    // FATHER NAME
    // =======================================================

    // Required when registering, but an edit (including a photo-only
    // update) may leave it blank: the stored value is then kept.
    if (data?.father_name !== undefined) {
      const fatherName =
        typeof data.father_name === 'string' ? data.father_name.trim() : '';

      if (fatherName) {
        matrimonial.father_name = fatherName;
      }
    }

    // =======================================================
    // MOTHER NAME
    // =======================================================

    if (data?.mother_name !== undefined) {
      matrimonial.mother_name = data.mother_name;
    }

    // =======================================================
    // FATHER OCCUPATION
    // =======================================================

    if (data?.father_occupation !== undefined) {
      matrimonial.father_occupation = data.father_occupation
        ? String(data.father_occupation).trim()
        : null;
    }

    // =======================================================
    // MOTHER OCCUPATION
    // =======================================================

    if (data?.mother_occupation !== undefined) {
      matrimonial.mother_occupation = data.mother_occupation
        ? String(data.mother_occupation).trim()
        : null;
    }

    // =======================================================
    // GOTRAM
    // =======================================================

    if (data?.father_gotram !== undefined) {
      matrimonial.father_gotram = data.father_gotram;
    }

    if (data?.mother_gotram !== undefined) {
      matrimonial.mother_gotram = data.mother_gotram;
    }

    if (data?.grandmother_gotram !== undefined) {
      matrimonial.grandmother_gotram = data.grandmother_gotram;
    }

    // =======================================================
    // NAKSHATRAM
    // =======================================================

    if (data?.nakshatram !== undefined) {
      matrimonial.nakshatram = data.nakshatram;
    }

    // =======================================================
    // PADHAM
    // =======================================================

    if (data?.padham === '' || data?.padham === null) {
      matrimonial.padham = null;
    } else if (data?.padham !== undefined) {
      const padhamNumber = Number(data.padham);

      if (!Number.isNaN(padhamNumber)) {
        matrimonial.padham = padhamNumber;
      }
    }

    // =======================================================
    // RASI
    // =======================================================

    if (data?.rasi !== undefined) {
      matrimonial.rasi = data.rasi;
    }

    // =======================================================
    // COLOR
    // =======================================================

    if (data?.color !== undefined) {
      matrimonial.color = data.color;
    }

    // =======================================================
    // HEIGHT
    // =======================================================

    if (data?.height !== undefined) {
      matrimonial.height = data.height;
    }

    // =======================================================
    // EDUCATION
    // =======================================================

    if (data?.education !== undefined) {
      matrimonial.education = data.education;
    }

    // =======================================================
    // MARITAL STATUS
    // =======================================================

    if (data?.marital_status !== undefined) {
      matrimonial.marital_status = data.marital_status
        ? String(data.marital_status).trim()
        : null;

      const maritalStatus = String(data.marital_status || '').trim();

      if (
        maritalStatus !== 'Divorced' &&
        maritalStatus !== 'Awaiting Divorce'
      ) {
        matrimonial.number_of_children = 0;
        matrimonial.previous_marriage_conditions = null;
      }
    }

    // =======================================================
    // NUMBER OF CHILDREN
    // =======================================================

    if (data?.number_of_children !== undefined) {
      if (data.number_of_children === '' || data.number_of_children === null) {
        matrimonial.number_of_children = 0;
      } else {
        const children = Number(data.number_of_children);

        if (Number.isInteger(children) && children >= 0) {
          matrimonial.number_of_children = children;
        }
      }
    }

    // =======================================================
    // PREVIOUS MARRIAGE CONDITIONS
    // =======================================================

    if (data?.previous_marriage_conditions !== undefined) {
      const maritalStatus = String(
        data?.marital_status ?? matrimonial.marital_status ?? '',
      ).trim();

      matrimonial.previous_marriage_conditions =
        maritalStatus === 'Divorced' || maritalStatus === 'Awaiting Divorce'
          ? data.previous_marriage_conditions
            ? String(data.previous_marriage_conditions).trim()
            : null
          : null;
    }

    // =======================================================
    // PHYSICAL STATUS
    // =======================================================

    if (data?.physical_status !== undefined) {
      matrimonial.physical_status = data.physical_status
        ? String(data.physical_status).trim()
        : null;
    }

    // =======================================================
    // FAMILY STATUS
    // =======================================================

    if (data?.family_status !== undefined) {
      matrimonial.family_status = data.family_status
        ? String(data.family_status).trim()
        : null;
    }

    // =======================================================
    // ADDITIONAL DETAILS
    // =======================================================

    if (data?.additional_details !== undefined) {
      matrimonial.additional_details = data.additional_details
        ? String(data.additional_details).trim()
        : null;
    }

    // =======================================================
    // ANNUAL INCOME
    // =======================================================

    if (data?.annual_income !== undefined) {
      matrimonial.annual_income = data.annual_income;
    }

    // =======================================================
    // ADDRESS
    // =======================================================

    if (data?.address !== undefined) {
      matrimonial.address = data.address;
    }

    // =======================================================
    // FAMILY DETAILS
    // =======================================================

    if (data?.family_details !== undefined) {
      matrimonial.family_details = data.family_details;
    }

    // =======================================================
    // BROTHER DETAILS
    // =======================================================

    if (data?.brother_details !== undefined) {
      matrimonial.brother_details = data.brother_details;
    }

    // =======================================================
    // SISTER DETAILS
    // =======================================================

    if (data?.sister_details !== undefined) {
      matrimonial.sister_details = data.sister_details;
    }

    // =======================================================
    // PROPERTY DETAILS
    // =======================================================

    if (data?.property_details !== undefined) {
      matrimonial.property_details = data.property_details;
    }

    // =======================================================
    // PREFERRED REQUIREMENTS
    // =======================================================

    if (data?.preferred_requirements !== undefined) {
      matrimonial.preferred_requirements = data.preferred_requirements;
    }

    // =======================================================
    // AREA VOLUNTEER
    // =======================================================

    if (data?.preference_name !== undefined) {
      matrimonial.preference_name = data.preference_name
        ? String(data.preference_name).trim()
        : null;
    }

    if (data?.preference_phone !== undefined) {
      matrimonial.preference_phone = data.preference_phone
        ? String(data.preference_phone).trim()
        : null;
    }

    if (data?.preference_area !== undefined) {
      matrimonial.preference_area = data.preference_area
        ? String(data.preference_area).trim()
        : null;
    }

    // =======================================================
    // CONSENT
    // =======================================================

    if (data?.consent !== undefined) {
      matrimonial.consent =
        data.consent === true ||
        data.consent === 'true' ||
        data.consent === '1' ||
        data.consent === 1
          ? 1
          : 0;
    }

    // =======================================================
    // PASSWORD
    // =======================================================

    if (
      data?.password &&
      typeof data.password === 'string' &&
      data.password.trim() !== ''
    ) {
      matrimonial.password = await bcrypt.hash(data.password.trim(), 10);
    }

    // =======================================================
    // STATUS
    // =======================================================
    //
    // IMPORTANT:
    // Status is NOT changed through generic update.
    //
    // Admin approval must use approve().
    //
    // =======================================================

    // =======================================================
    // UPDATE PHOTO
    // =======================================================

    if (photo) {
      matrimonial.photo = await this.uploadPhoto(photo);
    }

    // =======================================================
    // SAVE MATRIMONIAL
    // =======================================================

    try {
      const updatedUser = await this.userRepository.save(matrimonial);
      const { password: _password, ...safeUpdatedUser } = updatedUser;

      console.log('Matrimonial member updated:', updatedUser.id);

      if (!options?.skipAdminLog) {
        await this.activityLogsService.record({
          userId: activityContext?.userId,
          userName: activityContext?.userName,
          action: 'update',
          module: 'matrimony',
          description: `Matrimony profile updated for ${updatedUser.full_name || `profile ${updatedUser.id}`}.`,
          ipAddress: activityContext?.ipAddress,
        });
      }

      return {
        success: true,

        message: 'Matrimonial member updated successfully',

        data: {
          ...safeUpdatedUser,
          name: updatedUser.full_name || null,
        },
      };
    } catch (error) {
      console.error('========== UPDATE DATABASE ERROR ==========');

      console.error(error);

      console.error('==========================================');

      throw this.friendlySaveError(error) ?? error;
    }
  }

  // =========================================================
  // ADMIN: SET ACCOUNT / VISIBILITY STATUS
  //
  // Approved  -> visible in search and can log in (uses approve()
  //              so the approval date, expiry and email are set)
  // Pending   -> waiting for review, hidden, cannot log in
  // Rejected  -> hidden, cannot log in
  // Inactive  -> hidden, cannot log in (account disabled)
  // =========================================================

  static readonly STATUSES = ['Pending', 'Approved', 'Rejected', 'Inactive'];

  async setStatus(
    id: number,
    status: string,
    activityContext?: ActivityLogContext,
  ) {
    const normalizedStatus = MatrimonialUsersService.STATUSES.find(
      (value) => value.toLowerCase() === String(status || '').trim().toLowerCase(),
    );

    if (!normalizedStatus) {
      throw new BadRequestException(
        `Status must be one of: ${MatrimonialUsersService.STATUSES.join(', ')}.`,
      );
    }

    if (normalizedStatus === 'Approved') {
      return this.approve(id, activityContext);
    }

    const matrimonial = await this.userRepository.findOne({ where: { id } });
    if (!matrimonial) {
      throw new NotFoundException('Matrimonial member not found');
    }

    matrimonial.status = normalizedStatus;
    if (normalizedStatus === 'Pending' || normalizedStatus === 'Rejected') {
      matrimonial.approved_at = null;
      matrimonial.expiry_date = null;
    }

    const saved = await this.userRepository.save(matrimonial);

    await this.activityLogsService.record({
      userId: activityContext?.userId,
      userName: activityContext?.userName,
      action: 'update',
      module: 'matrimony',
      description: `Matrimony profile status set to ${normalizedStatus} for ${saved.full_name || `profile ${saved.id}`}.`,
      ipAddress: activityContext?.ipAddress,
    });

    return {
      success: true,
      message: `Matrimonial profile status changed to ${normalizedStatus}.`,
      data: {
        id: saved.id,
        status: saved.status,
        approved_at: saved.approved_at,
        expiry_date: saved.expiry_date,
      },
    };
  }

  // =========================================================
  // TEST PROFILE (sandbox) on / off
  // =========================================================

  async setTestProfile(
    id: number,
    isTest: boolean,
    activityContext?: ActivityLogContext,
  ) {
    const matrimonial = await this.userRepository.findOne({ where: { id } });
    if (!matrimonial) {
      throw new NotFoundException('Matrimonial member not found');
    }

    matrimonial.is_test = !!isTest;
    const saved = await this.userRepository.save(matrimonial);

    await this.activityLogsService.record({
      userId: activityContext?.userId,
      userName: activityContext?.userName,
      action: 'update',
      module: 'matrimony',
      description: `${saved.full_name || `Profile ${saved.id}`} marked as ${saved.is_test ? 'a test profile' : 'a real profile'}.`,
      ipAddress: activityContext?.ipAddress,
    });

    return {
      success: true,
      message: saved.is_test
        ? 'Marked as a test profile. Real members will not see it.'
        : 'Marked as a real profile. Members can see it again.',
      data: { id: saved.id, is_test: saved.is_test },
    };
  }

  // =========================================================
  // DELETE
  // =========================================================

  async remove(id: number, activityContext?: ActivityLogContext) {
    const member = await this.userRepository.findOne({
      where: {
        id,
      },
    });

    if (!member) {
      throw new NotFoundException(`Matrimonial member with ID ${id} not found`);
    }

    await this.userRepository.remove(member);

    await this.activityLogsService.record({
      userId: activityContext?.userId,
      userName: activityContext?.userName,
      action: 'delete',
      module: 'matrimony',
      description: `Matrimony profile deleted for ${member.full_name || `profile ${member.id}`}.`,
      ipAddress: activityContext?.ipAddress,
    });

    return {
      message: 'Matrimonial profile deleted successfully',

      id,
    };
  }
}
