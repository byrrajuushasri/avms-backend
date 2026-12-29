import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';

import { SiteVisit } from './site-visit.entity';
import { TrafficController } from './traffic.controller';
import { TrafficService } from './traffic.service';

@Module({
  // JwtModule: reads the member's token on public visits (secret passed per call).
  imports: [TypeOrmModule.forFeature([SiteVisit]), JwtModule.register({})],
  controllers: [TrafficController],
  providers: [TrafficService],
})
export class TrafficModule {}
