import {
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
import { diskStorage } from 'multer';
import { extname } from 'path';

import { MatrimonialUsersService } from './matrimonial-users.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { MatrimonialProfileOwnerGuard } from './matrimonial-profile-owner.guard';
import { getActivityLogContext } from '../activity-logs/activity-log-context';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';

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
    FileInterceptor('photo', {
      storage: diskStorage({
        destination: './uploads/matrimonial',

        filename: (req, file, callback) => {
          const uniqueName =
            `${Date.now()}-${Math.round(Math.random() * 1e9)}` +
            extname(file.originalname);

          callback(null, uniqueName);
        },
      }),

      fileFilter: (req, file, callback) => {
        if (!file.mimetype.startsWith('image/')) {
          return callback(new Error('Only image files are allowed'), false);
        }

        callback(null, true);
      },

      limits: {
        fileSize: 5 * 1024 * 1024,
      },
    }),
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
  // CHECK MEMBER
  // =========================================================

  @Post('check-member')
  async checkMember(
    @Body()
    data: {
      mobile?: string;
      email?: string;
    },
  ) {
    return this.matrimonialUsersService.checkMember(data);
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

    return this.matrimonialUsersService.sendInterestRequest(id, user);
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

  @Get('admin/request-counts')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('super_admin', 'sangam_admin')
  getAdminRequestCounts() {
    return this.matrimonialUsersService.getAdminRequestCounts();
  }

  @Post(':id/send-reminder')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('super_admin', 'sangam_admin')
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

    return this.matrimonialUsersService.acceptInterestRequest(requestId, user);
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

  @UseGuards(OptionalJwtAuthGuard)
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
  @UseGuards(OptionalJwtAuthGuard)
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
  // UPDATE MATRIMONIAL USER
  // =========================================================

  @Put(':id/my-profile')
  @UseGuards(JwtAuthGuard, MatrimonialProfileOwnerGuard)
  @UseInterceptors(
    FileInterceptor('photo', {
      storage: diskStorage({
        destination: './uploads/matrimonial',
        filename: (req, file, callback) => {
          const uniqueName =
            `${Date.now()}-${Math.round(Math.random() * 1e9)}` +
            extname(file.originalname);

          callback(null, uniqueName);
        },
      }),
      fileFilter: (req, file, callback) => {
        if (!file.mimetype.startsWith('image/')) {
          return callback(new Error('Only image files are allowed'), false);
        }

        callback(null, true);
      },
      limits: {
        fileSize: 5 * 1024 * 1024,
      },
    }),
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
  @UseGuards(OptionalJwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('photo', {
      storage: diskStorage({
        destination: './uploads/matrimonial',

        filename: (req, file, callback) => {
          const uniqueName =
            `${Date.now()}-${Math.round(Math.random() * 1e9)}` +
            extname(file.originalname);

          callback(null, uniqueName);
        },
      }),

      fileFilter: (req, file, callback) => {
        if (!file.mimetype.startsWith('image/')) {
          return callback(new Error('Only image files are allowed'), false);
        }

        callback(null, true);
      },

      limits: {
        fileSize: 5 * 1024 * 1024,
      },
    }),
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
  @UseGuards(OptionalJwtAuthGuard)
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
