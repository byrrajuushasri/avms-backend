import { ForbiddenException } from '@nestjs/common';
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
const comparePassword = jest.mocked(bcrypt.compare);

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
    const service = new AuthService(
      memberRepository as unknown as Repository<MembershipRegister>,
      matrimonialRepository as unknown as Repository<MatrimonialUser>,
      {} as Repository<PasswordResetToken>,
      jwtService as unknown as JwtService,
      {} as EmailService,
      {} as ActivityLogsService,
    );

    return { service, memberRepository, matrimonialRepository, jwtService };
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
    expect(result.user.matrimonial_profile).not.toHaveProperty('password');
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
});
