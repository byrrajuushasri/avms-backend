import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * POST /auth/matrimony/login
 *
 * `email` is the Matrimony account email. `login` is accepted as an alias
 * for older website builds that posted `{ login, password }`.
 */
export class MatrimonyLoginDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  login?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  password: string;
}
