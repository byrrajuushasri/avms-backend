import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { MatrimonyRegistrationsService } from './matrimony-registrations.service';

/**
 * Daily registration validity job (Asia/Kolkata): marks expired
 * registrations and sends the 30/15/7/3/1-day and expiry reminders.
 *
 * Runs twice a day so a restart during the morning run is covered; the
 * reminder table's unique key makes repeat runs send nothing twice.
 *
 * Disabled unless MATRIMONY_EXPIRY_JOB=on, so a local or test server
 * pointed at a copy of real data never emails real users.
 */
@Injectable()
export class MatrimonyExpiryScheduler {
  private readonly logger = new Logger(MatrimonyExpiryScheduler.name);
  private running = false;

  constructor(private readonly service: MatrimonyRegistrationsService) {}

  static isEnabled() {
    return (
      String(process.env.MATRIMONY_EXPIRY_JOB || '')
        .trim()
        .toLowerCase() === 'on'
    );
  }

  @Cron('0 9,18 * * *', {
    name: 'matrimony-registration-validity',
    timeZone: 'Asia/Kolkata',
  })
  async handleDailyRun() {
    if (!MatrimonyExpiryScheduler.isEnabled()) {
      this.logger.log('Skipped: set MATRIMONY_EXPIRY_JOB=on to enable.');
      return;
    }
    if (this.running) return;
    this.running = true;
    try {
      await this.service.runDaily();
    } catch (error) {
      this.logger.error(
        `Daily validity job failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }
}
