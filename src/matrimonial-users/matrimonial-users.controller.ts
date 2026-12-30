import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';

import { FileInterceptor } from '@nestjs/platform-express';

import { MatrimonialUsersService } from './matrimonial-users.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { MatrimonialProfileOwnerGuard } from './matrimonial-profile-owner.guard';
import { getActivityLogContext } from '../activity-logs/activity-log-context';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UpdateMatrimonialStatusDto } from './dto/update-matrimonial-status.dto';
import { UpdateMatrimonialTestDto } from './dto/update-matrimonial-test.dto';

// Photos are kept in memory and uploaded to the storage bucket (same as
// Membership). The server disk is not used: on Railway it is wiped on
// every deploy/restart, which made Matrimony photos disappear.
const photoUploadOptions = {
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (
    req: Express.Request,
    file: Express.Multer.File,
    callback: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      callback(null, true);
    } else {
      callback(
        new BadRequestException('Only JPG, JPEG, PNG or WEBP images are allowed'),
        false,
      );
    }
  },
};

/** Roles that can manage Matrimony profiles (matches the admin sidebar). */
const MATRIMONY_ADMIN_ROLES = ['super_admin', 'sangam_admin'];

@Controller('matrimonial-users')
export class MatrimonialUsersController {
  constructor(
    private readonly matrimonialUsersService: MatrimonialUsersService,
  ) {}

  // =========================================================
  // REGISTER MATRIMONIAL USER
  // =========================================================

  @Post('register')
  @UseGuards(OptionalJwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('photo', photoUploadOptions),
  )
  async register(
    @Req() req: Request,
    @Body()
    data: any,

    @UploadedFile()
    photo?: Express.Multer.File,
  ) {
    console.log('========== REGISTER PHOTO ==========');

    console.log('Photo:', photo?.filename || 'No photo');

    return this.matrimonialUsersService.register(
      data,
      photo,
      getActivityLogContext(req),
    );
  }

  // =========================================================
  // GET ALL MATRIMONIAL USERS
  // =========================================================

  @Get()
  @UseGuards(JwtAuthGuard)
  async findAll(@Req() req: Request) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      gender?: 'Male' | 'Female';
      member_id?: string;
      role?: string;
    };

    return this.matrimonialUsersService.findAll(user);
  }

  @Post(':id/request')
  @UseGuards(JwtAuthGuard)
  async sendInterestRequest(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
    };

    return this.matrimonialUsersService.sendInterestRequest(
      id,
      user,
      getActivityLogContext(req).ipAddress,
    );
  }

  @Get('requests/received')
  @UseGuards(JwtAuthGuard)
  async getReceivedRequests(@Req() req: Request) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
    };

    return this.matrimonialUsersService.getReceivedRequests(user);
  }

  @Get('requests/sent')
  @UseGuards(JwtAuthGuard)
  async getSentRequests(@Req() req: Request) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
    };

    return this.matrimonialUsersService.getSentRequests(user);
  }

  @Get('admin/invitations')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  getAdminInvitations() {
    return this.matrimonialUsersService.getAdminInvitations();
  }

  @Get('admin/profile-views')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  getAdminProfileViews() {
    return this.matrimonialUsersService.getAdminProfileViews();
  }

  @Get('admin/request-counts')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  getAdminRequestCounts() {
    return this.matrimonialUsersService.getAdminRequestCounts();
  }

  @Post(':id/send-reminder')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  sendRequestReminder(@Param('id', ParseIntPipe) id: number) {
    return this.matrimonialUsersService.sendRequestReminder(id);
  }

  @Put('requests/:requestId/accept')
  @UseGuards(JwtAuthGuard)
  async acceptInterestRequest(
    @Param('requestId', ParseIntPipe) requestId: number,
    @Req() req: Request,
  ) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
    };

    return this.matrimonialUsersService.acceptInterestRequest(
      requestId,
      user,
      getActivityLogContext(req).ipAddress,
    );
  }

  @Get('connections')
  @UseGuards(JwtAuthGuard)
  async getConnections(@Req() req: Request) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
    };

    return this.matrimonialUsersService.getConnections(user);
  }

  // =========================================================
  // GET SINGLE MATRIMONIAL USER
  // =========================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req: Request) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
      member_id?: string;
      role?: string;
    };

    return this.matrimonialUsersService.findOne(id, user);
  }

  // =========================================================
  // APPROVE MATRIMONIAL PROFILE
  // =========================================================
  //
  // IMPORTANT:
  //
  // Admin clicks Approve
  //        ↓
  // PUT /matrimonial-users/:id/approve
  //        ↓
  // status = Approved
  //        ↓
  // approved_at = current date/time
  //        ↓
  // expiry_date = +99 days
  //        ↓
  // Resend email
  //
  // =========================================================

  @Put(':id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  async approve(
    @Param('id', ParseIntPipe)
    id: number,
    @Req() req: Request,
  ) {
    console.log('========== APPROVE MATRIMONIAL ==========');

    console.log('Matrimonial ID:', id);

    return this.matrimonialUsersService.approve(
      id,
      getActivityLogContext(req),
    );
  }

  // =========================================================
  // SET STATUS (Approve / Reject / Deactivate / Pending)
  // PUT /matrimonial-users/:id/status   body: { status }
  // =========================================================

  @Put(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  async setStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateMatrimonialStatusDto,
    @Req() req: Request,
  ) {
    return this.matrimonialUsersService.setStatus(
      id,
      body.status,
      getActivityLogContext(req),
    );
  }

  // =========================================================
  // PUT /matrimonial-users/:id/test   body: { is_test }
  // =========================================================

  @Put(':id/test')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  async setTestProfile(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateMatrimonialTestDto,
    @Req() req: Request,
  ) {
    return this.matrimonialUsersService.setTestProfile(
      id,
      body.is_test,
      getActivityLogContext(req),
    );
  }

  // =========================================================
  // UPDATE MATRIMONIAL USER
  // =========================================================

  @Put(':id/my-profile')
  @UseGuards(JwtAuthGuard, MatrimonialProfileOwnerGuard)
  @UseInterceptors(
    FileInterceptor('photo', photoUploadOptions),
  )
  async updateOwnProfile(
    @Param('id', ParseIntPipe) id: number,
    @Body() data: any,
    @UploadedFile() photo: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    const user = req.user as {
      account_type?: string;
      matrimonial_id?: number;
    };

    return this.matrimonialUsersService.updateOwnProfile(
      id,
      data,
      photo,
      user,
      getActivityLogContext(req),
    );
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  @UseInterceptors(
    FileInterceptor('photo', photoUploadOptions),
  )
  async update(
    @Param('id', ParseIntPipe)
    id: number,

    @Body()
    data: any,

    @Req() req: Request,
    @UploadedFile()
    photo?: Express.Multer.File,
  ) {
    console.log('========== UPDATE PHOTO ==========');

    console.log('Matrimonial ID:', id);

    console.log('Uploaded Photo:', photo?.filename || 'NO PHOTO');

    return this.matrimonialUsersService.update(
      id,
      data,
      photo,
      getActivityLogContext(req),
    );
  }

  // =========================================================
  // DELETE MATRIMONIAL USER
  // =========================================================

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...MATRIMONY_ADMIN_ROLES)
  async remove(
    @Param('id', ParseIntPipe)
    id: number,
    @Req() req: Request,
  ) {
    return this.matrimonialUsersService.remove(
      id,
      getActivityLogContext(req),
    );
  }
}
