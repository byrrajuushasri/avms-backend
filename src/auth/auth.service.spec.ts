import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { MembershipRegister } from '../membership-register/entities/membership-register.entity';
import { MatrimonialUser } from '../matrimonial-users/entities/matrimonial-user.entity';
import { PasswordResetToken } from './password-reset-token.entity';
import { EmailService } from '../email/email.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { AuthService } from './auth.service';

jest.mock('bcrypt', () => ({ compare: jest.fn() }));

// Google's ID token check, controlled per test.
const verifyIdToken = jest.fn();
jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken })),
}));
const googleTicket = (payload: Record<string, unknown>) => ({
  getPayload: () => payload,
});
const comparePassword = jest.mocked(
  bcrypt.compare as (data: string, encrypted: string) => Promise<boolean>,
);

describe('AuthService standalone matrimonial accounts', () => {
  const profile: Partial<MatrimonialUser> = {
    id: 17,
    member_id: null,
    full_name: 'Test Person',
    email: 'test@example.com',
    mobile: '+919876543210',
    gender: 'Female',
    photo: '/uploads/matrimonial/profile.jpg',
    password: 'hashed-password',
    status: 'Approved',
  };

  const createService = () => {
    const memberRepository = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    const matrimonialRepository = {
      findOne: jest.fn().mockResolvedValue(profile),
    };
    const jwtService = {
      signAsync: jest.fn().mockResolvedValue('signed-token'),
    };
    const activityLogsService = {
      record: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AuthService(
      memberRepository as unknown as Repository<MembershipRegister>,
      matrimonialRepository as unknown as Repository<MatrimonialUser>,
      {} as Repository<PasswordResetToken>,
      jwtService as unknown as JwtService,
      {} as EmailService,
      activityLogsService as unknown as ActivityLogsService,
    );

    return {
      service,
      memberRepository,
      matrimonialRepository,
      jwtService,
      activityLogsService,
    };
  };

  afterEach(() => {
    comparePassword.mockReset();
  });

  it('authenticates an approved standalone profile by email', async () => {
    comparePassword.mockResolvedValue(true);
    const { service, memberRepository, jwtService } = createService();

    const result = await service.login('TEST@example.com', 'password');

    expect(result.access_token).toBe('signed-token');
    expect(result.user).toMatchObject({
      id: 17,
      member_id: null,
      account_type: 'matrimonial',
      matrimonial_id: 17,
      full_name: 'Test Person',
    });
    expect(
      (result.user as { matrimonial_profile?: object }).matrimonial_profile,
    ).not.toHaveProperty('password');
    expect(memberRepository.findOne).toHaveBeenCalledTimes(1);
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 17,
        account_type: 'matrimonial',
        matrimonial_id: 17,
      }),
    );
  });

  it('does not allow a pending standalone profile to sign in', async () => {
    comparePassword.mockResolvedValue(true);
    const { service, matrimonialRepository } = createService();
    matrimonialRepository.findOne.mockResolvedValue({
      ...profile,
      status: 'Pending',
    });

    await expect(service.login('test@example.com', 'password')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('returns a standalone profile from the current-user endpoint', async () => {
    const { service, memberRepository } = createService();

    const currentProfile = await service.getProfile(17, 'matrimonial', 17);

    expect(currentProfile).toMatchObject({
      id: 17,
      member_id: null,
      account_type: 'matrimonial',
      matrimonial_id: 17,
      full_name: 'Test Person',
    });
    expect(memberRepository.findOne).not.toHaveBeenCalled();
  });

  it('Matrimony login uses only the Matrimony table', async () => {
    comparePassword.mockResolvedValue(true);
    const { service, memberRepository, jwtService } = createService();

    const result = await service.matrimonyLogin('test@example.com', 'password');

    expect(result.user).toMatchObject({
      id: 17,
      account_type: 'matrimonial',
      member_id: null,
    });
    expect(memberRepository.findOne).not.toHaveBeenCalled();
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ member_id: null, account_type: 'matrimonial' }),
    );
  });

  it('Matrimony login ignores a Membership account with the same email', async () => {
    comparePassword.mockResolvedValue(true);
    const { service, memberRepository } = createService();
    memberRepository.findOne.mockResolvedValue({
      id: 99,
      member_id: 'AVMS0001',
      email: 'test@example.com',
      password: 'member-hash',
    });

    const result = await service.matrimonyLogin('test@example.com', 'password');

    expect(result.user.matrimonial_id).toBe(17);
    expect(comparePassword).toHaveBeenCalledWith('password', 'hashed-password');
    expect(memberRepository.findOne).not.toHaveBeenCalled();
  });

  it.each([
    ['marked Expired', { status: 'Expired' }],
    ['approved but past its expiry date', { expiry_date: new Date(Date.now() - 2 * 86_400_000) }],
  ])('blocks a registration that is %s and offers an extension', async (_label, override) => {
    comparePassword.mockResolvedValue(true);
    const { service, matrimonialRepository, jwtService } = createService();
    matrimonialRepository.findOne.mockResolvedValue({ ...profile, ...override });

    const attempt = service.matrimonyLogin('test@example.com', 'password');

    await expect(attempt).rejects.toThrow(ForbiddenException);
    await expect(
      service.matrimonyLogin('test@example.com', 'password').catch((e: ForbiddenException) => e.getResponse()),
    ).resolves.toMatchObject({ code: 'REGISTRATION_EXPIRED' });
    expect(jwtService.signAsync).not.toHaveBeenCalled();
  });

  it('still signs in an approved registration that has days left', async () => {
    comparePassword.mockResolvedValue(true);
    const { service, matrimonialRepository } = createService();
    matrimonialRepository.findOne.mockResolvedValue({ ...profile, expiry_date: new Date(Date.now() + 5 * 86_400_000) });

    await expect(service.matrimonyLogin('test@example.com', 'password')).resolves.toHaveProperty('access_token');
  });

  it('rejects an incorrect Matrimony password', async () => {
    comparePassword.mockResolvedValue(false);
    const { service } = createService();

    await expect(
      service.matrimonyLogin('test@example.com', 'wrong'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('records Matrimony logins and failed attempts in the audit log', async () => {
    comparePassword.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { service, activityLogsService } = createService();

    await service.matrimonyLogin('test@example.com', 'password', '10.0.0.1');
    await expect(
      service.matrimonyLogin('test@example.com', 'wrong', '10.0.0.2'),
    ).rejects.toThrow(UnauthorizedException);

    expect(activityLogsService.record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        action: 'login',
        module: 'matrimony-user',
        userId: null,
        userName: 'Test Person (#17)',
        ipAddress: '10.0.0.1',
      }),
    );
    expect(activityLogsService.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ action: 'login_failed', module: 'matrimony-user' }),
    );
  });

  it('still signs in when the audit log cannot be written', async () => {
    comparePassword.mockResolvedValue(true);
    const { service, activityLogsService } = createService();
    activityLogsService.record.mockRejectedValue(new Error('db down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      service.matrimonyLogin('test@example.com', 'password'),
    ).resolves.toMatchObject({ access_token: 'signed-token' });
    warn.mockRestore();
  });

  it('rejects an unknown Matrimony email', async () => {
    const { service, matrimonialRepository } = createService();
    matrimonialRepository.findOne.mockResolvedValue(null);

    await expect(
      service.matrimonyLogin('nobody@example.com', 'password'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it.each(['Rejected', 'Inactive'])(
    'does not allow a %s profile to sign in',
    async (status) => {
      comparePassword.mockResolvedValue(true);
      const { service, matrimonialRepository } = createService();
      matrimonialRepository.findOne.mockResolvedValue({ ...profile, status });

      await expect(
        service.matrimonyLogin('test@example.com', 'password'),
      ).rejects.toThrow(ForbiddenException);
    },
  );

  it('password reset does not look up Membership records', async () => {
    const { service, memberRepository, matrimonialRepository } = createService();
    matrimonialRepository.findOne.mockResolvedValue(null);

    await expect(
      service.requestPasswordReset('member-only@example.com'),
    ).rejects.toThrow(NotFoundException);
    expect(memberRepository.findOne).not.toHaveBeenCalled();
  });

  describe('Sign in with Google', () => {
    const savedClientId = process.env.GOOGLE_CLIENT_ID;
    beforeEach(() => {
      process.env.GOOGLE_CLIENT_ID = 'client-id.apps.googleusercontent.com';
      verifyIdToken.mockReset();
    });
    afterAll(() => {
      process.env.GOOGLE_CLIENT_ID = savedClientId;
    });

    it('signs in the profile registered with the verified Google email', async () => {
      verifyIdToken.mockResolvedValue(
        googleTicket({ email: 'TEST@example.com', email_verified: true }),
      );
      const { service, matrimonialRepository } = createService();

      const result = await service.googleLogin('google-id-token');

      expect(verifyIdToken).toHaveBeenCalledWith({
        idToken: 'google-id-token',
        audience: 'client-id.apps.googleusercontent.com',
      });
      expect(result.access_token).toBe('signed-token');
      expect(result.user).toMatchObject({ id: 17, account_type: 'matrimonial' });
      expect(JSON.stringify(matrimonialRepository.findOne.mock.calls)).toContain(
        'test@example.com',
      );
    });

    it('applies the usual status checks (pending cannot sign in)', async () => {
      verifyIdToken.mockResolvedValue(
        googleTicket({ email: 'test@example.com', email_verified: true }),
      );
      const { service, matrimonialRepository } = createService();
      matrimonialRepository.findOne.mockResolvedValue({ ...profile, status: 'Pending' });

      await expect(service.googleLogin('google-id-token')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('rejects a Google email with no Matrimony registration', async () => {
      verifyIdToken.mockResolvedValue(
        googleTicket({ email: 'someone@gmail.com', email_verified: true }),
      );
      const { service, matrimonialRepository } = createService();
      matrimonialRepository.findOne.mockResolvedValue(null);

      await expect(service.googleLogin('google-id-token')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('rejects an unverified email or an invalid token', async () => {
      const { service } = createService();
      verifyIdToken.mockResolvedValue(
        googleTicket({ email: 'test@example.com', email_verified: false }),
      );
      await expect(service.googleLogin('google-id-token')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      verifyIdToken.mockRejectedValue(new Error('Wrong recipient'));
      await expect(service.googleLogin('google-id-token')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('is switched off without GOOGLE_CLIENT_ID', async () => {
      delete process.env.GOOGLE_CLIENT_ID;
      const { service } = createService();
      await expect(service.googleLogin('google-id-token')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(verifyIdToken).not.toHaveBeenCalled();
    });
  });
});
