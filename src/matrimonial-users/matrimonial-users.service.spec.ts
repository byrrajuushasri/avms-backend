import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { EmailService } from '../email/email.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { MembershipRegister } from '../membership-register/entities/membership-register.entity';
import { MatrimonialInterestRequest } from './entities/matrimonial-interest-request.entity';
import { MatrimonialUser } from './entities/matrimonial-user.entity';
import { MatrimonialUsersService } from './matrimonial-users.service';

describe('MatrimonialUsersService.findAll', () => {
  const createService = (
    members: Array<{
      member_id: string;
      gender: string;
      mobile?: string;
      email?: string;
      full_name?: string;
    }> = [],
  ) => {
    const profiles = [
      {
        id: 1,
        member_id: 'male-member',
        password: 'hashed-password',
        preference_phone: '9000000001',
        created_at: new Date(),
      },
      {
        id: 2,
        member_id: 'female-member',
        password: 'hashed-password',
        preference_phone: '9000000002',
        created_at: new Date(),
      },
    ];
    const userRepository = {
      find: jest.fn().mockResolvedValue(profiles),
      findOne: jest.fn(),
    };
    const memberRepository = {
      findOne: jest.fn(({ where }: { where: { member_id: string } }) =>
        Promise.resolve(
          members.find((member) => member.member_id === where.member_id) ??
            null,
        ),
      ),
    };
    const interestRequestRepository = {
      create: jest.fn((request) => request),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      save: jest.fn(),
      createQueryBuilder: jest.fn(),
    };
    const emailService = {
      sendInterestRequestAcceptedEmail: jest.fn().mockResolvedValue(true),
      sendMatrimonyRequestReminderEmail: jest.fn().mockResolvedValue(true),
    };
    const service = new MatrimonialUsersService(
      userRepository as unknown as Repository<MatrimonialUser>,
      memberRepository as unknown as Repository<MembershipRegister>,
      interestRequestRepository as unknown as Repository<MatrimonialInterestRequest>,
      emailService as unknown as EmailService,
      {} as ActivityLogsService,
    );

    return {
      service,
      userRepository,
      memberRepository,
      interestRequestRepository,
      emailService,
    };
  };

  it.each([
    ['female', 'female-member', 'Male'],
    ['male', 'male-member', 'Female'],
  ])(
    'filters %s members to opposite-gender profiles',
    async (_description, memberId, expectedGender) => {
      const { service } = createService([
        { member_id: 'female-member', gender: 'Female' },
        { member_id: 'male-member', gender: 'Male' },
      ]);

      const result = await service.findAll({
        account_type: 'member',
        member_id: memberId,
      });

      expect(result).toHaveLength(1);
      expect(result[0].gender).toBe(expectedGender);
    },
  );

  it('does not return all profiles when the caller gender cannot be resolved', async () => {
    const { service, userRepository, memberRepository } = createService();

    await expect(service.findAll({ account_type: 'member' })).rejects.toThrow(
      ForbiddenException,
    );
    expect(userRepository.find).not.toHaveBeenCalled();
  });

  it('filters using gender from the login token', async () => {
    const { service } = createService([
      { member_id: 'female-member', gender: 'Female' },
      { member_id: 'male-member', gender: 'Male' },
    ]);

    const result = await service.findAll({ gender: 'Female' });

    expect(result).toHaveLength(1);
    expect(result[0].gender).toBe('Male');
  });

  it('does not expose contact details or private credentials', async () => {
    const { service } = createService([
      {
        member_id: 'female-member',
        gender: 'Female',
        mobile: '9876543210',
        email: 'private@example.com',
      },
      {
        member_id: 'male-member',
        gender: 'Male',
        mobile: '9876543211',
        email: 'owner@example.com',
      },
    ]);

    const profiles = await service.findAll({ gender: 'Female' });

    expect(profiles[0]).not.toHaveProperty('mobile');
    expect(profiles[0]).not.toHaveProperty('email');
    expect(profiles[0]).not.toHaveProperty('password');
    expect(profiles[0]).not.toHaveProperty('preference_phone');
  });

  it('includes phone numbers for both genders in admin listings only', async () => {
    const { service } = createService([
      {
        member_id: 'female-member',
        gender: 'Female',
        mobile: '9876543210',
      },
      {
        member_id: 'male-member',
        gender: 'Male',
        mobile: '9876543211',
      },
    ]);

    const profiles = await service.findAll({
      gender: 'Female',
      role: 'super_admin',
    });

    expect(profiles).toHaveLength(2);
    expect(profiles.map((profile) => profile.mobile)).toEqual([
      '9876543211',
      '9876543210',
    ]);
    expect(profiles[0]).not.toHaveProperty('email');
  });

  it('lets admins list profiles even when their account has no gender', async () => {
    const { service } = createService([
      { member_id: 'female-member', gender: 'Female' },
      { member_id: 'male-member', gender: 'Male' },
    ]);

    const profiles = await service.findAll({ role: 'super_admin' });

    expect(profiles).toHaveLength(2);
  });

  it('does not expose credentials or volunteer contact for a single profile', async () => {
    const { service, userRepository } = createService([
      {
        member_id: 'male-member',
        gender: 'Male',
        mobile: '9876543211',
        email: 'private@example.com',
      },
    ]);
    userRepository.findOne.mockResolvedValue({
      id: 1,
      member_id: 'male-member',
      password: 'hashed-password',
      preference_phone: '9000000001',
    });

    const profile = await service.findOne(1, {
      account_type: 'matrimonial',
      matrimonial_id: 1,
    });

    expect(profile).not.toHaveProperty('password');
    expect(profile).not.toHaveProperty('preference_phone');
  });

  it('exposes contact details to the profile owner', async () => {
    const { service, userRepository, memberRepository } = createService();
    userRepository.findOne.mockResolvedValue({
      id: 2,
      member_id: 'female-member',
      password: 'hashed-password',
    });
    memberRepository.findOne.mockResolvedValue({
      member_id: 'female-member',
      mobile: '9876543210',
      email: 'profile@example.com',
    });

    const profile = await service.findOne(2, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(profile).toMatchObject({
      email: 'profile@example.com',
      mobile: '9876543210',
    });
  });

  it('returns edited matrimonial personal fields ahead of linked member values', async () => {
    const { service, userRepository, memberRepository } = createService();
    userRepository.findOne.mockResolvedValue({
      id: 2,
      member_id: 'female-member',
      full_name: 'Edited Name',
      surname: 'Edited Surname',
      mobile: '9000000000',
      email: 'edited@example.com',
      gender: 'Female',
      occupation: 'Designer',
      date_of_birth: '1997-04-12',
      gotram: 'Kasyapa',
      location: 'Hyderabad',
      preference_phone: '9000012345',
    });
    memberRepository.findOne.mockResolvedValue({
      member_id: 'female-member',
      full_name: 'Original Name',
      mobile: '9888888888',
      email: 'original@example.com',
      gender: 'Female',
      occupation: 'Teacher',
      date_of_birth: '1990-01-01',
    } as MembershipRegister);

    const profile = await service.findOne(2, { role: 'super_admin' });

    expect(profile).toMatchObject({
      full_name: 'Edited Name',
      surname: 'Edited Surname',
      mobile: '9000000000',
      email: 'edited@example.com',
      gender: 'Female',
      occupation: 'Designer',
      date_of_birth: '1997-04-12',
      gotram: 'Kasyapa',
      location: 'Hyderabad',
      preference_phone: '9000012345',
    });
  });

  it('exposes contact details to an accepted connection only', async () => {
    const {
      service,
      userRepository,
      memberRepository,
      interestRequestRepository,
    } = createService();
    userRepository.findOne.mockResolvedValue({
      id: 2,
      member_id: 'female-member',
      password: 'hashed-password',
    });
    memberRepository.findOne.mockResolvedValue({
      member_id: 'female-member',
      mobile: '9876543210',
      email: 'profile@example.com',
    });
    interestRequestRepository.findOne.mockResolvedValue({
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Accepted',
    });

    const profile = await service.findOne(2, {
      account_type: 'matrimonial',
      matrimonial_id: 1,
    });

    expect(profile).toMatchObject({
      email: 'profile@example.com',
      mobile: '9876543210',
    });
  });

  it('finds a profile by member ID', async () => {
    const { service, userRepository } = createService([
      { member_id: 'male-member', gender: 'Male' },
    ]);
    userRepository.findOne.mockImplementation(
      async ({ where }: { where: { id?: number; member_id?: string } }) =>
        where.member_id === 'male-member'
          ? {
              id: 1,
              member_id: 'male-member',
              password: 'hashed-password',
              preference_phone: '9000000001',
            }
          : null,
    );

    const profile = await service.findOne('male-member', {
      member_id: 'male-member',
    });

    expect(userRepository.findOne).toHaveBeenCalledWith({
      where: { member_id: 'male-member' },
    });
    expect(profile?.id).toBe(1);
    expect(profile).not.toHaveProperty('password');
    expect(profile).not.toHaveProperty('preference_phone');
  });

  it('creates a pending request from the authenticated profile', async () => {
    const { service, userRepository, interestRequestRepository } =
      createService();
    userRepository.findOne.mockImplementation(
      async ({ where }: { where: { id?: number } }) =>
        where.id === 1 ? { id: 1, member_id: 'male-member' } : { id: 2 },
    );
    interestRequestRepository.findOne.mockResolvedValue(null);
    interestRequestRepository.save.mockImplementation(async (request) => ({
      id: 25,
      ...request,
    }));

    const result = await service.sendInterestRequest(2, {
      account_type: 'matrimonial',
      matrimonial_id: 1,
    });

    expect(interestRequestRepository.create).toHaveBeenCalledWith({
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
    });
    expect(result.request).toMatchObject({
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
    });
  });

  it('allows only the recipient to accept a request and returns the sender profile', async () => {
    const {
      service,
      userRepository,
      interestRequestRepository,
      emailService,
    } = createService([
      {
        member_id: 'male-member',
        gender: 'Male',
        email: 'requester@example.com',
        full_name: 'Requester',
      },
      {
        member_id: 'female-member',
        gender: 'Female',
        full_name: 'Recipient',
      },
    ]);
    const request = {
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
      created_at: new Date(),
    };
    userRepository.findOne.mockImplementation(
      async ({ where }: { where: { id?: number } }) =>
        where.id === 2
          ? { id: 2, member_id: 'female-member' }
          : { id: 1, member_id: 'male-member', password: 'secret' },
    );
    interestRequestRepository.findOne.mockResolvedValue(request);
    interestRequestRepository.save.mockImplementation(async (saved) => saved);

    const result = await service.acceptInterestRequest(25, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(request.status).toBe('Accepted');
    expect(interestRequestRepository.save).toHaveBeenCalledWith(request);
    expect(result.profile).toMatchObject({ id: 1 });
    expect(result.profile).not.toHaveProperty('password');
    expect(result).toMatchObject({
      email_sent: true,
      message:
        'Interest request accepted. The requester has been notified by email.',
    });
    expect(emailService.sendInterestRequestAcceptedEmail).toHaveBeenCalledWith({
      email: 'requester@example.com',
      name: 'Requester',
      acceptedByName: 'Recipient',
    });
  });

  it('keeps acceptance successful when the notification email fails', async () => {
    const { service, userRepository, interestRequestRepository, emailService } =
      createService([
        {
          member_id: 'male-member',
          gender: 'Male',
          email: 'requester@example.com',
          full_name: 'Requester',
        },
        { member_id: 'female-member', gender: 'Female', full_name: 'Recipient' },
      ]);
    emailService.sendInterestRequestAcceptedEmail.mockResolvedValue(false);
    const request = {
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
      created_at: new Date(),
    };
    userRepository.findOne.mockImplementation(
      async ({ where }: { where: { id?: number } }) =>
        where.id === 2
          ? { id: 2, member_id: 'female-member' }
          : { id: 1, member_id: 'male-member', password: 'secret' },
    );
    interestRequestRepository.findOne.mockResolvedValue(request);
    interestRequestRepository.save.mockImplementation(async (saved) => saved);

    const result = await service.acceptInterestRequest(25, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(request.status).toBe('Accepted');
    expect(result).toMatchObject({
      email_sent: false,
      message:
        'Interest request accepted, but the requester could not be notified by email.',
    });
  });

  it('does not resend an email when an already accepted request is retried', async () => {
    const { service, userRepository, interestRequestRepository, emailService } =
      createService();
    const request = {
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Accepted',
      created_at: new Date(),
    };
    userRepository.findOne.mockImplementation(
      async ({ where }: { where: { id?: number } }) =>
        where.id === 2 ? { id: 2, member_id: 'female-member' } : { id: 1 },
    );
    interestRequestRepository.findOne.mockResolvedValue(request);
    interestRequestRepository.save.mockImplementation(async (saved) => saved);

    const result = await service.acceptInterestRequest(25, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(result.email_sent).toBeNull();
    expect(emailService.sendInterestRequestAcceptedEmail).not.toHaveBeenCalled();
  });

  it('returns incoming request totals and the pending count', async () => {
    const { service, userRepository, interestRequestRepository } =
      createService();
    userRepository.findOne.mockImplementation(
      async ({ where }: { where: { id?: number } }) =>
        where.id === 1 ? { id: 1 } : { id: 2 },
    );
    interestRequestRepository.find.mockResolvedValue([
      {
        id: 25,
        sender_profile_id: 1,
        recipient_profile_id: 2,
        status: 'Pending',
        created_at: new Date(),
      },
      {
        id: 26,
        sender_profile_id: 3,
        recipient_profile_id: 2,
        status: 'Accepted',
        created_at: new Date(),
      },
    ]);
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ id: 1 } as MatrimonialUser);

    const result = await service.getReceivedRequests({
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(result.counts).toEqual({
      likes: 2,
      requests: 1,
      accepted: 1,
    });
    expect(result.requests).toHaveLength(2);
    expect(result.requests[0].profile).toMatchObject({ id: 1 });
  });

  it('returns sent and received request totals for each profile', async () => {
    const { service, interestRequestRepository } = createService();
    const createCountQuery = (
      rows: Array<{
        profile_id: number;
        request_count: string;
        accepted_count: string;
      }>,
    ) => ({
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    });

    interestRequestRepository.createQueryBuilder
      .mockReturnValueOnce(
        createCountQuery([
          { profile_id: 1, request_count: '3', accepted_count: '1' },
          { profile_id: 2, request_count: '1', accepted_count: '0' },
        ]),
      )
      .mockReturnValueOnce(
        createCountQuery([
          { profile_id: 1, request_count: '2', accepted_count: '1' },
          { profile_id: 3, request_count: '4', accepted_count: '3' },
        ]),
      );

    const result = await service.getAdminRequestCounts();

    expect(result).toEqual([
      {
        profile_id: 1,
        requests_sent: 3,
        requests_sent_accepted: 1,
        requests_received: 2,
        requests_received_accepted: 1,
      },
      {
        profile_id: 2,
        requests_sent: 1,
        requests_sent_accepted: 0,
        requests_received: 0,
        requests_received_accepted: 0,
      },
      {
        profile_id: 3,
        requests_sent: 0,
        requests_sent_accepted: 0,
        requests_received: 4,
        requests_received_accepted: 3,
      },
    ]);
  });

  it('emails the profile owner using current sent and received request totals', async () => {
    const { service, userRepository, interestRequestRepository, emailService } =
      createService([
        {
          member_id: 'male-member',
          gender: 'Male',
          email: 'member@example.com',
          full_name: 'Member Name',
        },
      ]);
    userRepository.findOne.mockResolvedValue({
      id: 1,
      member_id: 'male-member',
    });
    const createCountQuery = (
      rows: Array<{
        profile_id: number;
        request_count: string;
        accepted_count: string;
      }>,
    ) => ({
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    });
    interestRequestRepository.createQueryBuilder
      .mockReturnValueOnce(
        createCountQuery([
          { profile_id: 1, request_count: '4', accepted_count: '2' },
        ]),
      )
      .mockReturnValueOnce(
        createCountQuery([
          { profile_id: 1, request_count: '3', accepted_count: '1' },
        ]),
      );

    await expect(service.sendRequestReminder(1)).resolves.toEqual({
      email_sent: true,
      message: 'Matrimony profile reminder email sent successfully.',
    });
    expect(emailService.sendMatrimonyRequestReminderEmail).toHaveBeenCalledWith(
      {
        email: 'member@example.com',
        name: 'Member Name',
        requestsSent: 4,
        requestsSentAccepted: 2,
        requestsReceived: 3,
        requestsReceivedAccepted: 1,
      },
    );
  });

  it('does not send a reminder when the profile has no member email', async () => {
    const { service, userRepository, interestRequestRepository, emailService } =
      createService();
    userRepository.findOne.mockResolvedValue({
      id: 1,
      member_id: 'male-member',
    });

    await expect(service.sendRequestReminder(1)).rejects.toThrow(
      BadRequestException,
    );
    expect(interestRequestRepository.createQueryBuilder).not.toHaveBeenCalled();
    expect(emailService.sendMatrimonyRequestReminderEmail).not.toHaveBeenCalled();
  });

  it('returns not found when a reminder targets an unknown profile', async () => {
    const { service, userRepository, emailService } = createService();
    userRepository.findOne.mockResolvedValue(null);

    await expect(service.sendRequestReminder(999)).rejects.toThrow(
      NotFoundException,
    );
    expect(emailService.sendMatrimonyRequestReminderEmail).not.toHaveBeenCalled();
  });

  it('prevents a non-recipient from accepting an interest request', async () => {
    const { service, userRepository, interestRequestRepository } =
      createService();
    userRepository.findOne.mockResolvedValue({ id: 3 });
    interestRequestRepository.findOne.mockResolvedValue({
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
    });

    await expect(
      service.acceptInterestRequest(25, {
        account_type: 'matrimonial',
        matrimonial_id: 3,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(interestRequestRepository.save).not.toHaveBeenCalled();
  });
});

describe('MatrimonialUsersService.register', () => {
  const createRegistrationService = () => {
    const userRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn(async (user: MatrimonialUser) => ({
        ...user,
        id: 17,
      })),
    };
    const memberRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn(),
    };
    const emailService = {
      sendMatrimonySubmissionEmail: jest.fn().mockResolvedValue(true),
    };
    const activityLogsService = {
      record: jest.fn().mockResolvedValue(undefined),
    };
    const service = new MatrimonialUsersService(
      userRepository as unknown as Repository<MatrimonialUser>,
      memberRepository as unknown as Repository<MembershipRegister>,
      {} as Repository<MatrimonialInterestRequest>,
      emailService as unknown as EmailService,
      activityLogsService as unknown as ActivityLogsService,
    );

    return {
      service,
      userRepository,
      memberRepository,
      emailService,
      activityLogsService,
    };
  };

  const standaloneDetails = {
    full_name: 'Test Person',
    surname: 'Test',
    mobile: '+919876543210',
    email: ' TEST@example.com ',
    gender: 'Female',
    date_of_birth: '1998-06-15',
    occupation: 'Engineer',
    gotram: 'Bharadwaja',
    location: 'Hyderabad',
    father_name: 'Parent Name',
    marital_status: 'Never Married',
    password: 'strong-pass',
  };
  const photo = { filename: 'profile.jpg' } as Express.Multer.File;

  it('registers a standalone profile without membership verification', async () => {
    const {
      service,
      userRepository,
      memberRepository,
      emailService,
    } = createRegistrationService();

    const result = await service.register(standaloneDetails, photo);

    expect(result).toMatchObject({
      success: true,
      data: {
        id: 17,
        member_id: null,
        full_name: 'Test Person',
        email: 'test@example.com',
        gender: 'Female',
      },
    });
    expect(memberRepository.findOne).not.toHaveBeenCalled();
    expect(userRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        member_id: null,
        full_name: 'Test Person',
        email: 'test@example.com',
        photo: '/uploads/matrimonial/profile.jpg',
      }),
    );
    expect(emailService.sendMatrimonySubmissionEmail).toHaveBeenCalledWith({
      email: 'test@example.com',
      name: 'Test Person',
      memberId: null,
      matrimonialId: 17,
    });
  });

  it('rejects duplicate standalone email or mobile registrations', async () => {
    const { service, userRepository } = createRegistrationService();
    userRepository.findOne.mockResolvedValue({
      id: 2,
      member_id: null,
      full_name: 'Existing Profile',
    } as MatrimonialUser);

    const result = await service.register(standaloneDetails, photo);

    expect(result).toMatchObject({
      success: false,
      alreadyRegistered: true,
    });
    expect(userRepository.save).not.toHaveBeenCalled();
  });
});
