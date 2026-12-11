import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import { io, Socket as ClientSocket } from 'socket.io-client';
import { SocketSessionService } from '../shared/socket/socket-session.module';
import { RedisService } from '../shared/redis/redis.service';
import { NotificationsGateway } from '../modules/notifications/gateways/notifications.gateway';
import { AuctionsGateway } from '../modules/auctions/auctions.gateway';
import { AuctionsService } from '../modules/auctions/auctions.service';
import { AuctionBid } from '../modules/auctions/entities/auction-bid.entity';
import 'reflect-metadata';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OrdersService } from '../modules/orders/orders.service';
import { Order } from '../modules/orders/entities/order.entity';
import { Product } from '../modules/products/entities/product.entity';
import { User } from '../modules/users/entities/user.entity';
import { Farm } from '../modules/farms/entities/farm.entity';
import { Category } from '../modules/categories/entities/category.entity';
import { Role } from '../common/enums/role.enum';
import { FarmStatus } from '../common/enums/farm.enum';
import { OrderStatus } from '../common/enums/order-status.enum';
import { ProductStatus } from '../common/enums/product.enum';
import { SaleMethod, Unit } from '../common/enums/Unit.enum';
import { DeliveryMethod } from '../common/enums/delivery.enum';
import { seedCategories } from './seeds/categories.seed';
import { CurrentSchema1797033600000 } from './migrations/1797033600000-CurrentSchema';
import { UpgradeOrderStates1796947200000 } from './migrations/1796947200000-UpgradeOrderStates';

// Opt-in: creates a randomly named disposable database. Never clears the app DB.
const integration =
  process.env.MAHASEEL_TEST_DB === 'true' ? describe : describe.skip;
