import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';

/** A profile card in the approval email (no contact details). */
export interface SuggestedProfile {
  id: number;
  firstName: string;
  age: number | null;
  education: string | null;
  occupation: string | null;
  location: string | null;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  private readonly resend = new Resend(process.env.RESEND_API_KEY);

  /** Name shown as the sender in the inbox. */
  private static readonly SENDER_NAME = 'Aarya Vysya Matrimony';

  /** The configured sender address, with the sender name unless one is given. */
  private static fromAddress(localPart?: string): string {
    const configured = (process.env.RESEND_FROM_EMAIL || 'noreply@aaryavysyamahasabha.com').trim();
    if (configured.includes('<')) return configured;
    const address = localPart ? `${localPart}@${configured.split('@')[1]}` : configured;
    return `${EmailService.SENDER_NAME} <${address}>`;
  }

  async sendPasswordResetEmail(params: {
    email: string;
    name: string;
    resetUrl: string;
  }): Promise<boolean> {
    const { email, name, resetUrl } = params;
    const safeResetUrl = this.escapeHtml(resetUrl);

    return this.sendEmail(
      email,
      'Reset Your Password - Telangana State Arya Vysya Mahasabha',
      `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#333;line-height:1.6">
          <h2 style="color:#800018">Telangana State Arya Vysya Mahasabha</h2>
          <p>Dear ${this.escapeHtml(name)},</p>
          <p>We received a request to reset the password for your account.</p>
          <p>Reset your password using this link: <a href="${safeResetUrl}">Reset Password</a></p>
          <p>This link expires in 30 minutes and can only be used once. If you did not request a password reset, you can ignore this email.</p>
          
          <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong></p>
        </div>
      `,
      'Password reset',
    );
  }

  async sendMembershipApprovalEmail(params: {
    email: string;
    name: string;
    memberId: string;
  }): Promise<boolean> {
    const { email, name, memberId } = params;

    return this.sendEmail(
      email,
      'Membership Approved - Telangana State Arya Vysya Mahasabha',
      `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#333;line-height:1.6">
          <h2 style="color:#800018">Telangana State Arya Vysya Mahasabha</h2>
          <p>Dear ${this.escapeHtml(name)},</p>
          <p>Your membership has been approved. You can now register for Matrimony using your registered mobile number.</p>
          <p><strong>Membership ID:</strong> ${this.escapeHtml(memberId)}</p>
          <p>Visit the Matrimony section of our website to complete your profile.</p>
          <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong></p>
        </div>
      `,
      'Membership approval',
    );
  }

  async sendMatrimonySubmissionEmail(params: {
    email: string;
    name: string;
    memberId: string | null;
    matrimonialId: number;
  }): Promise<boolean> {
    const { email, name, matrimonialId } = params;

    return this.sendEmail(
      email,
      'Matrimony Registration Received - Telangana State Arya Vysya Mahasabha',
      `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#333;line-height:1.6">
          <h2 style="color:#800018">Telangana State Arya Vysya Mahasabha</h2>
          <p>Dear ${this.escapeHtml(name)},</p>
          <p>We have received your matrimonial registration. It is pending administrator approval. We will notify you when it has been reviewed.</p>
          <p>After approval, sign in with the email address and password you provided during registration to view your profile and search approved profiles.</p>
          <p><strong>Matrimonial ID:</strong> ${matrimonialId}</p>
          ${this.policyHtml()}
          <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong></p>
        </div>
      `,
      'Matrimony registration receipt',
    );
  }

