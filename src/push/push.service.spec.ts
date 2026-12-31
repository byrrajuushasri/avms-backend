import { BadRequestException, HttpException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import * as webpush from 'web-push';

import { PushBroadcast } from './push-broadcast.entity';
import { PushSubscription } from './push-subscription.entity';
import { DAILY_BROADCAST_LIMIT, PushService } from './push.service';

jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn(),
}));

const sendNotification = webpush.sendNotification as jest.Mock;

function makeSubs(rows: Partial<PushSubscription>[] = []) {
  const qb = { innerJoin: jest.fn(), where: jest.fn(), andWhere: jest.fn(), getCount: jest.fn(), getMany: jest.fn() };
  qb.innerJoin.mockReturnValue(qb);
  qb.where.mockReturnValue(qb);
  qb.andWhere.mockReturnValue(qb);
  qb.getMany.mockResolvedValue(rows.filter((row) => row.matrimonial_id != null));
  qb.getCount.mockResolvedValue(rows.filter((row) => row.matrimonial_id != null).length);
  return {
    qb,
    findOne: jest.fn(async ({ where }: { where: Partial<PushSubscription> }) =>
      rows.find((row) => row.endpoint_hash === where.endpoint_hash) ?? null,
    ),
    find: jest.fn(async ({ where }: { where: Partial<PushSubscription> }) =>
      rows.filter((row) =>
        where.matrimonial_id !== undefined ? row.matrimonial_id === where.matrimonial_id : row.admin_id === where.admin_id,
      ),
    ),
    count: jest.fn(async () => 0),
    create: jest.fn((value: Partial<PushSubscription>) => ({ ...value })),
    save: jest.fn(async (value: Partial<PushSubscription>) => value),
    delete: jest.fn(async () => ({ affected: 1 })),
    createQueryBuilder: jest.fn(() => qb),
  };
}

function makeBroadcasts(sentInLastDay = 0) {
  return {
    count: jest.fn(async () => sentInLastDay),
    find: jest.fn(async () => []),
    create: jest.fn((value: Partial<PushBroadcast>) => ({ ...value })),
    save: jest.fn(async (value: Partial<PushBroadcast>) => ({ id: 1, ...value })),
  };
}

const makeService = (subs: ReturnType<typeof makeSubs>, broadcasts = makeBroadcasts()) =>
  new PushService(
    subs as unknown as Repository<PushSubscription>,
    broadcasts as unknown as Repository<PushBroadcast>,
  );

const validSub = { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'p-key', auth: 'a-key' } };
const message = { title: 'Meeting', body: 'Sunday 10 AM', audience: 'all', url: '/contact' };

