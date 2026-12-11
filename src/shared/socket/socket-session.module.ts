import { Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Namespace, RemoteSocket, Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import { User } from '../../modules/users/entities/user.entity';
import { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';
import { RedisModule } from '../redis/redis.module';
import { RedisService } from '../redis/redis.service';

export function allowedSocketOrigin(
  origin: string | undefined,
  configured: string,
): boolean {
  // Native clients may omit Origin. Authentication is still mandatory.
  if (!origin) return true;
  return configured
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '*')
    .includes(origin);
}
export const socketCors = {
  origin: (
    origin: string | undefined,
    done: (error: Error | null, allow: boolean) => void,
  ) =>
    done(
      null,
      allowedSocketOrigin(
        origin,
        process.env.FRONTEND_URL || 'http://localhost:3001',
      ),
    ),
};

type SessionSocket = Pick<Socket, 'data' | 'emit' | 'disconnect'>;
@Injectable()
export class SocketSessionService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly redis: RedisService,
  ) {}

  private async validate(payload: JwtPayload): Promise<void> {
    if (
      !payload ||
      payload.type !== 'access' ||
      !isUUID(payload.sub || '') ||
      !isUUID(payload.jti || '') ||
      !Number.isInteger(payload.tokenVersion) ||
      !Number.isFinite(payload.exp) ||
      payload.exp! * 1000 <= Date.now()
    )
      throw new Error('Invalid session');
    if (await this.redis.exists(`bl:${payload.jti}`))
      throw new Error('Revoked session');
    // Re-read account state instead of trusting an old token role or auth cache.
    const user = await this.users.findOne({
      where: { id: payload.sub, isActive: true, isDeleted: false },
    });
    if (!user || user.tokenVersion !== payload.tokenVersion)
      throw new Error('Inactive session');
  }

  install(namespace: Namespace): void {
    namespace.use(async (client, next) => {
      try {
        if (
          !allowedSocketOrigin(
            client.handshake.headers.origin,
            this.config.get<string>('app.frontendUrl', 'http://localhost:3001'),
          )
        )
          throw new Error('Origin not allowed');
        const token = client.handshake.auth?.token;
        if (typeof token !== 'string' || !token || token.length > 8192)
          throw new Error('Missing token');
        const payload = await this.jwt.verifyAsync<JwtPayload>(token, {
          secret: this.config.getOrThrow<string>('jwt.accessSecret'),
          algorithms: ['HS256'],
        });
        await this.validate(payload);
        client.data.session = payload;
        next();
      } catch {
        const error = new Error('Authentication required') as Error & {
          data: { code: string };
        };
        error.data = { code: 'AUTH_REQUIRED' };
        next(error);
      }
    });
  }

  connected(client: Socket): void {
    // An already connected socket must stop receiving data when its token expires.
    let timer: NodeJS.Timeout;
    const arm = () => {
      const remaining = client.data.session.exp * 1000 - Date.now();
      if (remaining <= 0) {
        this.disconnect(client);
        return;
      }
      timer = setTimeout(arm, Math.min(remaining, 2_147_483_647));
      timer.unref();
    };
    arm();
    client.once('disconnect', () => clearTimeout(timer));
    client.use(async (_packet, next) => {
      try {
        await this.require(client);
        next();
      } catch {
        next(new Error('Authentication required'));
      }
    });
  }

  async require(client: SessionSocket): Promise<JwtPayload> {
    try {
      await this.validate(client.data.session);
      return client.data.session;
    } catch {
      this.disconnect(client);
      throw new Error('Authentication required');
    }
  }

  private disconnect(client: SessionSocket): void {
    client.emit('auth_error', { code: 'AUTH_REQUIRED' });
    client.disconnect(true);
  }

  async broadcast(
    namespace: Namespace,
    room: string,
    event: string,
    payload: unknown,
  ): Promise<void> {
    const clients = await namespace.in(room).fetchSockets();
    await Promise.all(
      clients.map(async (client: RemoteSocket<any, any>) => {
        try {
          await this.require(client as unknown as SessionSocket);
          client.emit(event, payload);
        } catch {
          /* Revoked/inactive sessions are disconnected and receive no data. */
        }
      }),
    );
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    RedisModule,
    JwtModule.register({}),
  ],
  providers: [SocketSessionService],
  exports: [SocketSessionService],
})
export class SocketSessionModule {}
