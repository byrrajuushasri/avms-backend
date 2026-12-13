import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';

import { ActivityLog } from './activity-log.entity';
import type { ActivityLogInput } from './activity-log.types';

/** Module used for actions performed by Matrimony users themselves. */
export const MATRIMONY_USER_MODULE = 'matrimony-user';

export type ActivityLogFilters = {
  /** admin: everything except Matrimony user actions; matrimony-user: only those. */
  scope?: 'all' | 'admin' | 'matrimony-user';
  module?: string;
  action?: string;
  search?: string;
  /** Inclusive dates, YYYY-MM-DD. */
  from?: string;
  to?: string;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

@Injectable()
export class ActivityLogsService {
  constructor(
    @InjectRepository(ActivityLog)
    private readonly activityLogRepository: Repository<ActivityLog>,
  ) {}

  async record(input: ActivityLogInput): Promise<ActivityLog> {
    const log = this.activityLogRepository.create({
      user_id: input.userId ?? null,
      user_name: input.userName?.slice(0, 150) ?? null,
      action: input.action.slice(0, 100),
      module: input.module.slice(0, 100),
      description: input.description,
      ip_address: input.ipAddress?.slice(0, 50) ?? null,
    });

    return this.activityLogRepository.save(log);
  }

  private applyFilters(
    query: SelectQueryBuilder<ActivityLog>,
    filters: ActivityLogFilters,
  ) {
    // Older self-registrations were stored under "matrimony" with no admin
    // user; they are Matrimony user actions too.
    const userAction =
      "(log.module = :userModule OR (log.module = 'matrimony' AND log.action = 'registration' AND log.user_id IS NULL))";
    if (filters.scope === 'matrimony-user') {
      query.andWhere(userAction, { userModule: MATRIMONY_USER_MODULE });
    } else if (filters.scope === 'admin') {
      query.andWhere(`NOT ${userAction}`, { userModule: MATRIMONY_USER_MODULE });
    }
    if (filters.module) {
      query.andWhere('log.module = :module', { module: filters.module.slice(0, 100) });
    }
    if (filters.action) {
      query.andWhere('log.action = :action', { action: filters.action.slice(0, 100) });
    }
    const search = filters.search?.trim().slice(0, 100);
    if (search) {
      const term = `%${search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
      query.andWhere(
        new Brackets((where) => {
          where
            .where('log.user_name LIKE :term', { term })
            .orWhere('log.description LIKE :term', { term })
            .orWhere('log.ip_address LIKE :term', { term })
            .orWhere('log.action LIKE :term', { term });
        }),
      );
    }
    if (filters.from && DATE_PATTERN.test(filters.from)) {
      query.andWhere('log.created_at >= :from', { from: `${filters.from} 00:00:00` });
    }
    if (filters.to && DATE_PATTERN.test(filters.to)) {
      query.andWhere('log.created_at <= :to', { to: `${filters.to} 23:59:59` });
    }
    return query;
  }

  async findLatest(page = 1, limit = 10, filters: ActivityLogFilters = {}) {
    const safePage = Math.max(page, 1);
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const [items, total] = await this.applyFilters(
      this.activityLogRepository.createQueryBuilder('log'),
      filters,
    )
      .orderBy('log.created_at', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .take(safeLimit)
      .skip((safePage - 1) * safeLimit)
      .getManyAndCount();

    return {
      items,
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  /** Distinct modules and actions for filter menus, plus headline counts. */
  async getFacets() {
    const distinct = async (column: 'module' | 'action') =>
      (
        await this.activityLogRepository
          .createQueryBuilder('log')
          .select(`DISTINCT log.${column}`, 'value')
          .orderBy('value', 'ASC')
          .getRawMany<{ value: string }>()
      )
        .map((row) => row.value)
        .filter(Boolean);

    const since = (days: number) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (days - 1));
      return date;
    };
    const count = (days: number, extra?: (q: SelectQueryBuilder<ActivityLog>) => void) => {
      const query = this.activityLogRepository
        .createQueryBuilder('log')
        .where('log.created_at >= :since', { since: since(days) });
      extra?.(query);
      return query.getCount();
    };

    const [modules, actions, total, today, last7Days, matrimonyUsers7d, failedLogins7d] =
      await Promise.all([
        distinct('module'),
        distinct('action'),
        this.activityLogRepository.count(),
        count(1),
        count(7),
        count(7, (q) => q.andWhere('log.module = :m', { m: MATRIMONY_USER_MODULE })),
        count(7, (q) => q.andWhere('log.action = :a', { a: 'login_failed' })),
      ]);

    return {
      modules,
      actions,
      summary: { total, today, last7Days, matrimonyUsers7d, failedLogins7d },
    };
  }
}