describe('PushService', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    jest.clearAllMocks();
  });

  describe('without VAPID keys', () => {
    beforeEach(() => {
      delete process.env.VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
    });

    it('reports push as off and sends nothing', async () => {
      const subs = makeSubs([{ id: 1, matrimonial_id: 5, endpoint: 'https://x', p256dh: 'p', auth: 'a' }]);
      const service = makeService(subs);
      expect(service.config()).toEqual({ enabled: false, publicKey: null });
      await expect(service.sendToMember(5, { title: 't', body: 'b' })).resolves.toBe(0);
      expect(sendNotification).not.toHaveBeenCalled();
    });

    it('refuses subscriptions and admin messages', async () => {
      const service = makeService(makeSubs());
      await expect(service.subscribe({ matrimonialId: 5 }, validSub)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.broadcast('admin', message)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('with VAPID keys', () => {
    beforeEach(() => {
      process.env.VAPID_PUBLIC_KEY = 'public-key';
      process.env.VAPID_PRIVATE_KEY = 'private-key';
    });

    it('exposes the public key', () => {
      expect(makeService(makeSubs()).config()).toEqual({ enabled: true, publicKey: 'public-key' });
    });

    it('saves a member device', async () => {
      const subs = makeSubs();
      await makeService(subs).subscribe({ matrimonialId: 7 }, validSub, 'UA');
      expect(subs.save).toHaveBeenCalledWith(
        expect.objectContaining({ matrimonial_id: 7, admin_id: null, endpoint: validSub.endpoint, p256dh: 'p-key', auth: 'a-key', user_agent: 'UA' }),
      );
      expect(subs.save.mock.calls[0][0].endpoint_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('saves an admin test device', async () => {
      const subs = makeSubs();
      await makeService(subs).subscribe({ adminId: 3 }, validSub);
      expect(subs.save).toHaveBeenCalledWith(expect.objectContaining({ matrimonial_id: null, admin_id: 3 }));
    });

    it.each([
      ['non-https endpoint', { ...validSub, endpoint: 'http://push.example.com/abc' }],
      ['missing keys', { endpoint: validSub.endpoint }],
      ['not a URL', { ...validSub, endpoint: 'nope' }],
    ])('rejects %s', async (_label, sub) => {
      await expect(makeService(makeSubs()).subscribe({ matrimonialId: 7 }, sub)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('sends to every device of a member and forgets gone devices', async () => {
      const subs = makeSubs([
        { id: 1, matrimonial_id: 9, endpoint: 'https://a', p256dh: 'p', auth: 'a' },
        { id: 2, matrimonial_id: 9, endpoint: 'https://b', p256dh: 'p', auth: 'a' },
        { id: 3, matrimonial_id: 4, endpoint: 'https://c', p256dh: 'p', auth: 'a' },
      ]);
      sendNotification.mockResolvedValueOnce({}).mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));
      const sent = await makeService(subs).sendToMember(9, { title: 'Hi', body: 'There', url: '/x' });
      expect(sent).toBe(1);
      expect(sendNotification).toHaveBeenCalledTimes(2);
      expect(JSON.parse(sendNotification.mock.calls[0][1])).toEqual({ title: 'Hi', body: 'There', url: '/x' });
      expect(subs.delete).toHaveBeenCalledWith({ id: 2 });
    });

    it('never throws when sending to a member fails', async () => {
      const subs = makeSubs();
      subs.find.mockRejectedValueOnce(new Error('db down'));
      await expect(makeService(subs).sendToMember(1, { title: 't', body: 'b' })).resolves.toBe(0);
    });

    it('broadcasts to member devices, records the result', async () => {
      const subs = makeSubs([
        { id: 1, matrimonial_id: 9, endpoint: 'https://a', p256dh: 'p', auth: 'a' },
        { id: 2, matrimonial_id: 8, endpoint: 'https://b', p256dh: 'p', auth: 'a' },
        { id: 3, admin_id: 1, matrimonial_id: null, endpoint: 'https://c', p256dh: 'p', auth: 'a' },
      ]);
      sendNotification.mockResolvedValue({});
      const broadcasts = makeBroadcasts(0);
      const result = await makeService(subs, broadcasts).broadcast('admin@x', { ...message, audience: 'female' });
      expect(result).toEqual({ id: 1, sent: 2, total: 2 });
      expect(subs.qb.andWhere).toHaveBeenCalledWith("LOWER(m.gender) = 'female'");
      expect(broadcasts.save).toHaveBeenLastCalledWith(expect.objectContaining({ sent_count: 2, device_count: 2, audience: 'female', is_test: false }));
    });

    it(`stops after ${DAILY_BROADCAST_LIMIT} messages in 24 hours`, async () => {
      const service = makeService(makeSubs(), makeBroadcasts(DAILY_BROADCAST_LIMIT));
      await expect(service.broadcast('admin', message)).rejects.toBeInstanceOf(HttpException);
      expect(sendNotification).not.toHaveBeenCalled();
    });

    it.each([
      ['empty title', { ...message, title: '  ' }],
      ['long message', { ...message, body: 'x'.repeat(161) }],
      ['unknown audience', { ...message, audience: 'everyone' }],
      ['outside page', { ...message, url: 'https://evil.example' }],
    ])('rejects %s', async (_label, input) => {
      await expect(makeService(makeSubs()).broadcast('admin', input)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('sends a test only to the admin devices', async () => {
      const subs = makeSubs([
        { id: 1, matrimonial_id: 9, endpoint: 'https://a', p256dh: 'p', auth: 'a' },
        { id: 2, admin_id: 3, matrimonial_id: null, endpoint: 'https://b', p256dh: 'p', auth: 'a' },
      ]);
      sendNotification.mockResolvedValue({});
      const result = await makeService(subs).sendTest(3, 'admin', message);
      expect(result).toEqual({ sent: 1, total: 1 });
      expect(sendNotification.mock.calls[0][0].endpoint).toBe('https://b');
    });

    it('asks the admin to turn on test alerts first', async () => {
      await expect(makeService(makeSubs()).sendTest(3, 'admin', message)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('alerts admin devices only', async () => {
      const subs = makeSubs();
      subs.qb.getMany.mockResolvedValue([{ id: 2, admin_id: 3, matrimonial_id: null, endpoint: 'https://b', p256dh: 'p', auth: 'a' }]);
      sendNotification.mockResolvedValue({});
      const sent = await makeService(subs).notifyAdmins({ title: 'New', body: 'X', url: '/admin/matrimony' });
      expect(sent).toBe(1);
      expect(subs.qb.where).toHaveBeenCalledWith('s.admin_id IS NOT NULL');
      expect(JSON.parse(sendNotification.mock.calls[0][1] as string).url).toBe('/admin/matrimony');
    });

    it('never throws when the admin alert fails', async () => {
      const subs = makeSubs();
      subs.qb.getMany.mockRejectedValue(new Error('db down'));
      await expect(makeService(subs).notifyAdmins({ title: 'New', body: 'X' })).resolves.toBe(0);
    });
  });
});
