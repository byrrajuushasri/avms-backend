import { EmailService } from './email.service';

const send = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({ emails: { send } })),
}));

describe('EmailService admin registration alert', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    jest.clearAllMocks();
  });

  const params = {
    matrimonialId: 120,
    name: 'Priya Konda',
    gender: 'Female',
    location: 'Hyderabad',
    mobile: null,
    email: 'priya@example.com',
  };

  it('sends nothing when ADMIN_NOTIFY_EMAIL is not set', async () => {
    delete process.env.ADMIN_NOTIFY_EMAIL;
    await expect(new EmailService().sendAdminNewRegistrationEmail(params)).resolves.toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends a plain note from a named, non no-reply sender to each admin address', async () => {
    process.env.ADMIN_NOTIFY_EMAIL = 'a@example.com, b@example.com, not-an-email';
    process.env.RESEND_FROM_EMAIL = 'noreply@aaryavysyamahasabha.com';
    process.env.FRONTEND_URL = 'https://site.example.com';
    send.mockResolvedValue({ data: { id: 'x' }, error: null });

    await expect(new EmailService().sendAdminNewRegistrationEmail(params)).resolves.toBe(2);

    expect(send).toHaveBeenCalledTimes(2);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toEqual(['a@example.com']);
    expect(mail.from).toBe('Aarya Vysya Matrimony <matrimony@aaryavysyamahasabha.com>');
    expect(mail.replyTo).toBe('priya@example.com');
    expect(mail.subject).toBe('New registration: Priya Konda (#120)');
    expect(mail.text).toContain('Priya Konda has registered for Matrimony and is waiting for your approval.');
    expect(mail.text).toContain('Review and approve: https://site.example.com/admin/matrimony');
    expect(mail.text).not.toContain('Mobile');
  });

  it('keeps the usual sender, with the name, for other emails', async () => {
    process.env.RESEND_FROM_EMAIL = 'noreply@aaryavysyamahasabha.com';
    send.mockResolvedValue({ data: { id: 'x' }, error: null });
    await new EmailService().sendMatrimonySubmissionEmail({ email: 'm@example.com', name: 'M', memberId: null, matrimonialId: 1 });
    expect(send.mock.calls[0][0].from).toBe('Aarya Vysya Matrimony <noreply@aaryavysyamahasabha.com>');
  });
});
