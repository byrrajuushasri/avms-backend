import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** See database/migrations/20261228_create_site_visits.sql. */
@Entity('site_visits')
export class SiteVisit {
  @PrimaryGeneratedColumn()
  id: number;

  /** 'landing' (first page of a session) or 'register' (registration page). */
  @Column({ type: 'varchar', length: 20 })
  kind: string;

  /** Instagram, WhatsApp, Google, Facebook, QR Poster, Direct, ... */
  @Column({ type: 'varchar', length: 40 })
  source: string;

  @Column({ type: 'varchar', length: 255 })
  path: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  referrer_host: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  utm_source: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  utm_campaign: string | null;

  /** mobile, tablet or desktop. */
  @Column({ type: 'varchar', length: 10 })
  device: string;

  /** IP with the last part removed, e.g. 49.205.18.x. */
  @Column({ type: 'varchar', length: 45, nullable: true })
  ip_masked: string | null;

  /** SHA-256 of the full IP, only for counting unique visitors. */
  @Column({ type: 'char', length: 64, nullable: true })
  ip_hash: string | null;

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  created_at: Date;
}