  /**
   * Tells the administration that a new Matrimony registration is waiting
   * for approval. Goes to the addresses in ADMIN_NOTIFY_EMAIL (comma
   * separated); nothing is sent when it is not set.
   */
  async sendAdminNewRegistrationEmail(params: {
    matrimonialId: number;
    name: string;
    gender: string | null;
    location: string | null;
    mobile: string | null;
    email: string | null;
  }): Promise<number> {
    const recipients = (process.env.ADMIN_NOTIFY_EMAIL || '')
      .split(',')
      .map((address) => address.trim())
      .filter((address) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
    if (!recipients.length) return 0;

    const site = process.env.FRONTEND_URL || 'https://www.aaryavysyamahasabha.com';
    const link = `${site}/admin/matrimony`;
    // Written like a short personal note (plain text, one link, no banner or
    // button): Gmail tends to file designed, no-reply mail under Updates.
    const details: Array<[string, string | number | null]> = [
      ['Matrimonial ID', params.matrimonialId],
      ['Name', params.name],
      ['Gender', params.gender],
      ['Location', params.location],
      ['Mobile', params.mobile],
      ['Email', params.email],
    ];
    const filled = details.filter(([, value]) => value !== null && value !== '');
    const text = [
      'Hello,',
      '',
      `${params.name} has registered for Matrimony and is waiting for your approval.`,
      '',
      ...filled.map(([label, value]) => `${label}: ${value}`),
      '',
      `Review and approve: ${link}`,
      '',
      'Thank you,',
      'Aarya Vysya Matrimony website',
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#222;line-height:1.6">
<p>Hello,</p>
<p>${this.escapeHtml(params.name)} has registered for Matrimony and is waiting for your approval.</p>
<p>${filled.map(([label, value]) => `${label}: ${this.escapeHtml(String(value))}`).join('<br>')}</p>
<p>Review and approve: <a href="${link}">${link}</a></p>
<p>Thank you,<br>Aarya Vysya Matrimony website</p>
</div>`;
    let sent = 0;
    for (const address of recipients) {
      if (
        await this.sendEmail(
          address,
          `New registration: ${params.name} (#${params.matrimonialId})`,
          html,
          'Admin new registration',
          text,
          // Not a no-reply address; a reply goes to the person who registered.
          { fromLocalPart: 'matrimony', replyTo: params.email || undefined },
        )
      ) {
        sent += 1;
      }
    }
    return sent;
  }

  async sendInterestRequestAcceptedEmail(params: {
    email: string;
    name: string;
    acceptedByName: string;
  }): Promise<boolean> {
    const { email, name, acceptedByName } = params;

    return this.sendEmail(
      email,
      'Your Matrimony Interest Request Was Accepted - Telangana State Arya Vysya Mahasabha',
      `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#333;line-height:1.6">
          <h2 style="color:#800018">Telangana State Arya Vysya Mahasabha</h2>
          <p>Dear ${this.escapeHtml(name)},</p>
          <p>${this.escapeHtml(acceptedByName)} has accepted your matrimonial interest request.</p>
          <p>Sign in to your account to view the accepted profile and contact details.</p>
          <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong></p>
        </div>
      `,
      'Matrimony interest acceptance',
    );
  }

