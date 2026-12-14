import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type ExtensionStatus = 'Pending' | 'Approved' | 'Rejected';

/**
 * A request to extend a Matrimony registration by 180 days. Approved rows
 * form the extension history; a profile can be extended many times.
 */
@Entity('matrimonial_extension_requests')
export class MatrimonialExtensionRequest {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  profile_id: number;

  @Column({ type: 'varchar', length: 20, default: 'Pending' })
  status: ExtensionStatus;

  /** 1 while Pending, null otherwise (unique with profile_id). */
  @Column({ type: 'tinyint', nullable: true, default: 1 })
  pending_lock: number | null;

  @Column({ type: 'varchar', length: 20, default: 'user' })
  request_source: 'user' | 'admin';

  @Column({ type: 'text', nullable: true })
  request_note: string | null;

  @Column({ type: 'datetime' })
  requested_at: Date;

  @Column({ type: 'int', default: 180 })
  extension_days: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  contribution_amount: string | null;

  @Column({ type: 'date', nullable: true })
  contribution_date: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  contribution_reference: string | null;

  @Column({ type: 'text', nullable: true })
  admin_notes: string | null;

  @Column({ type: 'datetime', nullable: true })
  previous_expiry_date: Date | null;

  @Column({ type: 'datetime', nullable: true })
  new_expiry_date: Date | null;

  @Column({ type: 'datetime', nullable: true })
  decided_at: Date | null;

  @Column({ type: 'int', nullable: true })
  decided_by_id: number | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  decided_by_name: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  confirmation_email_status: 'sent' | 'failed' | null;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
