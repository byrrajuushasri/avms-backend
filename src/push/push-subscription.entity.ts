import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** See database/migrations/20261230_create_push_subscriptions.sql. */
@Entity('push_subscriptions')
export class PushSubscription {
  @PrimaryGeneratedColumn()
  id: number;

  /** The Matrimony member this device belongs to (null for an admin test device). */
  @Column({ type: 'int', nullable: true })
  matrimonial_id: number | null;

  /** The admin who registered this device for test messages. */
  @Column({ type: 'int', nullable: true })
  admin_id: number | null;

  @Column({ type: 'text' })
  endpoint: string;

  /** SHA-256 of endpoint (unique; endpoint itself is too long to index). */
  @Column({ type: 'char', length: 64 })
  endpoint_hash: string;

  @Column({ type: 'varchar', length: 255 })
  p256dh: string;

  @Column({ type: 'varchar', length: 255 })
  auth: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  user_agent: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