  async sendMatrimonyRequestReminderEmail(params: {
    email: string;
    name: string;
    requestsSent: number;
    requestsSentAccepted: number;
    requestsReceived: number;
    requestsReceivedAccepted: number;
  }): Promise<boolean> {
    const {
      email,
      name,
      requestsSent,
      requestsSentAccepted,
      requestsReceived,
      requestsReceivedAccepted,
    } = params;
    const frontendUrl = (
      process.env.FRONTEND_URL || 'https://www.aaryavysyamahasabha.com'
    ).replace(/\/+$/, '');
    const matrimonyUrl = `${frontendUrl}/matrimony`;
    const text = [
      'Telangana State Arya Vysya Mahasabha',
      '',
      `Dear ${name},`,
      '',
      'You have new activity on your Matrimony profile!',
      '',
      'Please visit the Matrimony section of our website to review your profile and check your interest requests. Sign in to view the requests you have sent and received, and respond to requests that require your attention.',
      '',
      'Your Matrimony Request Activity',
      '',
      `- Sent Requests / Accepted: ${requestsSent} / ${requestsSentAccepted}`,
      `- Received Requests / Accepted: ${requestsReceived} / ${requestsReceivedAccepted}`,
      '',
      'Click below to visit the Matrimony section and review your requests.',
      matrimonyUrl,
      '',
      'We wish you the best in finding your life partner.',
      '',
      'Regards,',
      'Telangana State Arya Vysya Mahasabha',
    ].join('\n');

    return this.sendEmail(
      email,
      'New Activity on Your Matrimony Profile - Telangana State Arya Vysya Mahasabha',
      `
        <div style="font-family:Arial,sans-serif;color:#333;line-height:1.6">
          <p><strong>Telangana State Arya Vysya Mahasabha</strong></p>
          <p>Dear ${this.escapeHtml(name)},</p>
          <p>You have new activity on your Matrimony profile!</p>
          <p>Please visit the Matrimony section of our website to review your profile and check your interest requests. Sign in to view the requests you have sent and received, and respond to requests that require your attention.</p>
          <p><strong>Your Matrimony Request Activity</strong></p>
          <ul>
            <li><strong>Sent Requests / Accepted:</strong> ${requestsSent} / ${requestsSentAccepted}</li>
            <li><strong>Received Requests / Accepted:</strong> ${requestsReceived} / ${requestsReceivedAccepted}</li>
          </ul>
          <p>Click below to visit the Matrimony section and review your requests.</p>
          <p><a href="${this.escapeHtml(matrimonyUrl)}"><strong>Visit Matrimony</strong></a></p>
          <p>We wish you the best in finding your life partner.</p>
          <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong></p>
        </div>
      `,
      'Matrimony profile reminder',
      text,
    );
  }

  async sendContactReplyEmail(params: {
    email: string;
    name: string;
    subject: string;
    reply: string;
  }): Promise<boolean> {
    const { email, name, subject, reply } = params;

    return this.sendEmail(
      email,
      `Re: ${subject}`,
      `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#333;line-height:1.6">
          <h2 style="color:#800018">Telangana State Arya Vysya Mahasabha</h2>
          <p>Dear ${this.escapeHtml(name)},</p>
          <p>Our team has responded to your contact message:</p>
          <p><strong>${this.escapeHtml(subject)}</strong></p>
          <div style="white-space:pre-wrap">${this.escapeHtml(reply)}</div>
          <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong></p>
        </div>
      `,
      'Contact reply',
    );
  }

  async sendMatrimonyRegistrationEmail(params: {
    email: string;
    name: string;
    memberId: string | null;
    matrimonialId: number;
    registrationDate: Date;
    expiryDate: Date;
    /** Set when the profile has no password yet (older profiles). */
    setPasswordUrl?: string | null;
    setPasswordLinkDays?: number;
    /** Opposite-gender profiles shown as "Profiles You May Like". */
    suggestions?: SuggestedProfile[];
  }): Promise<boolean> {
    try {
      const {
        email,
        name,
        setPasswordUrl,
        setPasswordLinkDays,
        suggestions = [],
      } = params;

      const signInHtml = setPasswordUrl
        ? `
            <p>
              To sign in, first create your password using the button
              below. After that, sign in with your registered email
              address and this password.
            </p>
            <p style="margin:24px 0">
              <a href="${this.escapeHtml(setPasswordUrl)}"
                 style="background:#800018;color:#ffffff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:bold;display:inline-block">
                Set your password
              </a>
            </p>
            <p style="font-size:13px;color:#666">
              This link can be used once and works for
              ${setPasswordLinkDays ?? 7} days. If it expires, use
              "Forgot password" on the Matrimony login page.
            </p>`
        : `
            <p>
              You can now sign in with the email address and password you
              provided during registration to view your profile and search
              approved profiles.
            </p>`;

      const { data, error } = await this.resend.emails.send({
        from:
          process.env.RESEND_FROM_EMAIL || 'noreply@aaryavysyamahasabha.com',
        to: [email],
        subject:
          'Matrimony Registration Approved - Telangana State Arya Vysya Mahasabha',
        html: `
          <div style="font-family:Arial,sans-serif;color:#333;line-height:1.6">
            <h2 style="color:#800018">
              Telangana State Arya Vysya Mahasabha
            </h2>

            <p>Dear ${this.escapeHtml(name)},</p>

            <p style="color:#16803c">
              Congratulations! Your matrimony registration has been
              approved by the administrator.
            </p>
            ${signInHtml}

            ${this.suggestionsHtml(suggestions)}

            <p>Thank you for registering with us.</p>

            <p>
              Regards,<br />
              <strong>Telangana State Arya Vysya Mahasabha</strong>
            </p>
          </div>
        `,
      });

      if (error) {
        this.logger.error(`Matrimony approval email failed: ${error.message}`);
        return false;
      }

      this.logger.log(
        `Matrimony approval email sent to ${email}. ID: ${data?.id}`,
      );
      return true;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(`Failed to send matrimony approval email: ${message}`);
      return false;
    }
  }

