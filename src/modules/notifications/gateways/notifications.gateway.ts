import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { SocketEvent } from '../../../common/enums/socket.enum';
import {
  SocketSessionService,
  socketCors,
} from '../../../shared/socket/socket-session.module';

@WebSocketGateway({ namespace: '/notifications', cors: socketCors })
export class NotificationsGateway
  implements OnGatewayInit, OnGatewayConnection
{
  @WebSocketServer() server: Namespace;
  constructor(private readonly sessions: SocketSessionService) {}
  afterInit(namespace: Namespace) {
    this.sessions.install(namespace);
  }
  async handleConnection(client: Socket) {
    this.sessions.connected(client);
    try {
      const session = await this.sessions.require(client);
      // User identity is derived only from the verified access token.
      await client.join(`user:${session.sub}`);
      client.emit('ready');
    } catch {
      /* require() disconnects invalid sessions. */
    }
  }
  sendNotificationToUser(userId: string, payload: Record<string, any>) {
    return this.sessions.broadcast(
      this.server,
      `user:${userId}`,
      SocketEvent.NOTIFICATION,
      payload,
    );
  }
  sendOrderUpdated(userId: string, payload: Record<string, any>) {
    return this.sessions.broadcast(
      this.server,
      `user:${userId}`,
      SocketEvent.ORDER_UPDATED,
      payload,
    );
  }
  sendAuctionUpdated(userId: string, payload: Record<string, any>) {
    return this.sessions.broadcast(
      this.server,
      `user:${userId}`,
      SocketEvent.AUCTION_UPDATED,
      payload,
    );
  }
  sendWalletUpdated(userId: string, payload: Record<string, any>) {
    return this.sessions.broadcast(
      this.server,
      `user:${userId}`,
      SocketEvent.WALLET_UPDATED,
      payload,
    );
  }
}
