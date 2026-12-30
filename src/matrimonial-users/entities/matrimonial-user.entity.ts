import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  Index,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

// Unique email: see database/migrations/20261213_separate_matrimony_from_membership.sql
@Entity('matrimonial')
@Index('UQ_matrimonial_email', ['email'], { unique: true })
export class MatrimonialUser {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    type: 'varchar',
    length: 50,
    unique: true,
    nullable: true,
  })
  member_id: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  full_name: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  surname: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  mobile: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  gender: string | null;

  @Column({ type: 'date', nullable: true })
  date_of_birth: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  occupation: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  gotram: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  location: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  photo: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  profile_category: string | null;

  // =========================================================
  // MARITAL STATUS
  // =========================================================

  @Column({
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  marital_status: string | null;

  // =========================================================
  // NUMBER OF CHILDREN
  // =========================================================

  @Column({
    type: 'int',
    nullable: true,
  })
  number_of_children: number | null;

  // =========================================================
  // PREVIOUS MARRIAGE CONDITIONS
  // =========================================================

  @Column({
    type: 'text',
    nullable: true,
  })
  previous_marriage_conditions: string | null;

  // =========================================================
  // PHYSICAL STATUS
  // =========================================================

  @Column({
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  physical_status: string | null;

  // =========================================================
  // FAMILY STATUS
  // =========================================================

  @Column({
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  family_status: string | null;

  // =========================================================
  // ADDITIONAL DETAILS
  // =========================================================

  @Column({
    type: 'text',
    nullable: true,
  })
  additional_details: string | null;

  @Column({
    type: 'varchar',
    length: 150,
  })
  father_name: string;

  @Column({
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  mother_name: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  father_gotram: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  mother_gotram: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  grandmother_gotram: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  nakshatram: string | null;

  @Column({
    type: 'int',
    nullable: true,
  })
  padham: number | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  rasi: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  color: string | null;

  @Column({
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  height: string | null;

  @Column({
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  education: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  annual_income: string | null;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  password: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  address: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  family_details: string | null;

  // =========================================================
  // FATHER OCCUPATION
  // =========================================================

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  father_occupation: string | null;

  // =========================================================
  // MOTHER OCCUPATION
  // =========================================================

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  mother_occupation: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  brother_details: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  sister_details: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  property_details: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  preferred_requirements: string | null;

  @Column({
    type: 'varchar',
    length: 30,
    nullable: true,
    default: 'Pending',
  })
  status: string | null;

  @Column({
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  preference_name: string | null;

  @Column({
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  preference_phone: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  preference_area: string | null;
  @Column({
    type: 'datetime',
    nullable: true,
  })
  approved_at: Date | null;

  @Column({
    type: 'datetime',
    nullable: true,
  })
  expiry_date: Date | null;
  @Column('tinyint', {
    default: 0,
  })
  consent: number;

  /** Test (sandbox) profile: hidden from real members, sees only test profiles. */
  @Column({ type: 'boolean', default: false })
  is_test: boolean;

  @CreateDateColumn({
    type: 'timestamp',
  })
  created_at: Date;

  @UpdateDateColumn({
    type: 'timestamp',
  })
  updated_at: Date;
}
