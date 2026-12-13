import { IsIn, IsString } from 'class-validator';

export const MATRIMONIAL_STATUSES = [
  'Pending',
  'Approved',
  'Rejected',
  'Inactive',
] as const;

/** PUT /matrimonial-users/:id/status (admin only) */
export class UpdateMatrimonialStatusDto {
  @IsString()
  @IsIn(MATRIMONIAL_STATUSES)
  status: (typeof MATRIMONIAL_STATUSES)[number];
}
