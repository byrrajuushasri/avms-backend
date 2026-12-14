import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ActivityLogsModule } from '../activity-logs/activity-logs.module';
import { AuthModule } from '../auth/auth.module';
import { EmailModule } from '../email/email.module';
import { MatrimonialUser } from '../matrimonial-users/entities/matrimonial-user.entity';
import { MatrimonialEmailReminder } from './entities/matrimonial-email-reminder.entity';
import { MatrimonialExtensionRequest } from './entities/matrimonial-extension-request.entity';
import { MatrimonyRegistrationsController } from './matrimony-registrations.controller';
import { MatrimonyExpiryScheduler } from './matrimony-registrations.scheduler';
import { MatrimonyRegistrationsService } from './matrimony-registrations.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MatrimonialUser,
      MatrimonialExtensionRequest,
      MatrimonialEmailReminder,
    ]),
    EmailModule,
    ActivityLogsModule,
    AuthModule,
  ],
  controllers: [MatrimonyRegistrationsController],
  providers: [MatrimonyRegistrationsService, MatrimonyExpiryScheduler],
})
export class MatrimonyRegistrationsModule {}
