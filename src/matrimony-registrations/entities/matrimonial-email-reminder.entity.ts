import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export const REMINDER_TYPES = [
  '30_days',
  '15_days',
  '7_days',
  '3_days',
  '1_day',
  'expired',
] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];
export type ReminderStatus = 'sending' | 'sent' | 'failed';

/** One expiry reminder email for one expiry cycle of a profile. */
@Entity('matrimonial_email_reminders')
export class MatrimonialEmailReminder {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  profile_id: number;

  @Column({ type: 'varchar', length: 50, nullable: true })
  member_id: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 20 })
  reminder_type: ReminderType;

  /** Expiry date (IST, YYYY-MM-DD) the reminder refers to. */
  @Column({ type: 'date' })
  expiry_date: string;

  @Column({ type: 'varchar', length: 20 })
  status: ReminderStatus;

  @Column({ type: 'varchar', length: 500, nullable: true })
  failure_reason: string | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'varchar', length: 20, default: 'auto' })
  triggered_by: 'auto' | 'manual';

  @Column({ type: 'datetime', nullable: true })
  sent_at: Date | null;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
