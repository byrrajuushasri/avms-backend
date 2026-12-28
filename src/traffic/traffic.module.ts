import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { SiteVisit } from './site-visit.entity';
import { TrafficController } from './traffic.controller';
import { TrafficService } from './traffic.service';

@Module({
  imports: [TypeOrmModule.forFeature([SiteVisit])],
  controllers: [TrafficController],
  providers: [TrafficService],
})
export class TrafficModule {}
