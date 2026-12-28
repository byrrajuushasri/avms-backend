import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';

import { MatrimonialUsersModule } from './matrimonial-users/matrimonial-users.module';
import { MembershipRegisterModule } from './membership-register/membership-register.module';
import { UsersModule } from './users/users.module';
import { MembershipModule } from './membership/membership.module';
import { NewsModule } from './news/news.module';
import { ExecutiveBodiesModule } from './executive-bodies/executive-bodies.module';
import { LocationsModule } from './locations/locations.module';
import { TemplesModule } from './temples/temples.module';
import { TempleEventsModule } from './temple-events/temple-events.module';
import { SatramsModule } from './satrams/satrams.module';
import { AuthModule } from './auth/auth.module';
import { MailModule } from './mail/mail.module';
import { EmailModule } from './email/email.module';
import { ContactMessagesModule } from './contact-messages/contact-messages.module';
import { StorageModule } from './storage/storage.module';
import { ActivityLogsModule } from './activity-logs/activity-logs.module';
import { TrafficModule } from './traffic/traffic.module';
import { MatrimonyRegistrationsModule } from './matrimony-registrations/matrimony-registrations.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),

    ScheduleModule.forRoot(),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],

      useFactory: (configService: ConfigService) => ({
        type: 'mysql',

        url: configService.get<string>('DATABASE_URL'),

        autoLoadEntities: true,

        synchronize: false,
      }),
    }),

    MatrimonialUsersModule,
    MembershipRegisterModule,
    UsersModule,
    MembershipModule,
    NewsModule,
    ExecutiveBodiesModule,
    LocationsModule,
    TemplesModule,
    TempleEventsModule,
    SatramsModule,
    AuthModule,
    MailModule,
    EmailModule,
    ContactMessagesModule,
    StorageModule,
    ActivityLogsModule,
    TrafficModule,
    MatrimonyRegistrationsModule,
  ],
})
export class AppModule {}
