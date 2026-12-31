import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { EmailService } from '../email/email.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { StorageService } from '../storage/storage.service';
import { MatrimonialInterestRequest } from './entities/matrimonial-interest-request.entity';
import { MatrimonialProfileView } from './entities/matrimonial-profile-view.entity';
import { MatrimonialUser } from './entities/matrimonial-user.entity';
import { MatrimonialUsersService } from './matrimonial-users.service';

type ProfileFixture = Partial<MatrimonialUser> & { id: number };

const maleProfile: ProfileFixture = {
  id: 1,
  member_id: null,
  full_name: 'Male Person',
  gender: 'Male',
  email: 'male@example.com',
  mobile: '9876543211',
  status: 'Approved',
  password: 'hashed-password',
  preference_phone: '9000000001',
  created_at: new Date('2026-01-02'),
};

const femaleProfile: ProfileFixture = {
  id: 2,
  member_id: null,
  full_name: 'Female Person',
  gender: 'Female',
  email: 'female@example.com',
  mobile: '9876543210',
  status: 'Approved',
  password: 'hashed-password',
  preference_phone: '9000000002',
  created_at: new Date('2026-01-01'),
};

const createService = (
  fixtures: ProfileFixture[] = [maleProfile, femaleProfile],
) => {
  // Copy fixtures so a test that updates a profile cannot affect another.
  const profiles = fixtures.map((profile) => ({ ...profile }));
  const userRepository = {
    find: jest.fn().mockResolvedValue(profiles),
    findOne: jest.fn(({ where }: { where: { id?: number } }) =>
      Promise.resolve(profiles.find((profile) => profile.id === where?.id) ?? null),
    ),
    save: jest.fn(async (profile: MatrimonialUser) => profile),
    remove: jest.fn(),
    manager: {
      getRepository: jest.fn(() => passwordTokenRepository),
    },
  };
  const passwordTokenRepository = {
    update: jest.fn().mockResolvedValue(undefined),
    create: jest.fn((value: unknown) => value),
    save: jest.fn(async (value: unknown) => value),
  };
  const interestRequestRepository = {
    create: jest.fn((request) => request),
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const emailService = {
    sendInterestRequestAcceptedEmail: jest.fn().mockResolvedValue(true),
    sendMatrimonyRequestReminderEmail: jest.fn().mockResolvedValue(true),
    sendMatrimonySubmissionEmail: jest.fn().mockResolvedValue(true),
    sendMatrimonyRegistrationEmail: jest.fn().mockResolvedValue(true),
    sendAdminNewRegistrationEmail: jest.fn().mockResolvedValue(1),
  };
  const activityLogsService = {
    record: jest.fn().mockResolvedValue(undefined),
  };
  const storageService = {
    uploadImage: jest
      .fn()
      .mockResolvedValue({ key: 'matrimonial/0b1c2d3e-uuid.jpg' }),
  };
  const profileViewRepository = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((value: unknown) => value),
    save: jest.fn().mockResolvedValue(undefined),
  };
  const service = new MatrimonialUsersService(
    userRepository as unknown as Repository<MatrimonialUser>,
    interestRequestRepository as unknown as Repository<MatrimonialInterestRequest>,
    emailService as unknown as EmailService,
    activityLogsService as unknown as ActivityLogsService,
    storageService as unknown as StorageService,
    profileViewRepository as unknown as Repository<MatrimonialProfileView>,
  );

  return {
    service,
    userRepository,
    passwordTokenRepository,
    interestRequestRepository,
    emailService,
    activityLogsService,
    storageService,
    profileViewRepository,
  };
};

const createCountQuery = (
  rows: Array<{ profile_id: number; request_count: string; accepted_count: string }>,
) => ({
  select: jest.fn().mockReturnThis(),
  addSelect: jest.fn().mockReturnThis(),
  setParameter: jest.fn().mockReturnThis(),
  groupBy: jest.fn().mockReturnThis(),
  getRawMany: jest.fn().mockResolvedValue(rows),
});

