import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Raw, Repository } from 'typeorm';
import { createHash, randomBytes } from 'crypto';

import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { OAuth2Client } from 'google-auth-library';

import { MembershipRegister } from '../membership-register/entities/membership-register.entity';
import { MatrimonialUser } from '../matrimonial-users/entities/matrimonial-user.entity';
import { daysRemaining } from '../matrimony-registrations/validity';
import { PasswordResetToken } from './password-reset-token.entity';
import { EmailService } from '../email/email.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(MembershipRegister)
    private readonly memberRepository: Repository<MembershipRegister>,

    @InjectRepository(MatrimonialUser)
    private readonly matrimonialRepository: Repository<MatrimonialUser>,

    @InjectRepository(PasswordResetToken)
    private readonly passwordResetTokenRepository: Repository<PasswordResetToken>,

    private readonly jwtService: JwtService,
    private readonly emailService: EmailService,
    private readonly activityLogsService: ActivityLogsService,
  ) {}

  // =========================================================
  // MATRIMONY ACCOUNT LOOKUPS (matrimonial table only)
  // =========================================================

  /** Case-insensitive email match on the Matrimony table. */
  private findMatrimonialByEmail(email: string) {
    return this.matrimonialRepository.findOne({
      where: {
        email: Raw((column) => `LOWER(TRIM(${column})) = :email`, {
          email: email.trim().toLowerCase(),
        }),
      },
    });
  }

  /**
   * Matrimony accounts sign in with their email. Older profiles were also
   * allowed to use their mobile number, so that is still accepted.
   */
  private async findMatrimonialByLogin(login: string) {
    const normalizedLogin = login.trim();
    if (normalizedLogin.includes('@')) {
      return this.findMatrimonialByEmail(normalizedLogin);
    }
    return this.matrimonialRepository.findOne({
      where: { mobile: normalizedLogin },
    });
  }

  private toSafeMatrimonialUser(profile: MatrimonialUser) {
    const { password: _password, ...safeProfile } = profile;

    return {
      id: profile.id,
      member_id: null,
      full_name: profile.full_name,
      email: profile.email,
      mobile: profile.mobile,
      role: 'user',
      account_type: 'matrimonial',
      matrimonial_id: profile.id,
      gender: profile.gender,
      matrimonial_status: profile.status,
      photo: profile.photo,
      matrimonial_profile: safeProfile,
    };
  }

  // =========================================================
  // MATRIMONY LOGIN
  // POST /auth/matrimony/login
  //
  // Authenticates against the Matrimony table only. Membership
  // credentials and Membership IDs are never used here.
  // =========================================================

  /**
   * Audit log entry for something a Matrimony user did. Logging must never
   * break the user's request, so failures are only written to the console.
   */
  private async logMatrimonyUserEvent(
    profile: { id: number; full_name?: string | null; email?: string | null } | null,
    action: string,
    description: string,
    ipAddress?: string | null,
  ) {
    try {
      await this.activityLogsService.record({
        userId: null,
        userName: profile
          ? `${profile.full_name || profile.email || 'Matrimony user'} (#${profile.id})`
          : null,
        action,
        module: 'matrimony-user',
        description,
        ipAddress: ipAddress ?? null,
      });
    } catch (error) {
      console.warn(
        'Could not record Matrimony audit log:',
        error instanceof Error ? error.message : error,
      );
    }
  }

  async matrimonyLogin(
    login: string,
    password: string,
    ipAddress?: string | null,
  ) {
    if (!login?.trim() || !password) {
      throw new BadRequestException('Email and password are required');
    }

    const profile = await this.findMatrimonialByLogin(login);

    if (!profile?.password) {
      await this.logMatrimonyUserEvent(
        profile,
        'login_failed',
        profile
          ? 'Login failed: no password has been set for this account.'
          : `Login failed: no Matrimony account for "${login.trim().slice(0, 100)}".`,
        ipAddress,
      );
      // Profiles registered without a password set it from the link in
      // their approval email (or "Forgot password"). Only approved
      // profiles are told so; others get the generic message.
      const status = String(profile?.status || '');
      const approved = status.trim().toLowerCase() === 'approved';
      throw new UnauthorizedException(
        profile && approved
          ? 'Your password has not been set yet. Use the "Set your password" link in your approval email, or choose "Forgot password".'
          : 'Invalid email or password',
      );
    }

    const passwordValid = await bcrypt.compare(password, profile.password);
    if (!passwordValid) {
      await this.logMatrimonyUserEvent(
        profile,
        'login_failed',
        'Login failed: incorrect password.',
        ipAddress,
      );
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.completeMatrimonyLogin(profile, ipAddress, 'Matrimony user logged in.');
  }

  /**
   * "Sign in with Google": the member's Google account must use the same
   * email as their Matrimony registration. Google proves the email; the
   * usual status checks (pending, expired...) then apply. Needs
   * GOOGLE_CLIENT_ID (the public OAuth client ID, no secret).
   */
  async googleLogin(credential: string, ipAddress?: string | null) {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    if (!clientId) {
      throw new BadRequestException('Sign in with Google is not available right now.');
    }
    if (!credential || typeof credential !== 'string') {
      throw new BadRequestException('Google sign-in failed. Please try again.');
    }

    let email = '';
    try {
      const ticket = await new OAuth2Client(clientId).verifyIdToken({
        idToken: credential,
        audience: clientId,
      });
      const payload = ticket.getPayload();
      if (payload?.email && payload.email_verified) {
        email = payload.email.trim().toLowerCase();
      }
    } catch {
      // Invalid, expired or foreign token.
    }
    if (!email) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }

    const profile = await this.findMatrimonialByEmail(email);
    if (!profile) {
      await this.logMatrimonyUserEvent(
        null,
        'login_failed',
        `Google login failed: no Matrimony account for "${email.slice(0, 100)}".`,
        ipAddress,
      );
      throw new NotFoundException(
        `No Matrimony registration was found for ${email}. Log in with your registered email and password, or register first.`,
      );
    }

    return this.completeMatrimonyLogin(profile, ipAddress, 'Matrimony user logged in with Google.');
  }

  /**
   * Admin app "Switch to male / female profile": a member login for the
   * approved TEST profile of that gender, so the super admin sees the app
   * as a groom or a bride would. Real members' accounts are never opened;
   * test profiles can view real profiles but cannot contact them.
   */
  async adminViewAs(
    admin:
      | { id?: number | string; email?: string | null; role?: string }
      | undefined,
    gender: string,
    ipAddress?: string | null,
  ) {
    const wanted = String(gender || '')
      .trim()
      .toLowerCase();
    if (wanted !== 'male' && wanted !== 'female') {
      throw new BadRequestException('Choose male or female.');
    }

    // An approved test profile of that gender, or the hidden preview profile
    // made here the first time. Test profiles see real members in search,
    // but members never see them and invitations never cross between them.
    const profile =
      (await this.matrimonialRepository
        .createQueryBuilder('m')
        .where('m.is_test = 1')
        .andWhere('LOWER(TRIM(m.gender)) = :gender', { gender: wanted })
        .andWhere("LOWER(TRIM(m.status)) = 'approved'")
        .orderBy('m.id', 'ASC')
        .getOne()) ?? (await this.createAdminPreviewProfile(wanted));

    const access_token = await this.jwtService.signAsync({
      sub: profile.id,
      id: profile.id,
      member_id: null,
      email: profile.email,
      role: 'user',
      account_type: 'matrimonial',
      matrimonial_id: profile.id,
      gender: profile.gender,
      view_as_admin: admin?.id ?? null,
    });

    await this.logMatrimonyUserEvent(
      profile,
      'admin_view_as',
      `Super admin ${admin?.email || `#${admin?.id ?? '?'}`} opened the app as this ${wanted} test profile.`,
      ipAddress,
    );

    return {
      message: 'Switched profile',
      access_token,
      token_type: 'Bearer',
      expires_in: '1d',
      user: this.toSafeMatrimonialUser(profile),
    };
  }

  /**
   * Hidden sandbox profile for "Male App / Female App" in the admin app.
   * No password and an unusable email, so nobody can log in to it directly;
   * the admin lists leave out the @preview.avms.invalid address.
   */
  private async createAdminPreviewProfile(gender: 'male' | 'female') {
    const now = new Date();
    const expiry = new Date(now);
    expiry.setFullYear(expiry.getFullYear() + 20);
    const label = gender === 'male' ? 'Male' : 'Female';
    return this.matrimonialRepository.save(
      this.matrimonialRepository.create({
        full_name: `Admin Preview (${label})`,
        surname: null,
        email: `admin-preview-${gender}@preview.avms.invalid`,
        gender: label,
        father_name: 'Admin Preview',
        password: null,
        status: 'Approved',
        approved_at: now,
        expiry_date: expiry,
        consent: 1,
        is_test: true,
      }),
    );
  }

  /** Status checks and the login token (password and Google login). */
  private async completeMatrimonyLogin(
    profile: MatrimonialUser,
    ipAddress: string | null | undefined,
    loginMessage: string,
  ) {
    let status = String(profile.status || 'Pending').trim().toLowerCase();
    // An approved registration whose validity has ended is expired even if
    // the daily job has not marked it yet.
    if (
      status === 'approved' &&
      profile.expiry_date &&
      daysRemaining(profile.expiry_date) <= 0
    ) {
      status = 'expired';
    }
    if (status !== 'approved') {
      await this.logMatrimonyUserEvent(
        profile,
        'login_blocked',
        `Login blocked: profile status is ${status}.`,
        ipAddress,
      );
    }
    if (status === 'rejected') {
      throw new ForbiddenException(
        'Your matrimonial profile was not approved. Please contact the administrator.',
      );
    }
    if (status === 'expired') {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'REGISTRATION_EXPIRED',
        message:
          'Your free registration has expired. Your profile is kept safely. You can request a 180-day extension with a three-digit volunteer contribution.',
      });
    }
    if (status === 'inactive') {
      throw new ForbiddenException(
        'Your matrimonial account is inactive. Please contact the administrator.',
      );
    }
    if (status !== 'approved') {
      throw new ForbiddenException(
        'Your matrimonial profile is awaiting administrator approval. We will email you when it is approved.',
      );
    }

    const access_token = await this.jwtService.signAsync({
      sub: profile.id,
      id: profile.id,
      member_id: null,
      email: profile.email,
      role: 'user',
      account_type: 'matrimonial',
      matrimonial_id: profile.id,
      gender: profile.gender,
    });

    await this.logMatrimonyUserEvent(profile, 'login', loginMessage, ipAddress);

    return {
      message: 'Login successful',
      access_token,
      token_type: 'Bearer',
      expires_in: '1d',
      user: this.toSafeMatrimonialUser(profile),
    };
  }

  async requestPasswordReset(email: string, ipAddress?: string | null) {
    const normalizedEmail = email?.trim().toLowerCase();
    if (!normalizedEmail) {
      throw new BadRequestException('Email is required');
    }

    const genericResponse = {
      message:
        'If an account exists for this email, password reset instructions will be sent.',
    };

    // Password reset is for Matrimony accounts only and uses the email stored
    // on the Matrimony record. Membership records are never consulted.
    const matrimonialProfile =
      await this.findMatrimonialByEmail(normalizedEmail);

    if (!matrimonialProfile) {
      throw new NotFoundException(
        'No Matrimony account was found for this email.',
      );
    }

    const accountType = 'matrimonial';
    // Reset tokens for matrimony accounts are keyed by the profile id so they
    // work for profiles that have no membership (member_id is null).
    const tokenAccountKey = `MAT-${matrimonialProfile.id}`;
    const resetToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(resetToken).digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 60 * 1000);

    await this.passwordResetTokenRepository.update(
      { member_id: tokenAccountKey, used_at: IsNull() },
      { used_at: now },
    );
    await this.passwordResetTokenRepository.save(
      this.passwordResetTokenRepository.create({
        token_hash: tokenHash,
        member_id: tokenAccountKey,
        account_type: accountType,
        expires_at: expiresAt,
        used_at: null,
      }),
    );

    const frontendUrl =
      process.env.FRONTEND_URL || 'https://www.aaryavysyamahasabha.com';
    const resetUrl = new URL('/reset-password', frontendUrl);
    resetUrl.searchParams.set('token', resetToken);

    const emailSent = await this.emailService.sendPasswordResetEmail({
      email: matrimonialProfile.email || normalizedEmail,
      name: matrimonialProfile.full_name || 'Member',
      resetUrl: resetUrl.toString(),
    });

    await this.logMatrimonyUserEvent(
      matrimonialProfile,
      'password_reset_requested',
      emailSent
        ? 'Requested a password reset email.'
        : 'Requested a password reset email, but the email could not be sent.',
      ipAddress,
    );

    if (!emailSent) {
      await this.passwordResetTokenRepository.update(
        { token_hash: tokenHash, used_at: IsNull() },
        { used_at: new Date() },
      );
      return genericResponse;
    }

    return genericResponse;
  }

  async resetPassword(
    token: string,
    password: string,
    ipAddress?: string | null,
  ) {
    if (!token || !password) {
      throw new BadRequestException('Reset token and new password are required');
    }
    if (password.length < 6) {
      throw new BadRequestException(
        'Password must contain at least 6 characters',
      );
    }

    const tokenHash = createHash('sha256').update(token).digest('hex');
    const now = new Date();
    const hashedPassword = await bcrypt.hash(password, 12);

    let resetProfile: MatrimonialUser | null = null;

    await this.passwordResetTokenRepository.manager.transaction(
      async (manager) => {
        const resetTokenRepository = manager.getRepository(PasswordResetToken);
        const resetRecord = await resetTokenRepository.findOne({
          where: { token_hash: tokenHash, used_at: IsNull() },
          lock: { mode: 'pessimistic_write' },
        });

        if (!resetRecord || resetRecord.expires_at.getTime() <= now.getTime()) {
          throw new BadRequestException(
            'The password reset link is invalid or expired. Request a new link.',
          );
        }

        if (resetRecord.account_type === 'matrimonial') {
          const profileRepository = manager.getRepository(MatrimonialUser);
          // New tokens use "MAT-<profile id>"; older tokens used member_id.
          const profile = resetRecord.member_id.startsWith('MAT-')
            ? await profileRepository.findOne({
                where: { id: Number(resetRecord.member_id.slice(4)) },
              })
            : await profileRepository.findOne({
                where: { member_id: resetRecord.member_id },
              });
          if (!profile) {
            throw new BadRequestException(
              'The account for this reset link could not be found.',
            );
          }
          profile.password = hashedPassword;
          await profileRepository.save(profile);
          resetProfile = profile;
        } else {
          const memberRepository = manager.getRepository(MembershipRegister);
          const member = await memberRepository.findOne({
            where: { member_id: resetRecord.member_id },
          });
          if (!member) {
            throw new BadRequestException(
              'The account for this reset link could not be found.',
            );
          }
          member.password = hashedPassword;
          await memberRepository.save(member);
        }

        resetRecord.used_at = now;
        await resetTokenRepository.save(resetRecord);
      },
    );

    if (resetProfile) {
      await this.logMatrimonyUserEvent(
        resetProfile,
        'password_reset',
        'Password changed using an email reset link.',
        ipAddress,
      );
    }

    return { message: 'Password updated successfully. You can now log in.' };
  }

  // =========================================================
  // LOGIN
  // =========================================================

  async login(login: string, password: string, ipAddress?: string | null) {
    if (!login || !password) {
      throw new BadRequestException('Email/Mobile and password are required');
    }

    const normalizedLogin = login.trim();

    // Membership / admin login. Login can be done using email OR mobile.
    const member = await this.memberRepository.findOne({
      where: [
        { email: normalizedLogin.toLowerCase() },
        { mobile: normalizedLogin },
      ],
    });

    if (!member) {
      // Backward compatibility for older website builds that still post
      // Matrimony credentials here. This authenticates against the Matrimony
      // table only; it never uses Membership data.
      return this.matrimonyLogin(normalizedLogin, password, ipAddress);
    }

    // Member does not have password yet
    if (!member.password) {
      throw new UnauthorizedException(
        'Password has not been created for this account. Please contact administrator.',
      );
    }

    // Compare password with bcrypt hash
    const passwordValid = await bcrypt.compare(password, member.password);

    if (!passwordValid) {
      throw new UnauthorizedException('Invalid email/mobile or password');
    }

    // =======================================================
    // JWT PAYLOAD
    // =======================================================

    const payload = {
      sub: member.id,

      id: member.id,

      member_id: member.member_id,

      email: member.email,

      role: member.role || 'user',

      gender: member.gender,

      district: member.district,

      mandal: member.mandal,

      sangham: member.sangham,
    };

    const access_token = await this.jwtService.signAsync(payload);

    if (
      [
        'admin',
        'super_admin',
        'state_admin',
        'district_admin',
        'mandal_admin',
        'sangam_admin',
      ].includes(member.role)
    ) {
      await this.activityLogsService.record({
        userId: member.id,
        userName: member.full_name,
        action: 'login',
        module: 'auth',
        description: 'Admin logged in successfully.',
        ipAddress,
      });
    }

    // Never return password
    return {
      message: 'Login successful',

      access_token,

      token_type: 'Bearer',

      expires_in: '1d',

      user: {
        id: member.id,

        member_id: member.member_id,

        full_name: member.full_name,

        email: member.email,

        mobile: member.mobile,

        gender: member.gender,

        role: member.role || 'user',

        district: member.district,

        mandal: member.mandal,

        sangham: member.sangham,

        photo: member.photo,

        account_type: 'member',
      },
    };
  }

  // =========================================================
  // CREATE / UPDATE MEMBER PASSWORD
  // SUPER ADMIN USES THIS
  // =========================================================

  async createPassword(memberId: number, password: string) {
    if (!password || password.length < 6) {
      throw new BadRequestException(
        'Password must contain at least 6 characters',
      );
    }

    const member = await this.memberRepository.findOne({
      where: {
        id: memberId,
      },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    member.password = hashedPassword;

    await this.memberRepository.save(member);

    return {
      message: 'Password created successfully',
      member_id: member.member_id,
    };
  }

  // =========================================================
  // FIRST SUPER ADMIN PASSWORD BOOTSTRAP
  // TEMPORARY
  // =========================================================

  async bootstrapPassword(memberId: number, password: string) {
    if (!password || password.length < 6) {
      throw new BadRequestException(
        'Password must contain at least 6 characters',
      );
    }

    const member = await this.memberRepository.findOne({
      where: {
        id: memberId,
      },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    // Only allow this for super_admin
    if (member.role !== 'super_admin') {
      throw new UnauthorizedException(
        'Only Super Admin account can use bootstrap password setup',
      );
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    member.password = hashedPassword;

    await this.memberRepository.save(member);

    return {
      message: 'Super Admin password created successfully',
      member_id: member.member_id,
      role: member.role,
    };
  }
  // =========================================================
  // CHANGE MEMBER ROLE
  // SUPER ADMIN USES THIS
  // =========================================================

  async updateRole(memberId: number, role: string) {
    const allowedRoles = [
      'super_admin',
      'state_admin',
      'district_admin',
      'mandal_admin',
      'sangam_admin',
      'user',
    ];

    if (!allowedRoles.includes(role)) {
      throw new BadRequestException('Invalid role');
    }

    const member = await this.memberRepository.findOne({
      where: {
        id: memberId,
      },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    member.role = role;

    await this.memberRepository.save(member);

    return {
      message: 'Role updated successfully',

      member: {
        id: member.id,

        member_id: member.member_id,

        full_name: member.full_name,

        role: member.role,

        district: member.district,

        mandal: member.mandal,

        sangham: member.sangham,
      },
    };
  }

  // =========================================================
  // GET CURRENT USER
  // =========================================================

  async getProfile(
    userId: number,
    accountType = 'member',
    matrimonialId?: number,
  ) {
    if (accountType === 'matrimonial' && matrimonialId) {
      const matrimonialProfile = await this.matrimonialRepository.findOne({
        where: { id: matrimonialId },
      });

      if (!matrimonialProfile) {
        throw new UnauthorizedException('Matrimonial profile not found');
      }

      // Matrimony accounts are independent of Membership: only the
      // Matrimony record is returned.
      return this.toSafeMatrimonialUser(matrimonialProfile);
    }

    const member = await this.memberRepository.findOne({
      where: {
        id: userId,
      },
    });

    if (!member) {
      throw new UnauthorizedException('User not found');
    }

    const profile = {
      id: member.id,

      member_id: member.member_id,

      full_name: member.full_name,

      email: member.email,

      mobile: member.mobile,

      gender: member.gender,

      role: member.role || 'user',

      district: member.district,

      mandal: member.mandal,

      sangham: member.sangham,

      photo: member.photo,
    };

    return {
      ...profile,
      account_type: 'member',
    };
  }

  // =========================================================
  // CHANGE OWN PASSWORD
  // LOGGED-IN USER
  // =========================================================

  async changeMyPassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
    accountType = 'member',
    matrimonialId?: number,
  ) {
    if (!currentPassword || !newPassword) {
      throw new BadRequestException(
        'Current password and new password are required',
      );
    }

    if (newPassword.length < 6) {
      throw new BadRequestException(
        'New password must contain at least 6 characters',
      );
    }

    const account =
      accountType === 'matrimonial' && matrimonialId
        ? await this.matrimonialRepository.findOne({
            where: {
              id: matrimonialId,
            },
          })
        : await this.memberRepository.findOne({
            where: {
              id: userId,
            },
          });

    if (!account) {
      throw new NotFoundException('User not found');
    }

    if (!account.password) {
      throw new BadRequestException(
        'Password has not been created for this account',
      );
    }

    // Verify current password
    const passwordValid = await bcrypt.compare(
      currentPassword,
      account.password,
    );

    if (!passwordValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    // Prevent using same password
    const samePassword = await bcrypt.compare(newPassword, account.password);

    if (samePassword) {
      throw new BadRequestException(
        'New password must be different from current password',
      );
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 12);

    if (accountType === 'matrimonial' && matrimonialId) {
      await this.matrimonialRepository.update(
        { id: matrimonialId },
        { password: hashedPassword },
      );
    } else {
      await this.memberRepository.update(
        { id: userId },
        { password: hashedPassword },
      );
    }

    return {
      message: 'Password updated successfully',
    };
  }
}
