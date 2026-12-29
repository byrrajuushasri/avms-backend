import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** A message an admin sent from "Send Notification". See 20261230_create_push_subscriptions.sql. */
@Entity('push_broadcasts')
export class PushBroadcast {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 80 })
  title: string;

  @Column({ type: 'varchar', length: 200 })
  body: string;

  /** all | male | female | test */
  @Column({ type: 'varchar', length: 10 })
  audience: string;

  @Column({ type: 'varchar', length: 100 })
  url: string;

  @Column({ type: 'boolean', default: false })
  is_test: boolean;

  @Column({ type: 'int', default: 0 })
  device_count: number;

  @Column({ type: 'int', default: 0 })
  sent_count: number;

  @Column({ type: 'varchar', length: 120, nullable: true })
  sent_by: string | null;

  @CreateDateColumn()
  created_at: Date;
}
