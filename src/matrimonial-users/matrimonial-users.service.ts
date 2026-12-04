import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { Repository } from 'typeorm';

import * as bcrypt from 'bcrypt';

import { MatrimonialUser } from './entities/matrimonial-user.entity';
import { MatrimonialInterestRequest } from './entities/matrimonial-interest-request.entity';

import { MembershipRegister } from '../membership-register/entities/membership-register.entity';

import { EmailService } from '../email/email.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import type { ActivityLogContext } from '../activity-logs/activity-log.types';

@Injectable()
export class MatrimonialUsersService {
  private readonly logger = new Logger(MatrimonialUsersService.name);

  constructor(
    @InjectRepository(MatrimonialUser)
    private readonly userRepository: Repository<MatrimonialUser>,

    @InjectRepository(MembershipRegister)
    private readonly memberRepository: Repository<MembershipRegister>,

    @InjectRepository(MatrimonialInterestRequest)
    private readonly interestRequestRepository: Repository<MatrimonialInterestRequest>,

    private readonly emailService: EmailService,
    private readonly activityLogsService: ActivityLogsService,
  ) {}

  private async findRequestProfileSummary(profileId: number) {
    const profile = await this.userRepository.findOne({
      where: { id: profileId },
    });
    if (!profile) return null;

    const member = profile.member_id
      ? await this.memberRepository.findOne({
          where: { member_id: profile.member_id },
        })
      : null;

    return {
      id: profile.id,
      member_id: profile.member_id,
      name: member?.full_name || profile.full_name || null,
      full_name: member?.full_name || profile.full_name || null,
      photo: member?.photo || profile.photo || null,
    };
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

    if (!profile && user?.member_id) {
      profile = await this.userRepository.findOne({
        where: { member_id: user.member_id },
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
  ) {
    const sender = await this.getAuthenticatedProfile(user);

    if (sender.id === recipientProfileId) {
      throw new BadRequestException(
        'You cannot send an interest request to your own profile.',
      );
    }

    const recipient = await this.userRepository.findOne({
      where: { id: recipientProfileId },
    });

    if (!recipient) {
      throw new NotFoundException('Matrimonial profile not found.');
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

    const member = profile.member_id
      ? await this.memberRepository.findOne({
          where: { member_id: profile.member_id },
        })
      : null;
    const email = (member?.email || profile.email)?.trim();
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
        name: member?.full_name || profile.full_name || 'Member',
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

      try {
        const [requester, acceptedBy] = await Promise.all([
          this.userRepository.findOne({
            where: { id: request.sender_profile_id },
          }),
          recipient.member_id
            ? this.memberRepository.findOne({
                where: { member_id: recipient.member_id },
              })
            : Promise.resolve(null),
        ]);
        const requesterMember = requester?.member_id
          ? await this.memberRepository.findOne({
              where: { member_id: requester.member_id },
            })
          : null;
        const requesterEmail = (
          requesterMember?.email || requester?.email
        )?.trim();

        if (requesterEmail && requester) {
          emailSent =
            await this.emailService.sendInterestRequestAcceptedEmail({
              email: requesterEmail,
              name:
                requesterMember?.full_name || requester.full_name || 'Member',
              acceptedByName:
                acceptedBy?.full_name || recipient.full_name || 'Another member',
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
  // CHECK MEMBER
  // =========================================================

  async checkMember(data: any) {
    console.log('========== CHECK MEMBER BEFORE MATRIMONIAL ==========');

    // Normalize input: 7997587834, +917997587834,
    // or 91-7997587834 will all become 7997587834.
    const mobileInput =
      data?.mobile !== undefined && data?.mobile !== null
        ? String(data.mobile).trim()
        : '';

    const normalizedMobile = mobileInput.replace(/\D/g, '').slice(-10);

    console.log('Entered mobile:', mobileInput);
    console.log('Normalized mobile:', normalizedMobile);

    if (!/^[6-9]\d{9}$/.test(normalizedMobile)) {
      return {
        success: false,
        canRegister: false,
        message: 'Please enter a valid 10-digit Mobile Number.',
      };
    }

    // Search membership using the last 10 digits,
    // regardless of country code or formatting in the database.
    const member = await this.memberRepository
      .createQueryBuilder('member')
      .where(
        "RIGHT(REGEXP_REPLACE(member.mobile, '[^0-9]', ''), 10) = :mobile",
        { mobile: normalizedMobile },
      )
      .getOne();

    if (!member) {
      console.log('Membership not found for:', normalizedMobile);

      return {
        success: false,
        canRegister: false,
        message:
          'Please register as a member first. Then you can register for Matrimonial.',
      };
    }

    if (String(member.status).trim().toLowerCase() !== 'active') {
      return {
        success: false,
        canRegister: false,
        message:
          'Your membership is awaiting admin approval. You can register for Matrimony after it is approved.',
      };
    }

    console.log('Member found:', member.member_id);
    console.log('Member mobile:', member.mobile);

    // Check whether this member already has a matrimonial profile.
    const existingMatrimonial = await this.userRepository.findOne({
      where: {
        member_id: member.member_id,
      },
    });

    if (existingMatrimonial) {
      return {
        success: false,
        canRegister: false,
        alreadyRegistered: true,
        message: 'This Member is already registered in Matrimonial.',
        data: {
          member_id: member.member_id,
          matrimonial_id: existingMatrimonial.id,
          full_name: member.full_name,
          father_name: member.father_name || null,
          mobile: member.mobile,
          email: member.email,
          gender: member.gender,
          occupation: member.occupation,
          date_of_birth: member.date_of_birth,
          photo: member.photo,
          status: existingMatrimonial.status,
          approved_at: existingMatrimonial.approved_at,
          expiry_date: existingMatrimonial.expiry_date,
        },
      };
    }

    return {
      success: true,
      canRegister: true,
      alreadyRegistered: false,
      message: 'Member verified. You can now complete the Matrimonial form.',
      data: {
        member_id: member.member_id,
        full_name: member.full_name,
        father_name: member.father_name || null,
        mobile: member.mobile,
        email: member.email,
        gender: member.gender,
        occupation: member.occupation,
        date_of_birth: member.date_of_birth,
        photo: member.photo,
      },
    };
  }

  // =========================================================
  // REGISTER MATRIMONIAL MEMBER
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

    // -------------------------------------------------------
    // MEMBER ID
    // -------------------------------------------------------

    const memberId = data?.member_id ? String(data.member_id).trim() : '';
    const member = memberId
      ? await this.memberRepository.findOne({
          where: { member_id: memberId },
        })
      : null;

    if (memberId && !member) {
      return {
        success: false,
        canRegister: false,
        message:
          'Membership record not found. Please verify your membership again.',
      };
    }

    if (member && String(member.status).trim().toLowerCase() !== 'active') {
      return {
        success: false,
        canRegister: false,
        message:
          'Your membership is awaiting admin approval. You can register for Matrimony after it is approved.',
      };
    }

    if (member) {
      console.log('Verified Membership:', member.member_id);
      console.log('Member Name:', member.full_name);
      console.log('Member Mobile:', member.mobile);
      console.log('Member Email:', member.email);
    } else {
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

      if (!photo) {
        throw new BadRequestException('Member Photo is required.');
      }
    }

    // -------------------------------------------------------
    // CHECK EXISTING MATRIMONIAL
    // -------------------------------------------------------

    const existingUser = member
      ? await this.userRepository.findOne({
          where: { member_id: member.member_id },
        })
      : await this.userRepository.findOne({
          where: [
            { email: String(data.email).trim().toLowerCase() },
            { mobile: String(data.mobile).trim() },
          ],
        });

    if (existingUser) {
      return {
        success: false,

        canRegister: false,

        alreadyRegistered: true,

        message: 'This Member is already registered in Matrimonial.',

        data: {
          id: existingUser.id,

          member_id: member?.member_id ?? null,

          full_name: member?.full_name || existingUser.full_name,

          mobile: member?.mobile || existingUser.mobile,

          email: member?.email || existingUser.email,

          gender: member?.gender || existingUser.gender,

          occupation: member?.occupation || existingUser.occupation,

          date_of_birth: member?.date_of_birth || existingUser.date_of_birth,

          photo: member?.photo || existingUser.photo,

          status: existingUser.status,
        },
      };
    }

    // =======================================================
    // CREATE MATRIMONIAL USER
    // =======================================================

    const user = new MatrimonialUser();

    // -------------------------------------------------------
    // MEMBER ID
    // -------------------------------------------------------

    user.member_id = member?.member_id ?? null;

    user.full_name =
      typeof data?.full_name === 'string' && data.full_name.trim()
        ? data.full_name.trim()
        : member?.full_name || null;
    user.surname =
      typeof data?.surname === 'string' && data.surname.trim()
        ? data.surname.trim()
        : member?.surname || null;
    user.mobile =
      typeof data?.mobile === 'string' && data.mobile.trim()
        ? data.mobile.trim()
        : member?.mobile || null;
    user.email =
      typeof data?.email === 'string' && data.email.trim()
        ? data.email.trim().toLowerCase()
        : member?.email || null;
    user.gender = data?.gender || member?.gender || null;
    user.date_of_birth = data?.date_of_birth || member?.date_of_birth || null;
    user.occupation = data?.occupation || member?.occupation || null;
    user.gotram = data?.gotram || null;
    user.location = data?.location || null;

    // -------------------------------------------------------
    // PROFILE CATEGORY
    // -------------------------------------------------------

    user.profile_category = data?.profile_category || null;

    // -------------------------------------------------------
    // FAMILY DETAILS
    // -------------------------------------------------------

    const fatherName =
      typeof data?.father_name === 'string' ? data.father_name.trim() : '';
    const memberFatherName =
      typeof member?.father_name === 'string' ? member.father_name.trim() : '';

    user.father_name = fatherName || memberFatherName;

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

    if (photo) {
      user.photo = `/uploads/matrimonial/${photo.filename}`;
      if (member) {
        member.photo = user.photo;
        await this.memberRepository.save(member);
      }
    }

    // =======================================================
    // SAVE MATRIMONIAL USER
    // =======================================================

    try {
      const savedUser = await this.userRepository.save(user);

      console.log('Matrimonial record saved:', savedUser.id);

      // -----------------------------------------------------
      // GET UPDATED MEMBER
      // -----------------------------------------------------

      const savedMember = savedUser.member_id
        ? await this.memberRepository.findOne({
            where: { member_id: savedUser.member_id },
          })
        : null;

      await this.activityLogsService.record({
        userId: activityContext?.userId ?? member?.id,
        userName:
          activityContext?.userName ??
          savedMember?.full_name ??
          savedUser.full_name ??
          null,
        action: 'registration',
        module: 'matrimony',
        description: savedUser.member_id
          ? `Matrimony registration submitted for member ${savedUser.member_id}.`
          : `Standalone matrimony registration submitted for profile ${savedUser.id}.`,
        ipAddress: activityContext?.ipAddress,
      });

      const registrationEmail = (savedMember?.email || savedUser.email)?.trim();
      const emailSent = registrationEmail
        ? await this.emailService.sendMatrimonySubmissionEmail({
            email: registrationEmail,
            name:
              savedMember?.full_name || savedUser.full_name || 'Member',
            memberId: savedUser.member_id,
            matrimonialId: savedUser.id,
          })
        : false;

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

          full_name: savedMember?.full_name || savedUser.full_name || null,

          name: savedMember?.full_name || savedUser.full_name || null,

          mobile: savedMember?.mobile || savedUser.mobile || null,

          email: savedMember?.email || savedUser.email || null,

          gender: savedMember?.gender || savedUser.gender || null,

          occupation: savedMember?.occupation || savedUser.occupation || null,

          date_of_birth:
            savedMember?.date_of_birth || savedUser.date_of_birth || null,

          photo: savedMember?.photo || savedUser.photo || null,

          matrimonial_photo: photo?.filename || null,

          father_occupation: savedUser.father_occupation || null,

          mother_occupation: savedUser.mother_occupation || null,

          status: savedUser.status,

          approved_at: savedUser.approved_at,

          expiry_date: savedUser.expiry_date,
        },
      };
    } catch (error) {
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

    // =======================================================
    // FIND MEMBER
    // =======================================================

    const member = matrimonial.member_id
      ? await this.memberRepository.findOne({
          where: { member_id: matrimonial.member_id },
        })
      : null;

    if (matrimonial.member_id && !member) {
      throw new NotFoundException('Membership record not found');
    }

    // =======================================================
    // APPROVAL DATE
    // =======================================================

    const approvedAt = new Date();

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
      description: `Matrimony profile approved for ${member?.full_name || approvedUser.full_name || `profile ${approvedUser.id}`}.`,
      ipAddress: activityContext?.ipAddress,
    });

    console.log('Matrimonial profile approved:', approvedUser.id);

    console.log('Approved At:', approvedAt);

    console.log('Expiry Date:', expiryDate);

    // =======================================================
    // SEND APPROVAL EMAIL
    // =======================================================

    const registrationEmail = String(
      member?.email || approvedUser.email || '',
    ).trim();

    let emailSent = false;

    if (registrationEmail) {
      console.log('========== SENDING APPROVAL EMAIL ==========');

      console.log('Email:', registrationEmail);

      console.log('Member ID:', approvedUser.member_id);

      console.log('Matrimonial ID:', approvedUser.id);

      try {
        emailSent = await this.emailService.sendMatrimonyRegistrationEmail({
          email: registrationEmail,

          name: member?.full_name || approvedUser.full_name || 'Member',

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

        full_name: member?.full_name || approvedUser.full_name || null,

        email: member?.email || approvedUser.email || null,

        status: approvedUser.status,

        approved_at: approvedUser.approved_at,

        expiry_date: approvedUser.expiry_date,

        email_sent: emailSent,
      },
    };
  }

  // =========================================================
  // FIND ALL
  // =========================================================

  async findAll(user?: {
    account_type?: string;
    matrimonial_id?: number;
    gender?: 'Male' | 'Female';
    member_id?: string;
    role?: string;
  }) {
    const isAdmin = [
      'admin',
      'super_admin',
      'state_admin',
      'district_admin',
      'mandal_admin',
      'sangam_admin',
    ].includes(String(user?.role || '').toLowerCase());

    const normalizeGender = (
      gender?: string | null,
    ): 'male' | 'female' | undefined => {
      const normalizedGender = gender?.trim().toLowerCase();
      return normalizedGender === 'male' || normalizedGender === 'female'
        ? normalizedGender
        : undefined;
    };

    let ownGender = normalizeGender(user?.gender);

    // Member logins do not include gender in their JWT; resolve it by member ID.
    if (!ownGender && user?.member_id) {
      const ownMember = await this.memberRepository.findOne({
        where: { member_id: user.member_id },
      });

      ownGender = normalizeGender(ownMember?.gender);
    }

    // Older matrimonial tokens may not include a member ID.
    if (
      !ownGender &&
      user?.account_type === 'matrimonial' &&
      user.matrimonial_id
    ) {
      const ownProfile = await this.userRepository.findOne({
        where: { id: user.matrimonial_id },
      });

      if (ownProfile) {
        const ownMember = ownProfile.member_id
          ? await this.memberRepository.findOne({
              where: { member_id: ownProfile.member_id },
            })
          : null;

        ownGender =
          normalizeGender(ownProfile.gender) ||
          normalizeGender(ownMember?.gender);
      }
    }

    if (!ownGender && !isAdmin) {
      throw new ForbiddenException(
        'Unable to determine your gender. Please sign in with a valid member account.',
      );
    }

    const oppositeGender =
      ownGender === 'male'
        ? 'female'
        : ownGender === 'female'
          ? 'male'
          : undefined;

    const matrimonialUsers = await this.userRepository.find({
      order: {
        created_at: 'DESC',
      },
    });

    const result = await Promise.all(
      matrimonialUsers.map(async (matrimonial) => {
        const member = matrimonial.member_id
          ? await this.memberRepository.findOne({
              where: { member_id: matrimonial.member_id },
            })
          : null;

        const gender = normalizeGender(matrimonial.gender || member?.gender);

        if (
          oppositeGender &&
          gender !== oppositeGender &&
          !isAdmin
        ) {
          return null;
        }

        const {
          email: _email,
          mobile: _mobile,
          password: _password,
          preference_phone: _preferencePhone,
          ...safeMatrimonial
        } = matrimonial;

        return {
          ...safeMatrimonial,

          // ------------------------------------------------
          // MEMBER INFORMATION
          // ------------------------------------------------

          full_name: matrimonial.full_name || member?.full_name || null,

          name: matrimonial.full_name || member?.full_name || null,

          gender: matrimonial.gender || member?.gender || null,

          occupation: matrimonial.occupation || member?.occupation || null,

          date_of_birth:
            matrimonial.date_of_birth || member?.date_of_birth || null,

          photo: matrimonial.photo || member?.photo || null,

          // ------------------------------------------------
          // LOCATION
          // ------------------------------------------------

          district: member?.district || null,

          mandal: member?.mandal || null,

          sangham: member?.sangham || null,

          ...(isAdmin
            ? { mobile: matrimonial.mobile || member?.mobile || null }
            : {}),
        };
      }),
    );

    return result.filter((profile) => profile !== null);
  }

  // =========================================================
  // FIND ONE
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
    const where =
      Number.isSafeInteger(profileId) && profileId > 0
        ? { id: profileId }
        : { member_id: String(id) };

    const matrimonial = await this.userRepository.findOne({
      where,
    });

    if (!matrimonial) {
      return null;
    }

    const member = matrimonial.member_id
      ? await this.memberRepository.findOne({
          where: { member_id: matrimonial.member_id },
        })
      : null;

    const {
      email: _email,
      mobile: _mobile,
      password: _password,
      preference_phone: _preferencePhone,
      ...safeMatrimonial
    } = matrimonial;

    const authenticatedProfileId = Number(user?.matrimonial_id);
    let viewerProfileId =
      user?.account_type === 'matrimonial' &&
      Number.isSafeInteger(authenticatedProfileId) &&
      authenticatedProfileId > 0
        ? authenticatedProfileId
        : undefined;

    if (!viewerProfileId && user?.member_id) {
      const viewerProfile = await this.userRepository.findOne({
        where: { member_id: user.member_id },
      });
      viewerProfileId = viewerProfile?.id;
    }

    const isProfileOwner =
      (user?.account_type === 'matrimonial' &&
        Number(user.matrimonial_id) === matrimonial.id) ||
      (!!user?.member_id && user.member_id === matrimonial.member_id);

    const isAdmin = [
      'super_admin',
      'state_admin',
      'district_admin',
      'mandal_admin',
      'sangam_admin',
    ].includes(String(user?.role || '').toLowerCase());

    const hasAcceptedRequest =
      !!viewerProfileId &&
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

    return {
      ...safeMatrimonial,

      // -------------------------------------------------------
      // MEMBER INFORMATION
      // -------------------------------------------------------

      full_name: matrimonial.full_name || member?.full_name || null,

      name: matrimonial.full_name || member?.full_name || null,

      gender: matrimonial.gender || member?.gender || null,

      occupation: matrimonial.occupation || member?.occupation || null,

      date_of_birth:
        matrimonial.date_of_birth || member?.date_of_birth || null,

      photo: matrimonial.photo || member?.photo || null,

      // -------------------------------------------------------
      // LOCATION
      // -------------------------------------------------------

      district: member?.district || null,

      mandal: member?.mandal || null,

      sangham: member?.sangham || null,

      ...(isProfileOwner || hasAcceptedRequest || isAdmin
        ? {
            email: matrimonial.email || member?.email || null,
            mobile: matrimonial.mobile || member?.mobile || null,
          }
        : {}),
      ...(isAdmin
        ? { preference_phone: matrimonial.preference_phone || null }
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

    return this.update(id, data, photo, activityContext);
  }

  async update(
    id: number,
    data: any,
    photo?: Express.Multer.File,
    activityContext?: ActivityLogContext,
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

    // =======================================================
    // FIND MEMBER
    // =======================================================

    const member = matrimonial.member_id
      ? await this.memberRepository.findOne({
          where: { member_id: matrimonial.member_id },
        })
      : null;

    if (matrimonial.member_id && !member) {
      throw new NotFoundException('Membership record not found');
    }

    if (data?.full_name !== undefined) {
      matrimonial.full_name = String(data.full_name).trim() || null;
    }
    if (data?.surname !== undefined) {
      matrimonial.surname = String(data.surname).trim() || null;
    }
    if (data?.mobile !== undefined) {
      matrimonial.mobile = String(data.mobile).trim() || null;
    }
    if (data?.email !== undefined) {
      matrimonial.email = String(data.email).trim().toLowerCase() || null;
    }
    if (data?.gender !== undefined) {
      matrimonial.gender = String(data.gender).trim() || null;
    }
    if (data?.date_of_birth !== undefined) {
      matrimonial.date_of_birth = String(data.date_of_birth).trim() || null;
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

    if (data?.father_name !== undefined) {
      const fatherName =
        typeof data.father_name === 'string' ? data.father_name.trim() : '';

      if (!fatherName) {
        throw new BadRequestException("Father's Name is required.");
      }

      matrimonial.father_name = fatherName;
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
      matrimonial.photo = `/uploads/matrimonial/${photo.filename}`;
      if (member) {
        member.photo = matrimonial.photo;
        await this.memberRepository.save(member);
      }
    }

    // =======================================================
    // SAVE MATRIMONIAL
    // =======================================================

    try {
      const updatedUser = await this.userRepository.save(matrimonial);
      const { password: _password, ...safeUpdatedUser } = updatedUser;

      console.log('Matrimonial member updated:', updatedUser.id);

      // -----------------------------------------------------
      // GET UPDATED MEMBER
      // -----------------------------------------------------

      const updatedMember = updatedUser.member_id
        ? await this.memberRepository.findOne({
            where: { member_id: updatedUser.member_id },
          })
        : null;

      await this.activityLogsService.record({
        userId: activityContext?.userId,
        userName: activityContext?.userName,
        action: 'update',
        module: 'matrimony',
        description: `Matrimony profile updated for ${updatedMember?.full_name || updatedUser.full_name || `profile ${updatedUser.id}`}.`,
        ipAddress: activityContext?.ipAddress,
      });

      // =====================================================
      // RETURN UPDATED DATA
      // =====================================================

      return {
        success: true,

        message: 'Matrimonial member updated successfully',

        data: {
          ...safeUpdatedUser,

          // -------------------------------------------------
          // MEMBER DETAILS
          // -------------------------------------------------

          full_name: updatedUser.full_name || updatedMember?.full_name || null,

          name: updatedUser.full_name || updatedMember?.full_name || null,

          mobile: updatedUser.mobile || updatedMember?.mobile || null,

          email: updatedUser.email || updatedMember?.email || null,

          gender: updatedUser.gender || updatedMember?.gender || null,

          occupation: updatedUser.occupation || updatedMember?.occupation || null,

          date_of_birth:
            updatedUser.date_of_birth || updatedMember?.date_of_birth || null,

          photo: updatedUser.photo || updatedMember?.photo || null,

          // -------------------------------------------------
          // LOCATION
          // -------------------------------------------------

          district: updatedMember?.district || null,

          mandal: updatedMember?.mandal || null,

          sangham: updatedMember?.sangham || null,
        },
      };
    } catch (error) {
      console.error('========== UPDATE DATABASE ERROR ==========');

      console.error(error);

      console.error('==========================================');

      throw error;
    }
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
      description: `Matrimony profile deleted for member ${member.member_id}.`,
      ipAddress: activityContext?.ipAddress,
    });

    return {
      message: 'Matrimonial profile deleted successfully',

      id,
    };
  }
}