integration('PostgreSQL order concurrency and category seeding', () => {
  const database = 'mahaseel_test_' + randomUUID().replace(/-/g, '');
  let admin: Client;
  let created = false;
  let db: DataSource;
  let merchant: User;
  let buyer: User;
  let farm: Farm;
  let socketApp: INestApplication;
  let socketUrl: string;
  const clients: ClientSocket[] = [];
  const signingSecret = randomUUID() + randomUUID();
  const jwt = new JwtService({ secret: signingSecret });
  const revoked = new Set<string>();
  const socketRedis = {
    exists: async (key: string) => revoked.has(key),
    acquireLock: async () => randomUUID(),
    releaseLock: async () => undefined,
    del: async () => undefined,
    delByPattern: async () => undefined,
  };

  jest.setTimeout(60000);

  beforeAll(async () => {
    const host = process.env.DB_HOST || 'localhost';
    if (!['localhost', '127.0.0.1', '::1'].includes(host))
      throw new Error('Integration tests require local PostgreSQL');
    const connection = {
      host,
      port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
    };
    admin = new Client({ ...connection, database: process.env.DB_NAME });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    db = new DataSource({
      type: 'postgres',
      ...connection,
      username: connection.user,
      database,
      entities: [join(__dirname, '../**/*.entity.ts')],
      synchronize: false,
      migrations: [CurrentSchema1797033600000],
      migrationsTableName: 'typeorm_migrations',
    });
    await db.initialize();
    await db.runMigrations();
    merchant = await db.getRepository(User).save({
      email: 'merchant@tests.local',
      role: Role.MERCHANT,
      isActive: true,
    });
    buyer = await db
      .getRepository(User)
      .save({ email: 'buyer@tests.local', role: Role.BUYER, isActive: true });
    farm = await db.getRepository(Farm).save({
      ownerId: merchant.id,
      name: 'Test farm',
      displayName: 'Test farm',
      managerName: 'Test',
      contactPhone: '+12025550123',
      status: FarmStatus.APPROVED,
    });
  });
  afterAll(async () => {
    for (const client of clients) client.disconnect();
    if (socketApp) await socketApp.close();
    if (db?.isInitialized) await db.destroy();
    if (admin) {
      // Name originates only from the fixed prefix and a generated UUID.
      if (created)
        await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.end();
    }
  });

  async function fixture(quantity = 20) {
    const product = await db.getRepository(Product).save({
      farmId: farm.id,
      merchantId: merchant.id,
      name: 'Concurrency test',
      quantity,
      availableQuantity: quantity,
      unit: Unit.KG,
      saleMethod: SaleMethod.FIXED,
      fixedPrice: 5,
      status: ProductStatus.ACTIVE,
      deliveryMethod: DeliveryMethod.FROM_FARM,
    });
    const createOrder = () =>
      db.getRepository(Order).save({
        productId: product.id,
        merchantId: merchant.id,
        buyerId: buyer.id,
        saleMethod: SaleMethod.FIXED,
        offeredPrice: 10,
        finalPrice: 10,
        quantity: 2,
        unit: Unit.KG,
        deliveryMethod: DeliveryMethod.FROM_FARM,
        status: OrderStatus.PENDING,
      });
    return { product, order: await createOrder(), createOrder };
  }
  function service() {
    const payments = {
      assertConfigured: jest.fn(),
      autoInitiateForOrder: jest.fn().mockResolvedValue(undefined),
    };
    const instance = new OrdersService(
      db.getRepository(Order),
      null as any,
      { notify: jest.fn().mockResolvedValue(undefined) } as any,
      null as any,
      payments as any,
      null as any,
      db,
      { get: jest.fn(), del: jest.fn(), set: jest.fn() } as any,
    );
    return { instance, payments };
  }

  it('accepts the same order only once when both requests read PENDING', async () => {
    const { product, order } = await fixture();
    const { instance, payments } = service();
    let arrivals = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = db.createQueryRunner.bind(db);
    const spy = jest
      .spyOn(db, 'createQueryRunner')
      .mockImplementation((...args) => {
        const runner = original(...args);
        const find = runner.manager.findOne.bind(runner.manager);
        let first = true;
        runner.manager.findOne = (async (entity, options) => {
          const result = await find(entity, options);
          if (entity === Order && first) {
            first = false;
            if (++arrivals === 2) release();
            await gate;
          }
          return result;
        }) as typeof runner.manager.findOne;
        return runner;
      });
    let results: PromiseSettledResult<Order>[];
    try {
      results = await Promise.allSettled([
        instance.acceptOrder(order.id, merchant.id),
        instance.acceptOrder(order.id, merchant.id),
      ]);
    } finally {
      spy.mockRestore();
    }
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(
      (await db.getRepository(Product).findOneByOrFail({ id: product.id }))
        .quantity,
    ).toBe(18);
    expect(
      (await db.getRepository(Order).findOneByOrFail({ id: order.id })).status,
    ).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(payments.autoInitiateForOrder).toHaveBeenCalledTimes(1);
  });

  it('serializes competing orders without negative stock or a deadlock', async () => {
    const { product, order, createOrder } = await fixture(3);
    const second = await createOrder();
    const { instance } = service();
    const results = await Promise.allSettled([
      instance.acceptOrder(order.id, merchant.id),
      instance.acceptOrder(second.id, merchant.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (await db.getRepository(Product).findOneByOrFail({ id: product.id }))
        .quantity,
    ).toBe(1);
    const states = await db
      .getRepository(Order)
      .findBy({ productId: product.id });
    expect(
      states.filter((o) => o.status === OrderStatus.AWAITING_PAYMENT),
    ).toHaveLength(1);
    expect(
      states.filter((o) => o.status === OrderStatus.CANCELLED),
    ).toHaveLength(1);
  });

  it('rejects acceptance by another merchant without changing stock', async () => {
    const { product, order } = await fixture();
    const { instance, payments } = service();
    await expect(instance.acceptOrder(order.id, randomUUID())).rejects.toThrow(
      'Access denied',
    );
    expect(
      (await db.getRepository(Product).findOneByOrFail({ id: product.id }))
        .quantity,
    ).toBe(20);
    expect(payments.autoInitiateForOrder).not.toHaveBeenCalled();
  });

  it('does not overwrite a concurrently accepted order during cancellation', async () => {
    const { order } = await fixture();
    const { instance } = service();
    // Simulate a stale cached PENDING value after another transaction accepted it.
    jest.spyOn(instance, 'findOne').mockResolvedValue(order);
    await db
      .getRepository(Order)
      .update(order.id, { status: OrderStatus.AWAITING_PAYMENT });
    await expect(instance.cancelOrder(order.id, buyer.id)).rejects.toThrow(
      'Only pending',
    );
    await expect(instance.rejectOrder(order.id, merchant.id)).rejects.toThrow(
      'cannot be rejected',
    );
    expect(
      (await db.getRepository(Order).findOneByOrFail({ id: order.id })).status,
    ).toBe(OrderStatus.AWAITING_PAYMENT);
  });

  it('seeds an empty database with a complete category hierarchy', async () => {
    await seedCategories(db);
    const rows = await db.getRepository(Category).find();
    expect(rows.length).toBeGreaterThan(20);
    const vegetables = rows.find((r) => r.slug === 'vegetables')!;
    expect(rows.find((r) => r.slug === 'tomatoes')?.parentId).toBe(
      vegetables.id,
    );
    expect(
      rows.every(
        (r) => !r.parentId || rows.some((parent) => parent.id === r.parentId),
      ),
    ).toBe(true);
  });

  it('repairs missing categories and preserves administrator edits under concurrent seeds', async () => {
    const repo = db.getRepository(Category);
    await repo.update(
      { slug: 'vegetables' },
      { nameEn: 'Edited vegetables', isActive: false },
    );
    await repo.delete({ slug: 'tomatoes' });
    const count = await repo.count();
    await Promise.all([seedCategories(db), seedCategories(db)]);
    expect(await repo.count()).toBe(count + 1);
    const parent = await repo.findOneByOrFail({ slug: 'vegetables' });
    expect(parent.nameEn).toBe('Edited vegetables');
    expect(parent.isActive).toBe(false);
    expect((await repo.findOneByOrFail({ slug: 'tomatoes' })).parentId).toBe(
      parent.id,
    );
  });

  it('initializes a current database using migrations with synchronization disabled', async () => {
    expect(db.options.synchronize).toBe(false);
    expect(await db.runMigrations()).toHaveLength(0);
    expect(
      (await db.driver.createSchemaBuilder().log()).upQueries,
    ).toHaveLength(0);
    const runner = db.createQueryRunner();
    try {
      await expect(new CurrentSchema1797033600000().up(runner)).rejects.toThrow(
        'empty database',
      );
    } finally {
      await runner.release();
    }
  });

  it('upgrades legacy order states while retaining paid delivery progress', async () => {
    const runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      // Temporary tables shadow the application tables on this connection only.
      await runner.query(
        'CREATE TEMP TABLE orders (id int PRIMARY KEY, status varchar NOT NULL) ON COMMIT DROP',
      );
      await runner.query(
        'CREATE TEMP TABLE payments (order_id int, status varchar) ON COMMIT DROP',
      );
      await runner.query(
        `INSERT INTO orders VALUES (1, 'pending_merchant'), (2, 'accepted'), (3, 'accepted'), (4, 'in_delivery'), (5, 'completed'), (6, 'rejected'), (7, 'cancelled')`,
      );
      await runner.query(
        `INSERT INTO payments VALUES (3, 'paid'), (4, 'paid')`,
      );
      await new UpgradeOrderStates1796947200000().up(runner);
      const rows = await runner.query(
        'SELECT id, status::text, delivery_status::text FROM orders ORDER BY id',
      );
      expect(rows).toEqual([
        { id: 1, status: 'PENDING', delivery_status: null },
        { id: 2, status: 'AWAITING_PAYMENT', delivery_status: null },
        { id: 3, status: 'ACCEPTED', delivery_status: 'PREPARING' },
        { id: 4, status: 'ACCEPTED', delivery_status: 'IN_DELIVERY' },
        { id: 5, status: 'COMPLETED', delivery_status: 'DELIVERED' },
        { id: 6, status: 'REJECTED', delivery_status: null },
        { id: 7, status: 'CANCELLED', delivery_status: null },
      ]);
      await runner.query('INSERT INTO orders (id) VALUES (8)');
      expect(
        (await runner.query('SELECT status::text FROM orders WHERE id = 8'))[0]
          .status,
      ).toBe('PENDING');
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('refuses ambiguous legacy delivery without paid payment evidence', async () => {
    const runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query(
        'CREATE TEMP TABLE orders (id int, status varchar) ON COMMIT DROP',
      );
      await runner.query(
        'CREATE TEMP TABLE payments (order_id int, status varchar) ON COMMIT DROP',
      );
      await runner.query(`INSERT INTO orders VALUES (1, 'delivered')`);
      await expect(
        new UpgradeOrderStates1796947200000().up(runner),
      ).rejects.toThrow('no paid payment');
      expect((await runner.query('SELECT status FROM orders'))[0].status).toBe(
        'delivered',
      );
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  async function ensureSocketApp() {
    if (socketApp) return;
    const module = await Test.createTestingModule({
      providers: [
        SocketSessionService,
        NotificationsGateway,
        AuctionsGateway,
        { provide: JwtService, useValue: jwt },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            app: { frontendUrl: 'http://localhost:3001' },
            jwt: { accessSecret: signingSecret },
          }),
        },
        { provide: getRepositoryToken(User), useValue: db.getRepository(User) },
        {
          provide: getRepositoryToken(Product),
          useValue: db.getRepository(Product),
        },
        { provide: RedisService, useValue: socketRedis },
      ],
    }).compile();
    socketApp = module.createNestApplication({ logger: false });
    await socketApp.listen(0, '127.0.0.1');
    socketUrl = await socketApp.getUrl();
  }
  function token(
    user: User,
    overrides: Record<string, unknown> = {},
    expiresIn = 60,
  ) {
    return jwt.sign(
      {
        sub: user.id,
        jti: randomUUID(),
        type: 'access',
        tokenVersion: user.tokenVersion,
        ...overrides,
      },
      { expiresIn },
    );
  }
  function event(
    client: ClientSocket,
    name: string,
    timeout = 4000,
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.off(name, received);
        reject(new Error('Timed out waiting for ' + name));
      }, timeout);
      const received = (value: unknown) => {
        clearTimeout(timer);
        resolve(value);
      };
      client.once(name, received);
    });
  }
  async function connect(
    namespace: string,
    accessToken?: string,
    extras: Record<string, unknown> = {},
  ) {
    await ensureSocketApp();
    const client = io(socketUrl + namespace, {
      autoConnect: false,
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token: accessToken, ...extras },
    });
    clients.push(client);
    const ready = event(
      client,
      namespace === '/notifications' ? 'ready' : 'connect',
    );
    client.connect();
    await ready;
    return client;
  }
  async function rejected(
    namespace: string,
    accessToken?: string,
    origin?: string,
  ) {
    await ensureSocketApp();
    const client = io(socketUrl + namespace, {
      autoConnect: false,
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token: accessToken },
      extraHeaders: origin ? { Origin: origin } : undefined,
    });
    clients.push(client);
    const denied = event(client, 'connect_error');
    client.connect();
    const error = await denied;
    client.disconnect();
    expect(error.data?.code).toBe('AUTH_REQUIRED');
  }
  async function auction() {
    return db
      .getRepository(Product)
      .save({
        farmId: farm.id,
        merchantId: merchant.id,
        name: 'Socket test auction',
        quantity: 10,
        availableQuantity: 10,
        unit: Unit.KG,
        saleMethod: SaleMethod.AUCTION,
        auctionStartPrice: 40,
        auctionEndAt: new Date(Date.now() + 600000),
        currentBid: null,
        status: ProductStatus.ACTIVE,
        deliveryMethod: DeliveryMethod.FROM_FARM,
      });
  }
  async function joinAuction(client: ClientSocket, productId: string) {
    return client.timeout(4000).emitWithAck('join_auction', { productId });
  }

  it.each(['/auctions', '/notifications'])(
    'rejects missing, forged, expired, refresh, wrong-version and revoked tokens on %s',
    async (namespace) => {
      await rejected(namespace);
      await rejected(namespace, 'forged-token');
      await rejected(namespace, token(buyer, {}, -1));
      await rejected(namespace, token(buyer, { type: 'refresh' }));
      await rejected(namespace, token(buyer, { tokenVersion: 99 }));
      const jti = randomUUID();
      revoked.add('bl:' + jti);
      await rejected(namespace, token(buyer, { jti }));
    },
  );

  it('rejects inactive accounts and unapproved browser origins', async () => {
    const inactive = await db
      .getRepository(User)
      .save({
        email: 'inactive@tests.local',
        role: Role.BUYER,
        isActive: false,
      });
    await rejected('/notifications', token(inactive));
    await rejected('/auctions', token(inactive));
    await rejected('/notifications', token(buyer), 'https://untrusted.invalid');
    await rejected('/auctions', token(buyer), 'https://untrusted.invalid');
  });

  it('isolates private notification rooms despite a forged handshake userId and join events', async () => {
    const gateway = socketApp.get(NotificationsGateway);
    const a = await connect('/notifications', token(buyer));
    const b = await connect('/notifications', token(merchant), {
      userId: buyer.id,
    });
    const leaked: unknown[] = [];
    b.on('notification', (message) => leaked.push(message));
    b.emit('join', 'user:' + buyer.id);
    b.emit('join_room', { room: 'user:' + buyer.id });
    const received = event(a, 'notification');
    await gateway.sendNotificationToUser(buyer.id, {
      id: 'private-buyer-notification',
    });
    expect((await received).id).toBe('private-buyer-notification');
    // A fence on the same B connection proves no earlier notification was received.
    const fence = event(b, 'order_updated');
    await gateway.sendOrderUpdated(merchant.id, { id: 'fence' });
    await fence;
    expect(leaked).toEqual([]);
    a.disconnect();
    b.disconnect();
  });

  it.each(['version', 'suspension', 'blacklist'])(
    'disconnects an open private socket after %s revocation without sending private data',
    async (kind) => {
      const user = await db
        .getRepository(User)
        .save({
          email: randomUUID() + '@tests.local',
          role: Role.BUYER,
          isActive: true,
        });
      const jti = randomUUID();
      const client = await connect('/notifications', token(user, { jti }));
      const leaked: unknown[] = [];
      client.on('notification', (message) => leaked.push(message));
      if (kind === 'version')
        await db
          .getRepository(User)
          .increment({ id: user.id }, 'tokenVersion', 1);
      if (kind === 'suspension')
        await db.getRepository(User).update(user.id, { isActive: false });
      if (kind === 'blacklist') revoked.add('bl:' + jti);
      const closed = event(client, 'disconnect');
      await socketApp
        .get(NotificationsGateway)
        .sendNotificationToUser(user.id, { id: 'must-not-arrive' });
      await closed;
      expect(leaked).toEqual([]);
    },
  );

  it('disconnects an open socket when its access token expires', async () => {
    const client = await connect('/notifications', token(buyer, {}, 2));
    await event(client, 'disconnect');
    expect(client.connected).toBe(false);
  });

  it('denies malformed, missing, fixed-price, draft, and suspended-farm auction rooms', async () => {
    const client = await connect('/auctions', token(buyer));
    const { product: fixed } = await fixture();
    const draft = await auction();
    await db
      .getRepository(Product)
      .update(draft.id, { status: ProductStatus.DRAFT });
    for (const productId of [
      'user:' + merchant.id,
      randomUUID(),
      fixed.id,
      draft.id,
    ]) {
      const denied = event(client, 'exception');
      client.emit('join_auction', { productId });
      expect((await denied).message).toMatch(/Invalid product|not available/);
    }
    const suspended = await auction();
    await db
      .getRepository(Farm)
      .update(farm.id, { status: FarmStatus.SUSPENDED });
    try {
      const denied = event(client, 'exception');
      client.emit('join_auction', { productId: suspended.id });
      expect((await denied).message).toContain('not available');
    } finally {
      await db
        .getRepository(Farm)
        .update(farm.id, { status: FarmStatus.APPROVED });
    }
    client.disconnect();
  });

  it('streams real bids between two buyers, restores current price on join and hides winner identity', async () => {
    const other = await db
      .getRepository(User)
      .save({
        email: 'second-buyer@tests.local',
        role: Role.BUYER,
        isActive: true,
      });
    const product = await auction();
    const a = await connect('/auctions', token(buyer));
    const b = await connect('/auctions', token(other));
    expect((await joinAuction(a, product.id)).joined).toBe(true);
    await joinAuction(b, product.id);
    const gateway = socketApp.get(AuctionsGateway);
    const bids = new AuctionsService(
      db.getRepository(AuctionBid),
      db.getRepository(Product),
      { notify: async () => undefined } as any,
      gateway,
      null as any,
      null as any,
      null as any,
      socketRedis as any,
      db,
    );
    const firstAtA = event(a, 'bid_update');
    const atB = event(b, 'bid_update');
    await bids.placeBid(buyer.id, { productId: product.id, amount: 40 });
    const first = await atB;
    await firstAtA;
    expect(first.amount).toBe(40);
    expect(first).not.toHaveProperty('bidId');
    expect(first).not.toHaveProperty('buyerId');
    const atA = event(a, 'bid_update');
    await bids.placeBid(other.id, { productId: product.id, amount: 45 });
    expect((await atA).amount).toBe(45);
    expect((await joinAuction(a, product.id)).currentBid).toBe(45);
    const closed = event(b, 'auction_closed');
    await gateway.emitAuctionClosed(product.id, other.id, 45);
    const result = await closed;
    expect(result.winningAmount).toBe(45);
    expect(result).not.toHaveProperty('winnerId');
    a.disconnect();
    b.disconnect();
  });
});
