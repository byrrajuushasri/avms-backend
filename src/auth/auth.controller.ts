import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import type { Request } from 'express';

import { AuthService } from './auth.service';
import { MatrimonyLoginDto } from './dto/matrimony-login.dto';

import { JwtAuthGuard } from './jwt-auth.guard';

import { Roles } from './roles.decorator';

import { RolesGuard } from './roles.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  // =========================================================
  // LOGIN
  // POST /auth/login
  // =========================================================

  @Post('login')
  async login(
    @Req() req: Request,
    @Body()
    body: {
      login: string;
      password: string;
    },
  ) {
    return this.authService.login(
      body.login,
      body.password,
      req.ip || req.socket.remoteAddress || null,
    );
  }

  // =========================================================
  // MATRIMONY LOGIN (email + password, Matrimony accounts only)
  // POST /auth/matrimony/login
  // =========================================================

  @Post('matrimony/login')
  @HttpCode(200)
  async matrimonyLogin(@Req() req: Request, @Body() body: MatrimonyLoginDto) {
    return this.authService.matrimonyLogin(
      body.email ?? body.login ?? '',
      body.password,
      req.ip || req.socket.remoteAddress || null,
    );
  }

  // =========================================================
  // ADMIN APP: SWITCH TO MALE / FEMALE (TEST) PROFILE
  // POST /auth/admin/view-as   body: { gender: "male" | "female" }
  // =========================================================

  @Post('admin/view-as')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('super_admin')
  async adminViewAs(@Req() req: Request, @Body() body: { gender?: string }) {
    return this.authService.adminViewAs(
      req.user,
      body?.gender ?? '',
      req.ip || req.socket.remoteAddress || null,
    );
  }

  // =========================================================
  // SIGN IN WITH GOOGLE (Matrimony accounts only)
  // POST /auth/google   body: { credential }  (Google ID token)
  // =========================================================

  @Post('google')
  @HttpCode(200)
  async googleLogin(@Req() req: Request, @Body() body: { credential?: string }) {
    return this.authService.googleLogin(
      body?.credential ?? '',
      req.ip || req.socket.remoteAddress || null,
    );
  }

  // =========================================================
  // REQUEST PASSWORD RESET
  // POST /auth/forgot-password
  // =========================================================

  @Post('forgot-password')
  async forgotPassword(
    @Req() req: Request,
    @Body()
    body: {
      email: string;
    },
  ) {
    return this.authService.requestPasswordReset(
      body.email,
      req.ip || req.socket.remoteAddress || null,
    );
  }

  // =========================================================
  // RESET PASSWORD USING A ONE-TIME EMAIL TOKEN
  // POST /auth/reset-password
  // =========================================================

  @Post('reset-password')
  async resetPassword(
    @Req() req: Request,
    @Body()
    body: {
      token: string;
      password: string;
    },
  ) {
    return this.authService.resetPassword(
      body.token,
      body.password,
      req.ip || req.socket.remoteAddress || null,
    );
  }

  // =========================================================
  // CURRENT USER
  // GET /auth/me
  // =========================================================

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@Req() req: Request) {
    const user = req.user as any;

    return this.authService.getProfile(
      user.id,
      user.account_type,
      user.matrimonial_id,
    );
  }
  // =========================================================
  // FIRST SUPER ADMIN PASSWORD BOOTSTRAP
  // TEMPORARY - REMOVE AFTER FIRST PASSWORD IS CREATED
  // PATCH /auth/bootstrap-password/1
  // =========================================================

  @Patch('bootstrap-password/:id')
  async bootstrapPassword(
    @Param('id', ParseIntPipe) id: number,

    @Body()
    body: {
      password: string;
    },
  ) {
    return this.authService.bootstrapPassword(id, body.password);
  }
  // =========================================================
  // SUPER ADMIN CREATE PASSWORD
  //
  // PATCH /auth/members/25/password
  // =========================================================

  @Patch('members/:id/password')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('super_admin')
  async createPassword(
    @Param('id', ParseIntPipe)
    id: number,

    @Body()
    body: {
      password: string;
    },
  ) {
    return this.authService.createPassword(id, body.password);
  }

  // =========================================================
  // SUPER ADMIN UPDATE ROLE
  //
  // PATCH /auth/members/25/role
  // =========================================================

  @Patch('members/:id/role')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('super_admin')
  async updateRole(
    @Param('id', ParseIntPipe)
    id: number,

    @Body()
    body: {
      role: string;
    },
  ) {
    return this.authService.updateRole(id, body.role);
  }

  // =========================================================
  // LOGGED-IN USER CHANGE OWN PASSWORD
  //
  // PATCH /auth/change-password
  // =========================================================

  @Patch('change-password')
  @UseGuards(JwtAuthGuard)
  async changeMyPassword(
    @Req() req: Request,

    @Body()
    body: {
      currentPassword: string;
      newPassword: string;
    },
  ) {
    const user = req.user as any;

    return this.authService.changeMyPassword(
      user.id,
      body.currentPassword,
      body.newPassword,
      user.account_type,
      user.matrimonial_id,
    );
  }
}
