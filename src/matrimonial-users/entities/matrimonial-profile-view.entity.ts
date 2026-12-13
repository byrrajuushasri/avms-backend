import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * One row each time a Matrimony user opens another user's full profile.
 * Owners viewing their own profile and admins are not recorded.
 *
 * Table: database/migrations/20261214_create_matrimonial_profile_views.sql
 */
@Entity('matrimonial_profile_views')
@Index('idx_matrimonial_profile_views_viewed', ['viewed_profile_id'])
@Index('idx_matrimonial_profile_views_created', ['created_at'])
export class MatrimonialProfileView {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  viewer_profile_id: number;

  @Column({ type: 'int' })
  viewed_profile_id: number;

  @CreateDateColumn({ type: 'timestamp' })
  created_at: Date;
}
