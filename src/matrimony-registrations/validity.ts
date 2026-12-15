import type { ReminderType } from './entities/matrimonial-email-reminder.entity';

/** Free registration validity from approval. */
export const FREE_REGISTRATION_DAYS = 99;
/** Each approved volunteer-contribution extension. */
export const EXTENSION_DAYS = 180;

export const REGISTRATION_POLICY = {
  freeTitle: 'FREE REGISTRATION',
  free: 'Registration is free and valid for up to 99 days.',
  extensionTitle: 'FREE REGISTRATION EXTENSION',
  extension:
    'Registration may be extended by 180 days with volunteer contribution in three digits.',
} as const;

/** Reminder stages before expiry, largest first. */
export const REMINDER_STAGES: { type: ReminderType; days: number }[] = [
  { type: '30_days', days: 30 },
  { type: '15_days', days: 15 },
  { type: '7_days', days: 7 },
  { type: '3_days', days: 3 },
  { type: '1_day', days: 1 },
];

export const REMINDER_LABEL: Record<ReminderType, string> = {
  '30_days': '30 days before',
  '15_days': '15 days before',
  '7_days': '7 days before',
  '3_days': '3 days before',
  '1_day': '1 day before',
  expired: 'On expiry',
};

/** Days before expiry each reminder is for (expired = 0). */
export const REMINDER_DAYS: Record<ReminderType, number> = {
  '30_days': 30,
  '15_days': 15,
  '7_days': 7,
  '3_days': 3,
  '1_day': 1,
  expired: 0,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Calendar date in India (YYYY-MM-DD). All day counts use this. */
export const istDate = (value: Date | string | number): string =>
  IST_DATE.format(new Date(value));

const dayNumber = (isoDate: string) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};

/** Whole calendar days from `from` to `to` (IST dates). */
export const daysBetween = (from: string, to: string) =>
  Math.round(dayNumber(to) - dayNumber(from));

/** Days left until expiry (0 on the expiry date, negative after). */
export const daysRemaining = (expiry: Date | string, now: Date = new Date()) =>
  daysBetween(istDate(now), istDate(expiry));

export const addDays = (value: Date | string, days: number) =>
  new Date(new Date(value).getTime() + days * DAY_MS);

/** Adds days to an IST calendar date (YYYY-MM-DD). */
export const addDaysToIstDate = (isoDate: string, days: number) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/**
 * The reminder due today for a profile with `daysLeft` days remaining, or
 * null. A missed day still gets the latest stage reached (for example 29
 * days left gets the 30-day reminder) so a skipped run is caught up; the
 * caller skips it when that stage or a later one was already sent.
 */
export function dueReminder(daysLeft: number): ReminderType | null {
  if (daysLeft <= 0) return 'expired';
  let due: ReminderType | null = null;
  for (const stage of REMINDER_STAGES) {
    if (daysLeft <= stage.days) due = stage.type;
  }
  return due;
}

/** Stages at or after `type` (later stages are closer to expiry). */
export function stagesFrom(type: ReminderType): ReminderType[] {
  const order: ReminderType[] = [
    ...REMINDER_STAGES.map((s) => s.type),
    'expired',
  ];
  return order.slice(order.indexOf(type));
}

export type ReminderStageStatus =
  'sent' | 'failed' | 'sending' | 'upcoming' | 'skipped' | 'missed';

export interface ReminderStageEntry {
  type: ReminderType;
  /** IST date (YYYY-MM-DD) the reminder is due. */
  date: string;
  status: ReminderStageStatus;
  sent_at: Date | null;
}

/**
 * Every reminder stage of the current expiry cycle, in order:
 * recorded ones with their delivery status; `skipped` when a later stage
 * was sent instead (catch-up after a missed day); `missed` when the day
 * passed without any email (for example while the daily job was off);
 * `upcoming` otherwise.
 */
export function reminderSchedule(
  expiry: Date | string,
  records: ReadonlyArray<{
    reminder_type: ReminderType;
    expiry_date: string | Date;
    status: string;
    sent_at: Date | null;
  }>,
  now: Date = new Date(),
): ReminderStageEntry[] {
  const expiryIso = istDate(expiry);
  const today = istDate(now);
  const cycle = new Map(
    records
      .filter((r) => String(r.expiry_date).slice(0, 10) === expiryIso)
      .map((r) => [r.reminder_type, r]),
  );
  const order: ReminderType[] = [
    ...REMINDER_STAGES.map((s) => s.type),
    'expired',
  ];
  return order.map((type, index) => {
    const date = addDaysToIstDate(expiryIso, -REMINDER_DAYS[type]);
    const record = cycle.get(type);
    if (record) {
      const status = ['sent', 'failed', 'sending'].includes(record.status)
        ? (record.status as ReminderStageStatus)
        : 'failed';
      return { type, date, status, sent_at: record.sent_at ?? null };
    }
    const laterRecorded = order.slice(index + 1).some((t) => cycle.has(t));
    const status: ReminderStageStatus = laterRecorded
      ? 'skipped'
      : date < today
        ? 'missed'
        : 'upcoming';
    return { type, date, status, sent_at: null };
  });
}

/**
 * Next reminder still to be sent for an expiry date, with the IST date it
 * is scheduled for. `sent` holds the types already recorded for this cycle.
 */
export function nextReminder(
  expiry: Date | string,
  sent: ReadonlySet<ReminderType>,
  now: Date = new Date(),
): { type: ReminderType; date: string } | null {
  const expiryIso = istDate(expiry);
  const today = istDate(now);
  const order: ReminderType[] = [
    ...REMINDER_STAGES.map((s) => s.type),
    'expired',
  ];
  for (const type of order) {
    const date = addDaysToIstDate(expiryIso, -REMINDER_DAYS[type]);
    if (date >= today && !stagesFrom(type).some((t) => sent.has(t))) {
      return { type, date };
    }
  }
  return null;
}
