import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  WsException,
} from '@nestjs/websockets';
import { InjectRepository } from '@nestjs/typeorm';
import { Namespace, Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import { Product } from '../products/entities/product.entity';
import { ProductStatus } from '../../common/enums/product.enum';
import { SaleMethod } from '../../common/enums/Unit.enum';
import { FarmStatus } from '../../common/enums/farm.enum';
import {
  SocketSessionService,
  socketCors,
} from '../../shared/socket/socket-session.module';

@WebSocketGateway({ namespace: '/auctions', cors: socketCors })
export class AuctionsGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server: Namespace;
  constructor(
    private readonly sessions: SocketSessionService,
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}
  afterInit(namespace: Namespace) {
    this.sessions.install(namespace);
  }
  handleConnection(client: Socket) {
    this.sessions.connected(client);
  }

  private productId(data: unknown): string {
    const id = (data as { productId?: unknown } | null)?.productId;
    if (typeof id !== 'string' || !isUUID(id))
      throw new WsException('Invalid product identifier');
    return id;
  }
  private visibleAuction(id: string) {
    return this.products
      .createQueryBuilder('product')
      .innerJoin('product.farm', 'farm')
      .innerJoin('farm.owner', 'owner')
      .where('product.id = :id', { id })
      .andWhere('product.isDeleted = false')
      .andWhere('product.saleMethod = :sale', { sale: SaleMethod.AUCTION })
      .andWhere('product.status IN (:...states)', {
        states: [
          ProductStatus.ACTIVE,
          ProductStatus.SOLD,
          ProductStatus.EXPIRED,
        ],
      })
      .andWhere('farm.isDeleted = false AND farm.status = :farmState', {
        farmState: FarmStatus.APPROVED,
      })
      .andWhere('owner.isActive = true AND owner.isDeleted = false')
      .getOne();
  }

  @SubscribeMessage('join_auction')
  async handleJoin(
    @MessageBody() data: unknown,
    @ConnectedSocket() client: Socket,
  ) {
    await this.sessions.require(client);
    const id = this.productId(data);
    const product = await this.visibleAuction(id);
    if (!product) throw new WsException('Auction is not available');
    // Each socket watches one auction. Never accept a room name from a client.
    for (const room of client.rooms)
      if (room.startsWith('auction:')) await client.leave(room);
    await client.join(`auction:${id}`);
    const current = await this.visibleAuction(id);
    if (!current) {
      await client.leave(`auction:${id}`);
      throw new WsException('Auction is not available');
    }
    return {
      joined: true,
      productId: id,
      currentBid: current.currentBid,
      closed:
        current.status !== ProductStatus.ACTIVE ||
        !current.auctionEndAt ||
        current.auctionEndAt.getTime() <= Date.now(),
    };
  }

  @SubscribeMessage('leave_auction')
  async handleLeave(
    @MessageBody() data: unknown,
    @ConnectedSocket() client: Socket,
  ) {
    await client.leave(`auction:${this.productId(data)}`);
    return { left: true };
  }

  async emitBidUpdate(
    productId: string,
    payload: {
      bidId?: string;
      amount?: number;
      totalBids?: number;
      currentBid?: number | null;
    },
  ) {
    if (!(await this.visibleAuction(productId))) return;
    // Deliberately whitelist shared price data; no bidder/order/account identifiers.
    await this.sessions.broadcast(
      this.server,
      `auction:${productId}`,
      'bid_update',
      {
        productId,
        amount: payload.amount,
        totalBids: payload.totalBids,
        currentBid: payload.currentBid,
        timestamp: new Date().toISOString(),
      },
    );
  }
  async emitAuctionClosed(
    productId: string,
    _winnerId: string | null,
    winningAmount: number | null,
  ) {
    if (!(await this.visibleAuction(productId))) return;
    await this.sessions.broadcast(
      this.server,
      `auction:${productId}`,
      'auction_closed',
      {
        productId,
        winningAmount,
        timestamp: new Date().toISOString(),
      },
    );
  }
}