  /**
   * "Profiles You May Like" for the approval email. One card per profile:
   * initial badge, name and age, detail chips, and a button that opens the
   * Matrimony login and then the search page with that profile first and
   * highlighted (its Send Request button is there). No photos or IDs are
   * shown. Table layout so it works in Gmail/Outlook.
   */
  private suggestionsHtml(suggestions: SuggestedProfile[]): string {
    if (!suggestions.length) return '';

    const site = (
      process.env.FRONTEND_URL || 'https://www.aaryavysyamahasabha.com'
    ).replace(/\/+$/, '');
    const loginTo = (path: string) =>
      `${site}/login?next=${encodeURIComponent(path)}`;

    const chip = (text: string) =>
      `<span style="display:inline-block;margin:4px 4px 0 0;padding:3px 9px;border-radius:12px;background:#fbeee6;color:#6b2a35;font-size:12px;line-height:1.4">${this.escapeHtml(text)}</span>`;

    const card = (profile: SuggestedProfile) => {
      const initial = this.escapeHtml(
        (profile.firstName || 'A').charAt(0).toUpperCase(),
      );
      const age = profile.age
        ? `<span style="font-weight:normal;color:#a67816"> &middot; ${profile.age} yrs</span>`
        : '';
      const chips = [profile.education, profile.occupation, profile.location]
        .filter((text): text is string => Boolean(text && text.trim()))
        .map(chip)
        .join('');

      return `
        <tr><td style="padding:0 0 10px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;background:#ffffff;border:1px solid #ecd9c0;border-left:4px solid #c9a14a;border-radius:12px">
            <tr>
              <td width="52" valign="middle" style="padding:14px 0 14px 14px">
                <div style="width:42px;height:42px;border-radius:21px;background:#800018;color:#ffe7a8;font-size:19px;font-weight:bold;line-height:42px;text-align:center">${initial}</div>
              </td>
              <td valign="middle" style="padding:14px 8px 14px 12px">
                <div style="font-size:15px;font-weight:bold;color:#800018">${this.escapeHtml(profile.firstName)}${age}</div>
                ${chips ? `<div>${chips}</div>` : ''}
              </td>
              <td width="118" valign="middle" align="right" style="padding:14px 14px 14px 4px">
                <a href="${this.escapeHtml(loginTo(`/search?highlight=${profile.id}`))}"
                   style="display:inline-block;background:#800018;color:#ffffff;padding:9px 12px;border-radius:20px;text-decoration:none;font-size:12px;font-weight:bold;white-space:nowrap;text-align:center;line-height:1.35">
                  &#9829; Send Interest
                </a>
              </td>
            </tr>
          </table>
        </td></tr>`;
    };

    return `
      <div style="margin:28px 0;padding:18px 12px 14px;border-radius:16px;background:#fdf6ec;border:1px solid #f1e2c8">
        <h3 style="margin:0 0 2px;text-align:center;color:#800018;font-size:19px">&#128158; Profiles You May Like</h3>
        <p style="margin:0 0 14px;text-align:center;font-size:13px;color:#777">
          Sign in and send an interest request to the profiles you like.
        </p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
          ${suggestions.map(card).join('')}
        </table>
        <p style="margin:8px 0 0;text-align:center">
          <a href="${this.escapeHtml(loginTo('/search'))}"
             style="display:inline-block;background:#a67816;color:#ffffff;padding:11px 22px;border-radius:24px;text-decoration:none;font-weight:bold">
            See All Matching Profiles &rarr;
          </a>
        </p>
      </div>`;
  }

