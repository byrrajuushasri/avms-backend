import { MatrimonyExpiryScheduler } from './matrimony-registrations.scheduler';
import {
  addDaysToIstDate,
  daysRemaining,
  dueReminder,
  istDate,
  nextReminder,
  stagesFrom,
  reminderSchedule,
} from './validity';

describe('registration validity helpers', () => {
  it('counts days on the India calendar', () => {
    // 20:00 UTC is already the next day in India (01:30 IST).
    expect(istDate(new Date('2026-12-14T20:00:00Z'))).toBe('2026-12-15');
    const now = new Date('2026-12-14T04:00:00Z'); // 09:30 IST
    expect(daysRemaining(new Date('2026-12-14T15:00:00Z'), now)).toBe(0);
    expect(daysRemaining(new Date('2027-01-13T05:00:00Z'), now)).toBe(30);
    expect(daysRemaining(new Date('2026-12-13T05:00:00Z'), now)).toBe(-1);
  });

  it.each([
    [99, null],
    [31, null],
    [30, '30_days'],
    [29, '30_days'], // missed day is caught up
    [15, '15_days'],
    [8, '15_days'],
    [7, '7_days'],
    [3, '3_days'],
    [2, '3_days'],
    [1, '1_day'],
    [0, 'expired'],
    [-4, 'expired'],
  ])('with %i days left the due reminder is %s', (days, expected) => {
    expect(dueReminder(days)).toBe(expected);
  });

  it('treats later stages as already covering earlier ones', () => {
    expect(stagesFrom('7_days')).toEqual([
      '7_days',
      '3_days',
      '1_day',
      'expired',
    ]);
  });

  it('schedules the next unsent reminder', () => {
    const now = new Date('2026-12-14T04:00:00Z');
    const expiry = new Date('2027-01-03T06:00:00Z'); // 20 days left
    expect(nextReminder(expiry, new Set(), now)).toEqual({
      type: '15_days',
      date: '2026-12-19',
    });
    expect(nextReminder(expiry, new Set(['15_days', '7_days']), now)).toEqual({
      type: '3_days',
      date: '2026-12-31',
    });
    expect(addDaysToIstDate('2027-01-03', -30)).toBe('2026-12-04');
  });
});

describe('MatrimonyExpiryScheduler', () => {
  const original = process.env.MATRIMONY_EXPIRY_JOB;
  afterEach(() => {
    process.env.MATRIMONY_EXPIRY_JOB = original;
  });

  it('does nothing unless MATRIMONY_EXPIRY_JOB=on (no emails from test servers)', async () => {
    const service = { runDaily: jest.fn() };
    const scheduler = new MatrimonyExpiryScheduler(service as never);
    delete process.env.MATRIMONY_EXPIRY_JOB;
    await scheduler.handleDailyRun();
    expect(service.runDaily).not.toHaveBeenCalled();

    process.env.MATRIMONY_EXPIRY_JOB = 'on';
    await scheduler.handleDailyRun();
    expect(service.runDaily).toHaveBeenCalledTimes(1);
  });
});

describe('reminderSchedule', () => {
  // Expires 30 Jan 2027 (IST); stages fall on 31 Dec, 15, 23, 27, 29 and 30 Jan.
  const expiry = '2027-01-30T06:30:00.000Z';
  const at = (iso: string) => new Date(`${iso}T06:30:00.000Z`);

  it('lists all six stages with their dates, upcoming by default', () => {
    const rows = reminderSchedule(expiry, [], at('2026-12-15'));
    expect(rows.map((r) => [r.type, r.date, r.status])).toEqual([
      ['30_days', '2026-12-31', 'upcoming'],
      ['15_days', '2027-01-15', 'upcoming'],
      ['7_days', '2027-01-23', 'upcoming'],
      ['3_days', '2027-01-27', 'upcoming'],
      ['1_day', '2027-01-29', 'upcoming'],
      ['expired', '2027-01-30', 'upcoming'],
    ]);
  });

  it('shows sent and failed records, skipped and missed stages', () => {
    const sentAt = at('2027-01-16');
    const rows = reminderSchedule(
      expiry,
      [
        {
          reminder_type: '15_days',
          expiry_date: '2027-01-30',
          status: 'sent',
          sent_at: sentAt,
        },
        {
          reminder_type: '7_days',
          expiry_date: '2027-01-30',
          status: 'failed',
          sent_at: null,
        },
        // a reminder from an earlier cycle is ignored
        {
          reminder_type: '3_days',
          expiry_date: '2026-10-01',
          status: 'sent',
          sent_at: at('2026-09-28'),
        },
      ],
      at('2027-01-28'),
    );
    expect(rows.map((r) => [r.type, r.status])).toEqual([
      ['30_days', 'skipped'],
      ['15_days', 'sent'],
      ['7_days', 'failed'],
      ['3_days', 'missed'],
      ['1_day', 'upcoming'],
      ['expired', 'upcoming'],
    ]);
    expect(rows[1].sent_at).toBe(sentAt);
  });
});
