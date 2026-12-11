import { MigrationInterface, QueryRunner } from 'typeorm';

/** Forward-only: preserves legacy delivery progress separately from order state. */
export class UpgradeOrderStates1796947200000 implements MigrationInterface {
  name = 'UpgradeOrderStates1796947200000';

  async up(runner: QueryRunner): Promise<void> {
    const rows: { status: string }[] = await runner.query(
      'SELECT DISTINCT status::text AS status FROM orders',
    );
    const known = new Set([
      'pending_merchant',
      'accepted',
      'rejected',
      'preparing',
      'in_delivery',
      'ready_pickup',
      'delivered',
      'completed',
      'cancelled',
      'PENDING',
      'AWAITING_PAYMENT',
      'ACCEPTED',
      'COMPLETED',
      'CANCELLED',
      'REJECTED',
      'REFUNDED',
    ]);
    if (rows.some((row) => !known.has(row.status)))
      throw new Error(
        'Unknown legacy order state. Review data before migration.',
      );

    // Do not manufacture a paid order from an old delivery label without evidence.
    const unpaid = await runner.query(`SELECT o.id FROM orders o
      WHERE o.status::text IN ('preparing', 'in_delivery', 'ready_pickup', 'delivered')
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status::text = 'paid') LIMIT 1`);
    if (unpaid.length)
      throw new Error(
        'Legacy delivery order has no paid payment. Reconcile payment evidence before migration.',
      );

    await runner.query(
      `CREATE TYPE orders_status_v2_enum AS ENUM ('PENDING', 'AWAITING_PAYMENT', 'ACCEPTED', 'COMPLETED', 'CANCELLED', 'REJECTED', 'REFUNDED')`,
    );
    await runner.query(
      `CREATE TYPE orders_delivery_status_v2_enum AS ENUM ('PREPARING', 'READY_PICKUP', 'IN_DELIVERY', 'DELIVERED')`,
    );
    // Existing synchronized databases may already have this column.
    await runner.query(
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_status varchar',
    );
    await runner.query(
      'ALTER TABLE orders ALTER COLUMN delivery_status DROP DEFAULT',
    );
    await runner.query(
      'ALTER TABLE orders ALTER COLUMN delivery_status TYPE varchar USING delivery_status::text',
    );
    await runner.query(`UPDATE orders SET delivery_status =
      (CASE WHEN delivery_status IS NOT NULL THEN upper(delivery_status::text)
        WHEN status::text IN ('preparing', 'in_delivery', 'ready_pickup', 'delivered') THEN upper(status::text)
        WHEN status::text = 'completed' THEN 'DELIVERED'
        WHEN status::text = 'accepted' AND EXISTS (SELECT 1 FROM payments p WHERE p.order_id = orders.id AND p.status::text = 'paid') THEN 'PREPARING'
        ELSE NULL END)`);
    await runner.query(
      'ALTER TABLE orders ALTER COLUMN delivery_status TYPE orders_delivery_status_v2_enum USING delivery_status::orders_delivery_status_v2_enum',
    );
    await runner.query('ALTER TABLE orders ALTER COLUMN status DROP DEFAULT');
    // PostgreSQL disallows subqueries in an ALTER COLUMN USING expression.
    // Materialize payment-aware legacy acceptance before converting the enum.
    await runner.query(
      'ALTER TABLE orders ALTER COLUMN status TYPE varchar USING status::text',
    );
    await runner.query(`UPDATE orders o SET status = CASE
      WHEN o.status = 'accepted' THEN CASE WHEN EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status::text = 'paid') THEN 'ACCEPTED' ELSE 'AWAITING_PAYMENT' END
      WHEN o.status = 'pending_merchant' THEN 'PENDING'
      WHEN o.status IN ('preparing', 'in_delivery', 'ready_pickup', 'delivered') THEN 'ACCEPTED'
      ELSE upper(o.status) END`);
    await runner.query(
      'ALTER TABLE orders ALTER COLUMN status TYPE orders_status_v2_enum USING status::orders_status_v2_enum',
    );
    await runner.query(
      "ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'PENDING'::orders_status_v2_enum",
    );
  }

  async down(): Promise<void> {
    throw new Error(
      'Order/payment state upgrade is forward-only. Restore a verified backup to downgrade.',
    );
  }
}