  // =========================================================
  // REGISTRATION VALIDITY: EXPIRY REMINDERS AND EXTENSIONS
  // =========================================================

  /** Policy text shown in every validity email (same as the website). */
  private policyHtml(): string {
    return `
      <div style="margin:20px 0;padding:16px 18px;border:1px solid #e9d8b4;border-left:4px solid #a67816;border-radius:8px;background:#fffaf0">
        <p style="margin:0 0 4px;font-weight:bold;color:#800018">FREE REGISTRATION</p>
        <p style="margin:0 0 12px">Registration is free and valid for up to 99 days.</p>
        <p style="margin:0 0 4px;font-weight:bold;color:#800018">FREE REGISTRATION EXTENSION</p>
        <p style="margin:0">Registration may be extended by 180 days with volunteer contribution in three digits.</p>
      </div>`;
  }

  private validityEmailShell(name: string, body: string): string {
    const site = process.env.FRONTEND_URL || 'https://www.aaryavysyamahasabha.com';
    return `
      <div style="font-family:Arial,sans-serif;color:#333;line-height:1.6;max-width:600px">
        <h2 style="color:#800018;margin-bottom:4px">Telangana State Arya Vysya Mahasabha</h2>
        <p style="margin-top:0;color:#a67816;font-weight:bold">AVMS Matrimony – Matrimonial Introduction Platform</p>
        <p>Dear ${this.escapeHtml(name)},</p>
        ${body}
        ${this.policyHtml()}
        <p>Visit: <a href="${this.escapeHtml(site)}" style="color:#800018">${this.escapeHtml(site.replace(/^https?:\/\//, ''))}</a></p>
        <p>Regards,<br /><strong>Telangana State Arya Vysya Mahasabha</strong><br />AVMS Matrimony Team</p>
      </div>`;
  }

  private static readonly REMINDER_SUBJECTS: Record<string, string> = {
    '30_days': 'AVMS Matrimony – Your Free Registration Expires in 30 Days',
    '15_days': 'AVMS Matrimony – Your Free Registration Expires in 15 Days',
    '7_days': 'AVMS Matrimony – Your Free Registration Expires in 7 Days',
    '3_days': 'AVMS Matrimony – Only 3 Days Left on Your Free Registration',
    '1_day': 'AVMS Matrimony – Your Free Registration Expires Tomorrow',
    expired: 'AVMS Matrimony – Your Free Registration Has Expired',
  };

