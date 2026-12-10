import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { Payment } from './entities/payment.entity';
import { Order } from '../orders/entities/order.entity';
import { WalletService } from '../wallet/wallet.service';
import { RedisService } from '../../shared/redis/redis.service';
import { PaymentStatus } from '../../common/enums/payment.enum';
import { OrderStatus, DeliveryStatus } from '../../common/enums/order-status.enum';
@Injectable()
export class DemoPaymentsService {
  constructor(private readonly config: ConfigService, private readonly db: DataSource, private readonly wallet: WalletService, private readonly redis: RedisService) {}
  isEnabled(): boolean { return this.config.get('app.env') === 'development' && this.config.get('PAYMENT_MODE') === 'demo'; }
  private requireDemo() { if (!this.isEnabled()) throw new NotFoundException('Demo payments are disabled'); }
  async create(orderId: string, buyerId: string) {
    this.requireDemo();
    return this.db.transaction(async manager => {
      const order = await manager.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order || order.buyerId !== buyerId) throw new NotFoundException('Order not found');
      if (order.status !== OrderStatus.AWAITING_PAYMENT) throw new BadRequestException('Order is not awaiting payment');
      let payment = await manager.findOne(Payment, { where: { orderId } });
      if (payment && payment.paymentGateway !== 'local-demo') throw new BadRequestException('This order uses another payment provider');
      if (payment?.status === PaymentStatus.PAID) throw new BadRequestException('Already paid');
      if (!payment) payment = await manager.save(Payment, manager.create(Payment, { orderId, buyerId, amount: Number(order.finalPrice), currency: 'ILS', status: PaymentStatus.PENDING, paymentGateway: 'local-demo' }));
      const base = this.config.getOrThrow<string>('APP_URL').replace(/\/+$/, '');
      const paymentUrl = `${base}/payments/demo/${payment.id}`;
      await manager.update(Payment, payment.id, { gatewayUrl: paymentUrl, gatewayRef: `demo_${payment.id}` });
      return { paymentUrl, paymentId: payment.id };
    });
  }
  async detail(id: string, buyerId: string) {
    this.requireDemo();
    const payment = await this.db.getRepository(Payment).findOne({ where: { id, buyerId, paymentGateway: 'local-demo' }, relations: ['order', 'order.product'] });
    if (!payment) throw new NotFoundException('Payment not found');
    return { id: payment.id, orderId: payment.orderId, amount: Number(payment.amount), currency: payment.currency, status: payment.status.toUpperCase(), orderStatus: payment.order.status, productName: payment.order.product?.name, demo: true };
  }
  async settle(id: string, buyerId: string, outcome: 'success' | 'failure') {
    this.requireDemo();
    const result = await this.db.transaction(async manager => {
      const snapshot = await manager.findOne(Payment, { where: { id, buyerId, paymentGateway: 'local-demo' } });
      if (!snapshot) throw new NotFoundException('Payment not found');
      const order = await manager.findOne(Order, { where: { id: snapshot.orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order || order.buyerId !== buyerId) throw new ForbiddenException('Access denied');
      const payment = await manager.findOneOrFail(Payment, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (payment.status === PaymentStatus.PAID) return { orderId: order.id, status: payment.status.toUpperCase(), demo: true };
      if (order.status !== OrderStatus.AWAITING_PAYMENT) throw new BadRequestException('Order is not awaiting payment');
      if (outcome === 'failure') {
        await manager.update(Payment, id, { status: PaymentStatus.FAILED });
        return { orderId: order.id, status: 'FAILED', demo: true };
      }
      await manager.update(Payment, id, { status: PaymentStatus.PAID, paidAt: new Date() });
      await manager.update(Order, order.id, { status: OrderStatus.ACCEPTED, deliveryStatus: DeliveryStatus.PREPARING, buyerPhoneRevealed: true });
      await this.wallet.creditPending(order.merchantId, Number(order.netAmount), order.id, manager);
      return { orderId: order.id, status: 'PAID', demo: true };
    });
    await this.redis.del(`orders:one:${result.orderId}`);
    return result;
  }
}