describe('MatrimonialUsersService.findAll', () => {
  it.each([
    ['female', 2, 'Male'],
    ['male', 1, 'Female'],
  ])(
    'shows a %s Matrimony user only opposite-gender profiles',
    async (_description, matrimonialId, expectedGender) => {
      const { service } = createService();

      const result = await service.findAll({
        account_type: 'matrimonial',
        matrimonial_id: matrimonialId,
      });

      expect(result).toHaveLength(1);
      expect(result[0].gender).toBe(expectedGender);
    },
  );

  it('requires a Matrimony login (Membership IDs are not accepted)', async () => {
    const { service, userRepository } = createService();

    await expect(
      service.findAll({ account_type: 'member', member_id: 'AVMS0001' }),
    ).rejects.toThrow(ForbiddenException);
    expect(userRepository.find).not.toHaveBeenCalled();
  });

  it('hides profiles that are not approved', async () => {
    const { service } = createService([
      maleProfile,
      { ...femaleProfile, status: 'Pending' },
      { ...femaleProfile, id: 3, status: 'Rejected' },
      { ...femaleProfile, id: 4, status: 'Approved' },
    ]);

    const result = await service.findAll({
      account_type: 'matrimonial',
      matrimonial_id: 1,
    });

    expect(result.map((profile) => profile.id)).toEqual([4]);
  });

  it('does not expose contact details or private credentials', async () => {
    const { service } = createService();

    const profiles = await service.findAll({
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(profiles[0]).not.toHaveProperty('mobile');
    expect(profiles[0]).not.toHaveProperty('email');
    expect(profiles[0]).not.toHaveProperty('password');
    expect(profiles[0]).not.toHaveProperty('preference_phone');
  });

  it('gives admins every registration with contact details but no password', async () => {
    const { service } = createService([
      maleProfile,
      { ...femaleProfile, status: 'Pending' },
    ]);

    const profiles = (await service.findAll({ role: 'super_admin' })) as Array<
      Partial<MatrimonialUser>
    >;

    expect(profiles).toHaveLength(2);
    expect(profiles.map((profile) => profile.mobile)).toEqual([
      '9876543211',
      '9876543210',
    ]);
    expect(profiles.map((profile) => profile.email)).toEqual([
      'male@example.com',
      'female@example.com',
    ]);
    expect(profiles[1]).toMatchObject({ status: 'Pending' });
    profiles.forEach((profile) => {
      expect(profile).not.toHaveProperty('password');
      expect(profile).toHaveProperty('registered_at');
    });
  });
});

describe('MatrimonialUsersService.findOne', () => {
  it('returns not found for a non-numeric id', async () => {
    const { service } = createService();

    await expect(service.findOne('AVMS0001', { role: 'super_admin' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('denies access to an unauthenticated caller', async () => {
    const { service } = createService();

    await expect(service.findOne(2, undefined)).rejects.toThrow(ForbiddenException);
  });

  it('does not expose credentials or volunteer contact to the owner', async () => {
    const { service } = createService();

    const profile = await service.findOne(1, {
      account_type: 'matrimonial',
      matrimonial_id: 1,
    });

    expect(profile).not.toHaveProperty('password');
    expect(profile).not.toHaveProperty('preference_phone');
    expect(profile).toMatchObject({
      email: 'male@example.com',
      mobile: '9876543211',
    });
  });

  it('gives admins the full record including the volunteer phone', async () => {
    const { service } = createService();

    const profile = await service.findOne(2, { role: 'super_admin' });

    expect(profile).toMatchObject({
      full_name: 'Female Person',
      email: 'female@example.com',
      mobile: '9876543210',
      preference_phone: '9000000002',
    });
    expect(profile).not.toHaveProperty('password');
  });

  it('exposes contact details to an accepted connection only', async () => {
    const { service, interestRequestRepository } = createService();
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
      email: 'female@example.com',
      mobile: '9876543210',
    });
  });

  it('blocks a Matrimony user without an accepted request', async () => {
    const { service } = createService();

    await expect(
      service.findOne(2, { account_type: 'matrimonial', matrimonial_id: 1 }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('records a profile view for an accepted connection', async () => {
    const { service, interestRequestRepository, profileViewRepository } =
      createService();
    interestRequestRepository.findOne.mockResolvedValue({
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Accepted',
    });

    await service.findOne(2, { account_type: 'matrimonial', matrimonial_id: 1 });

    expect(profileViewRepository.save).toHaveBeenCalledWith({
      viewer_profile_id: 1,
      viewed_profile_id: 2,
    });
  });

  it('does not record views by admins or by the owner', async () => {
    const { service, profileViewRepository } = createService();

    await service.findOne(2, { role: 'super_admin' });
    await service.findOne(2, { account_type: 'matrimonial', matrimonial_id: 2 });

    expect(profileViewRepository.save).not.toHaveBeenCalled();
  });

  it('still returns the profile when recording the view fails', async () => {
    const { service, interestRequestRepository, profileViewRepository } =
      createService();
    interestRequestRepository.findOne.mockResolvedValue({
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Accepted',
    });
    profileViewRepository.findOne.mockRejectedValue(new Error('no table'));

    await expect(
      service.findOne(2, { account_type: 'matrimonial', matrimonial_id: 1 }),
    ).resolves.toMatchObject({ id: 2 });
  });
});

describe('MatrimonialUsersService Matrimony user audit log', () => {
  it('records an interest request sent by a Matrimony user', async () => {
    const { service, interestRequestRepository, activityLogsService } = createService();
    interestRequestRepository.save.mockImplementation(async (request: object) => ({ id: 30, ...request }));

    await service.sendInterestRequest(
      2,
      { account_type: 'matrimonial', matrimonial_id: 1 },
      '10.0.0.9',
    );

    expect(activityLogsService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'interest_sent',
        module: 'matrimony-user',
        userName: 'Male Person (#1)',
        ipAddress: '10.0.0.9',
      }),
    );
  });
});

describe('MatrimonialUsersService admin invitations', () => {
  it('lists each invitation once with sender and receiver details', async () => {
    const { service, interestRequestRepository } = createService();
    interestRequestRepository.find.mockResolvedValue([
      {
        id: 7,
        sender_profile_id: 2,
        recipient_profile_id: 1,
        status: 'Pending',
        created_at: new Date('2026-12-01'),
        updated_at: new Date('2026-12-01'),
      },
      {
        id: 8,
        sender_profile_id: 1,
        recipient_profile_id: 99,
        status: 'Accepted',
        created_at: new Date('2026-12-02'),
        updated_at: new Date('2026-12-03'),
      },
    ]);

    const invitations = await service.getAdminInvitations();

    expect(invitations).toHaveLength(2);
    expect(invitations[0]).toMatchObject({
      id: 7,
      status: 'Pending',
      sender: { id: 2, name: 'Female Person', gender: 'Female', deleted: false },
      receiver: { id: 1, name: 'Male Person', gender: 'Male', deleted: false },
    });
    expect(invitations[1].receiver).toMatchObject({ id: 99, deleted: true });
    expect(JSON.stringify(invitations)).not.toContain('hashed-password');
    expect(JSON.stringify(invitations)).not.toContain('example.com');
  });

  it('reports untracked views when the views table is missing', async () => {
    const { service, profileViewRepository } = createService();
    const missingTable = () => Promise.reject(new Error("Table doesn't exist"));
    const builder: Record<string, jest.Mock> = {};
    for (const method of ['select', 'addSelect', 'groupBy', 'orderBy']) {
      builder[method] = jest.fn(() => builder);
    }
    builder.getRawOne = jest.fn(missingTable);
    builder.getRawMany = jest.fn(missingTable);
    Object.assign(profileViewRepository, {
      count: jest.fn(missingTable),
      createQueryBuilder: jest.fn(() => builder),
    });

    await expect(service.getAdminProfileViews()).resolves.toMatchObject({
      tracked: false,
      total: 0,
    });
  });
});

describe('MatrimonialUsersService interest requests', () => {
  it('creates a pending request from the authenticated profile', async () => {
    const { service, interestRequestRepository } = createService();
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
    expect(result.request).toMatchObject({ id: 25, status: 'Pending' });
  });

  it('does not let a Membership-only token send requests', async () => {
    const { service } = createService();

    await expect(
      service.sendInterestRequest(2, { account_type: 'member', member_id: 'AVMS0001' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows only the recipient to accept a request and returns the sender profile', async () => {
    const { service, interestRequestRepository, emailService } = createService();
    const request = {
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
      created_at: new Date(),
    };
    interestRequestRepository.findOne.mockImplementation(
      async ({ where }: { where: unknown }) =>
        Array.isArray(where) ? { ...request, status: 'Accepted' } : request,
    );
    interestRequestRepository.save.mockImplementation(async (saved) => saved);

    const result = await service.acceptInterestRequest(25, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(request.status).toBe('Accepted');
    expect(result.profile).toMatchObject({ id: 1 });
    expect(result.profile).not.toHaveProperty('password');
    expect(result).toMatchObject({
      email_sent: true,
      message: 'Interest request accepted. The requester has been notified by email.',
    });
    expect(emailService.sendInterestRequestAcceptedEmail).toHaveBeenCalledWith({
      email: 'male@example.com',
      name: 'Male Person',
      acceptedByName: 'Female Person',
    });
  });

  it('keeps acceptance successful when the notification email fails', async () => {
    const { service, interestRequestRepository, emailService } = createService();
    emailService.sendInterestRequestAcceptedEmail.mockResolvedValue(false);
    const request = {
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Pending',
      created_at: new Date(),
    };
    interestRequestRepository.findOne.mockImplementation(
      async ({ where }: { where: unknown }) =>
        Array.isArray(where) ? { ...request, status: 'Accepted' } : request,
    );
    interestRequestRepository.save.mockImplementation(async (saved) => saved);

    const result = await service.acceptInterestRequest(25, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(result).toMatchObject({
      email_sent: false,
      message:
        'Interest request accepted, but the requester could not be notified by email.',
    });
  });

  it('does not resend an email when an already accepted request is retried', async () => {
    const { service, interestRequestRepository, emailService } = createService();
    interestRequestRepository.findOne.mockResolvedValue({
      id: 25,
      sender_profile_id: 1,
      recipient_profile_id: 2,
      status: 'Accepted',
      created_at: new Date(),
    });

    const result = await service.acceptInterestRequest(25, {
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(result.email_sent).toBeNull();
    expect(emailService.sendInterestRequestAcceptedEmail).not.toHaveBeenCalled();
  });

  it('prevents a non-recipient from accepting an interest request', async () => {
    const { service, interestRequestRepository } = createService([
      maleProfile,
      femaleProfile,
      { ...femaleProfile, id: 3 },
    ]);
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

  it('returns incoming request totals and the pending count', async () => {
    const { service, interestRequestRepository } = createService();
    interestRequestRepository.find.mockResolvedValue([
      { id: 25, sender_profile_id: 1, recipient_profile_id: 2, status: 'Pending', created_at: new Date() },
      { id: 26, sender_profile_id: 3, recipient_profile_id: 2, status: 'Accepted', created_at: new Date() },
    ]);

    const result = await service.getReceivedRequests({
      account_type: 'matrimonial',
      matrimonial_id: 2,
    });

    expect(result.counts).toEqual({ likes: 2, requests: 1, accepted: 1 });
    expect(result.requests).toHaveLength(2);
    expect(result.requests[0].profile).toMatchObject({ id: 1, full_name: 'Male Person' });
  });

  it('returns sent and received request totals for each profile', async () => {
    const { service, interestRequestRepository } = createService();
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

    await expect(service.getAdminRequestCounts()).resolves.toEqual([
      { profile_id: 1, requests_sent: 3, requests_sent_accepted: 1, requests_received: 2, requests_received_accepted: 1 },
      { profile_id: 2, requests_sent: 1, requests_sent_accepted: 0, requests_received: 0, requests_received_accepted: 0 },
      { profile_id: 3, requests_sent: 0, requests_sent_accepted: 0, requests_received: 4, requests_received_accepted: 3 },
    ]);
  });

  it('emails the profile owner using current sent and received request totals', async () => {
    const { service, interestRequestRepository, emailService } = createService();
    interestRequestRepository.createQueryBuilder
      .mockReturnValueOnce(
        createCountQuery([{ profile_id: 1, request_count: '4', accepted_count: '2' }]),
      )
      .mockReturnValueOnce(
        createCountQuery([{ profile_id: 1, request_count: '3', accepted_count: '1' }]),
      );

    await expect(service.sendRequestReminder(1)).resolves.toEqual({
      email_sent: true,
      message: 'Matrimony profile reminder email sent successfully.',
    });
    expect(emailService.sendMatrimonyRequestReminderEmail).toHaveBeenCalledWith({
      email: 'male@example.com',
      name: 'Male Person',
      requestsSent: 4,
      requestsSentAccepted: 2,
      requestsReceived: 3,
      requestsReceivedAccepted: 1,
    });
  });

  it('does not send a reminder when the profile has no email', async () => {
    const { service, interestRequestRepository, emailService } = createService([
      { ...maleProfile, email: null },
    ]);

    await expect(service.sendRequestReminder(1)).rejects.toThrow(BadRequestException);
    expect(interestRequestRepository.createQueryBuilder).not.toHaveBeenCalled();
    expect(emailService.sendMatrimonyRequestReminderEmail).not.toHaveBeenCalled();
  });

  it('returns not found when a reminder targets an unknown profile', async () => {
    const { service, emailService } = createService();

    await expect(service.sendRequestReminder(999)).rejects.toThrow(NotFoundException);
    expect(emailService.sendMatrimonyRequestReminderEmail).not.toHaveBeenCalled();
  });
});

describe('MatrimonialUsersService.register', () => {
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

  const createRegistrationService = () => {
    const context = createService([]);
    context.userRepository.save.mockImplementation(
      async (user: MatrimonialUser) => ({ ...user, id: 17 }) as MatrimonialUser,
    );
    return context;
  };

  it('registers a standalone profile without any Membership data', async () => {
    const { service, userRepository, emailService, storageService } =
      createRegistrationService();

    const result = await service.register(standaloneDetails, photo);

    expect(result).toMatchObject({
      success: true,
      data: {
        id: 17,
        member_id: null,
        full_name: 'Test Person',
        email: 'test@example.com',
        gender: 'Female',
        status: 'Pending',
      },
    });
    expect(userRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        member_id: null,
        full_name: 'Test Person',
        email: 'test@example.com',
        photo: 'matrimonial/0b1c2d3e-uuid.jpg',
        status: 'Pending',
      }),
    );
    // Photos go to the storage bucket, not the server disk.
    expect(storageService.uploadImage).toHaveBeenCalledWith(photo, 'matrimonial');
    const saved = userRepository.save.mock.calls[0][0] as MatrimonialUser;
    expect(saved.password).not.toBe('strong-pass');
    expect(saved.password).toMatch(/^\$2[aby]\$/);
    expect(emailService.sendMatrimonySubmissionEmail).toHaveBeenCalledWith({
      email: 'test@example.com',
      name: 'Test Person',
      memberId: null,
      matrimonialId: 17,
    });
  });

  it('ignores a Membership ID sent with the registration', async () => {
    const { service, userRepository } = createRegistrationService();

    await service.register({ ...standaloneDetails, member_id: 'AVMS0001' }, photo);

    expect(userRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ member_id: null }),
    );
  });

  it('rejects a duplicate email without revealing the existing account', async () => {
    const { service, userRepository } = createRegistrationService();
    userRepository.findOne.mockResolvedValueOnce({
      id: 2,
      full_name: 'Existing Profile',
    } as MatrimonialUser);

    const result = await service.register(standaloneDetails, photo);

    expect(result).toMatchObject({ success: false, alreadyRegistered: true });
    expect(result).not.toHaveProperty('data');
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('rejects a duplicate mobile number', async () => {
    const { service, userRepository } = createRegistrationService();
    userRepository.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 2 } as MatrimonialUser);

    const result = await service.register(standaloneDetails, photo);

    expect(result).toMatchObject({ success: false, alreadyRegistered: true });
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('treats a unique-index violation as a duplicate email', async () => {
    const { service, userRepository } = createRegistrationService();
    userRepository.save.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' });

    const result = await service.register(standaloneDetails, photo);

    expect(result).toMatchObject({ success: false, alreadyRegistered: true });
  });

  it.each([
    [{ password: '123' }, 'password'],
    [{ email: 'not-an-email' }, 'email'],
    [{ full_name: '' }, 'full name'],
  ])('rejects invalid input (%j)', async (override, _label) => {
    const { service, userRepository } = createRegistrationService();

    await expect(
      service.register({ ...standaloneDetails, ...override }, photo),
    ).rejects.toThrow(BadRequestException);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('alerts the administration about a website registration', async () => {
    const { service, emailService } = createRegistrationService();
    const pushService = { notifyAdmins: jest.fn().mockResolvedValue(1) };
    (service as unknown as { pushService: unknown }).pushService = pushService;

    await service.register(standaloneDetails, photo);
    await new Promise((resolve) => setImmediate(resolve));

    expect(pushService.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '🆕 New Matrimony registration',
        body: 'Test Person Test (Female) is waiting for approval. Tap to review.',
        url: '/admin/matrimony',
      }),
    );
    expect(emailService.sendAdminNewRegistrationEmail).toHaveBeenCalledWith({
      matrimonialId: 17,
      name: 'Test Person Test',
      gender: 'Female',
      location: 'Hyderabad',
      mobile: '+919876543210',
      email: 'test@example.com',
    });
  });

  it('does not alert the administration about a profile an admin added', async () => {
    const { service, emailService } = createRegistrationService();
    const pushService = { notifyAdmins: jest.fn().mockResolvedValue(1) };
    (service as unknown as { pushService: unknown }).pushService = pushService;

    await service.register(standaloneDetails, photo, { userId: 1, userName: 'Admin' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(pushService.notifyAdmins).not.toHaveBeenCalled();
    expect(emailService.sendAdminNewRegistrationEmail).not.toHaveBeenCalled();
  });

  it('requires a photo', async () => {
    const { service } = createRegistrationService();

    await expect(service.register(standaloneDetails, undefined)).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('MatrimonialUsersService admin management', () => {
  it('approves a pending profile without any Membership record', async () => {
    const { service, emailService } = createService([
      { ...femaleProfile, status: 'Pending', approved_at: null, expiry_date: null },
    ]);

    const result = await service.approve(2);

    expect(result).toMatchObject({
      success: true,
      data: { id: 2, status: 'Approved', email: 'female@example.com' },
    });
    expect(emailService.sendMatrimonyRegistrationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'female@example.com', matrimonialId: 2 }),
    );
  });

  it.each(['Rejected', 'Inactive', 'Pending'])(
    'sets status to %s',
    async (status) => {
      const { service, userRepository } = createService();

      const result = await service.setStatus(2, status);

      expect(result).toMatchObject({ success: true, data: { id: 2, status } });
      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 2, status }),
      );
    },
  );

  it('rejects an unknown status', async () => {
    const { service } = createService();

    await expect(service.setStatus(2, 'Deleted')).rejects.toThrow(BadRequestException);
  });

  it('blocks changing a profile email to one used by another account', async () => {
    const { service, userRepository } = createService();
    userRepository.findOne.mockImplementation(
      ({ where }: { where: { id?: number } }) =>
        Promise.resolve(where?.id === 2 ? femaleProfile : maleProfile),
    );

    await expect(
      service.update(2, { email: 'MALE@example.com' }),
    ).rejects.toThrow(ConflictException);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('never returns the password hash after an update', async () => {
    const { service } = createService();

    const result = await service.update(2, { occupation: 'Doctor' });

    expect(result.data).not.toHaveProperty('password');
    expect(result.data).toMatchObject({ occupation: 'Doctor' });
  });
});

describe('MatrimonialUsersService biodata password', () => {
  const details = {
    full_name: 'No Password',
    surname: 'Person',
    mobile: '+919876500000',
    email: 'nopass@example.com',
    gender: 'Male',
    date_of_birth: '1995-01-01',
    occupation: 'Engineer',
    gotram: 'Kasyapa',
    location: 'Hyderabad',
    father_name: 'Father Name',
    marital_status: 'Never Married',
    password: 'secret1',
  };
  const photo = { filename: 'profile.jpg' } as Express.Multer.File;

  it('hashes the password at registration', async () => {
    const { service, userRepository } = createService([]);
    userRepository.save.mockImplementation(
      async (user: MatrimonialUser) => ({ ...user, id: 30 }) as MatrimonialUser,
    );

    await service.register(details, photo);

    const saved = userRepository.save.mock.calls[0][0] as MatrimonialUser;
    expect(saved.password).toMatch(/^\$2[aby]\$/);
    expect(saved.status).toBe('Pending');
  });

  it('still requires a password at registration', async () => {
    const { service, userRepository } = createService([]);

    await expect(
      service.register({ ...details, password: '' }, photo),
    ).rejects.toThrow(BadRequestException);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('still requires Father Name at registration', async () => {
    const { service, userRepository } = createService([]);

    await expect(
      service.register({ ...details, father_name: ' ' }, photo),
    ).rejects.toThrow(BadRequestException);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('emails a set-password link when approving a profile with no password', async () => {
    const { service, emailService, passwordTokenRepository } = createService([
      { ...maleProfile, status: 'Pending', password: null },
    ]);

    await service.approve(1);

    expect(passwordTokenRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ member_id: 'MAT-1', account_type: 'matrimonial' }),
    );
    const saved = passwordTokenRepository.save.mock.calls[0][0] as {
      token_hash: string;
      expires_at: Date;
    };
    expect(saved.token_hash).toMatch(/^[0-9a-f]{64}$/);
    const days = (saved.expires_at.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    const email = emailService.sendMatrimonyRegistrationEmail.mock.calls[0][0] as {
      setPasswordUrl: string;
    };
    expect(email.setPasswordUrl).toMatch(/\/reset-password\?token=[0-9a-f]{64}$/);
    // The stored hash is never the raw token sent by email.
    expect(email.setPasswordUrl).not.toContain(saved.token_hash);
  });

  it('sends no set-password link when the profile already has a password', async () => {
    const { service, emailService, passwordTokenRepository } = createService([
      { ...femaleProfile, status: 'Pending' },
    ]);

    await service.approve(2);

    expect(passwordTokenRepository.save).not.toHaveBeenCalled();
    expect(emailService.sendMatrimonyRegistrationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ setPasswordUrl: null }),
    );
  });
});

describe('MatrimonialUsersService edit keeps required biodata', () => {
  it('updates only the photo when Father Name and other required fields are sent blank', async () => {
    const { service, userRepository } = createService([
      { ...maleProfile, father_name: 'Stored Father', surname: 'Stored' },
    ]);

    await service.update(
      1,
      { father_name: '', full_name: ' ', surname: '', gender: '', mobile: '' },
      { filename: 'new.jpg' } as Express.Multer.File,
    );

    expect(userRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        father_name: 'Stored Father',
        full_name: 'Male Person',
        surname: 'Stored',
        gender: 'Male',
        mobile: '9876543211',
        photo: 'matrimonial/0b1c2d3e-uuid.jpg',
      }),
    );
  });

  it('saves a photo update for a profile that has no Father Name stored', async () => {
    const { service, userRepository } = createService([
      { ...maleProfile, father_name: '' },
    ]);

    await expect(
      service.update(1, { father_name: '' }, { filename: 'n.jpg' } as Express.Multer.File),
    ).resolves.toMatchObject({ success: true });
    expect(userRepository.save).toHaveBeenCalled();
  });

  it('changes Father Name when a new value is given', async () => {
    const { service, userRepository } = createService([
      { ...maleProfile, father_name: 'Old' },
    ]);

    await service.update(1, { father_name: '  New Father ' });

    expect(userRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ father_name: 'New Father' }),
    );
  });
});

describe('MatrimonialUsersService edit of a profile without an email', () => {
  it('keeps the stored email when the form sends it blank', async () => {
    const { service, userRepository } = createService([
      { ...maleProfile, email: null },
      { ...femaleProfile },
    ]);

    await service.update(1, { email: '  ', occupation: 'Farmer' });
    await service.update(2, { email: '' });

    expect(userRepository.save).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ email: null, occupation: 'Farmer' }),
    );
    expect(userRepository.save).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ email: 'female@example.com' }),
    );
  });
});
