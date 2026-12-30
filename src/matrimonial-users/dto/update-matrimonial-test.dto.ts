import { IsBoolean } from 'class-validator';

/** PUT /matrimonial-users/:id/test (admin only) */
export class UpdateMatrimonialTestDto {
  @IsBoolean()
  is_test: boolean;
}