  /**
   * Expiry reminder. One template per stage (30, 15, 7, 3, 1 day, expired);
   * every one explains the 180-day extension. Returns the failure reason
   * so it can be stored in the reminder history.
   */
  async sendMatrimonyExpiryReminderEmail(params: {
    email: string;
    name: string;
    reminderType: string;
    expiryDate: Date;
    daysLeft: number;
    validityDays?: number;
  }): Promise<{ sent: boolean; error?: string }> {
    const { email, name, reminderType, expiryDate, daysLeft } = params;
    const subject =
      EmailService.REMINDER_SUBJECTS[reminderType] ??
      EmailService.REMINDER_SUBJECTS['30_days'];
    const date = this.formatIstDate(expiryDate);
    const expired = reminderType === 'expired';
    const lead = expired
      ? `<p>Your AVMS Matrimony registration expired on <strong style="color:#800018">${date}</strong>. Your profile and photos are kept safely, but the profile is no longer shown to other members and you cannot sign in until it is extended.</p>`
      : `<p>Your registration is scheduled to expire on <strong style="color:#800018">${date}</strong>${
          daysLeft === 1 ? ' (<strong>tomorrow</strong>)' : ` (in <strong>${daysLeft} days</strong>)`
        }.</p>`;
    const body = `
      <p>Thank you for being part of Telangana State Arya Vysya Mahasabha – Matrimonial Introduction Platform.</p>
      <p>Your free registration is valid for 99 days.</p>
      ${lead}
      <p>To continue using the platform, you may request a <strong>180-day registration extension</strong> with a three-digit volunteer contribution${
        expired
          ? '. You can send the request from the Matrimony login page, or contact the AVMS administration.'
          : '. You can send the request from your profile page after signing in, or contact the AVMS administration.'
      }</p>
      <p>Please contact the AVMS administration for extension details.</p>`;
    return this.sendEmailDetailed(
      email,
      subject,
      this.validityEmailShell(name, body),
      `Matrimony ${reminderType} reminder`,
    );
  }

  /** Confirmation that an admin approved a 180-day extension. */
  async sendMatrimonyExtensionApprovedEmail(params: {
    email: string;
    name: string;
    previousExpiry: Date | null;
    newExpiry: Date;
    extensionDays: number;
  }): Promise<{ sent: boolean; error?: string }> {
    const { email, name, previousExpiry, newExpiry, extensionDays } = params;
    const body = `
      <p style="color:#16803c"><strong>Your AVMS Matrimony registration has been extended by ${extensionDays} days.</strong></p>
      <p>Thank you for your volunteer contribution.</p>
      ${previousExpiry ? `<p><strong style="color:#800018">Previous expiry date:</strong> ${this.formatIstDate(previousExpiry)}</p>` : ''}
      <p><strong style="color:#800018">New expiry date:</strong> ${this.formatIstDate(newExpiry)}</p>
      <p>Your profile is active. You can sign in with your registered email address and password.</p>`;
    return this.sendEmailDetailed(
      email,
      'AVMS Matrimony – Your Registration Has Been Extended by 180 Days',
      this.validityEmailShell(name, body),
      'Matrimony extension approved',
    );
  }

  private formatIstDate(value: Date): string {
    return new Date(value).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      timeZone: 'Asia/Kolkata',
    });
  }

  /** Like sendEmail, but returns why a send failed. */
  private async sendEmailDetailed(
    email: string,
    subject: string,
    html: string,
    context: string,
  ): Promise<{ sent: boolean; error?: string }> {
    try {
      const { data, error } = await this.resend.emails.send({
        from: EmailService.fromAddress(),
        to: [email],
        subject,
        html,
      });
      if (error) {
        this.logger.error(`${context} email failed: ${error.message}`);
        return { sent: false, error: error.message };
      }
      this.logger.log(`${context} email sent to ${email}. ID: ${data?.id}`);
      return { sent: true };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to send ${context.toLowerCase()} email: ${message}`);
      return { sent: false, error: message };
    }
  }

  private async sendEmail(
    email: string,
    subject: string,
    html: string,
    context: string,
    text?: string,
    options: { fromLocalPart?: string; replyTo?: string } = {},
  ): Promise<boolean> {
    try {
      const { data, error } = await this.resend.emails.send({
        from: EmailService.fromAddress(options.fromLocalPart),
        to: [email],
        subject,
        html,
        ...(text ? { text } : {}),
        ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      });

      if (error) {
        this.logger.error(`${context} email failed: ${error.message}`);
        return false;
      }

      this.logger.log(`${context} email sent to ${email}. ID: ${data?.id}`);
      return true;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(
        `Failed to send ${context.toLowerCase()} email: ${message}`,
      );
      return false;
    }
  }

  private escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => {
      const entities: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      };

      return entities[character];
    });
  }
}
