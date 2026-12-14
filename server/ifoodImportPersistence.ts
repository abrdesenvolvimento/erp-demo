import { and, eq, inArray, sql } from "drizzle-orm";
import type { getDb } from "./db";
import { ifoodImportedOrders, ifoodPriceDivergences, products, productMovements, saleItems, sales } from "../drizzle/schema";

export type PreparedIfoodOrder = {
  ifoodOrderCode: string;
  orderDate: Date;
  totalValue: number;
  items: Array<{
    productId: number;
    ifoodProductName: string;
    quantity: number;
    ifoodPrice: number;
    lineTotal: number;
    abrwfPrice: number | null;
    hasPriceDivergence: boolean;
    divergencePercent: number | null;
  }>;
};

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;

// Drizzle encapsula o erro mysql2 em `cause`. Não depender do nome do índice:
// o banco legado e o schema podem ter nomes diferentes para o mesmo UNIQUE.
function isDuplicateKey(error: unknown): boolean {
  const visited = new Set<unknown>();
  let current: any = error;
  while (current && !visited.has(current)) {
    visited.add(current);
    if (current.code === "ER_DUP_ENTRY" || Number(current.errno) === 1062) return true;
    current = current.cause;
  }
  return false;
}

/** Reserva global do UUID e todos os efeitos do pedido na mesma transação. */
export async function persistIfoodOrder(db: Database, input: {
  ifoodOrderId: string;
  companyId: number;
  branchId: number;
  userId: string;
  logId: number;
  prepareOrder: () => PreparedIfoodOrder;
}): Promise<{ status: "imported"; saleId: number; totalValue: number } | { status: "alreadyImported" }> {
  const { companyId, branchId, userId, logId, ifoodOrderId } = input;
  try {
    return await db.transaction(async tx => {
      // INSERT normal (não IGNORE/upsert) adquire a exclusividade ANTES de venda,
      // itens e estoque. Uma tentativa concorrente espera o commit/rollback.
      await tx.insert(ifoodImportedOrders).values({ ifoodOrderId, importLogId: logId, companyId, branchId });
      const order = input.prepareOrder();
      const subtotal = order.items.reduce((sum, item) => sum + item.lineTotal, 0);
      if (!order.items.length || Math.round(subtotal * 100) !== Math.round(order.totalValue * 100)) {
        throw new Error("O total normalizado dos itens não confere com o total oficial do pedido.");
      }
      if (!Number.isFinite(order.orderDate.getTime())) throw new Error("Data inválida no pedido iFood.");

      const productIds = [...new Set(order.items.map(item => item.productId))].sort((a, b) => a - b);
      const ownedProducts = await tx.select({ id: products.id }).from(products)
        .where(and(eq(products.companyId, companyId), inArray(products.id, productIds)))
        .orderBy(products.id).for("update");
      const ownedIds = new Set(ownedProducts.map(product => product.id));
      for (const item of order.items) {
        if (!ownedIds.has(item.productId)) {
          throw new Error(`Produto "${item.ifoodProductName}" não pertence à empresa ativa.`);
        }
      }

      const [saleResult] = await tx.insert(sales).values({
        saleType: "DELIVERY", deliveryPlatform: "IFOOD", saleDate: order.orderDate,
        customerId: null, channelId: 2, platformOrderId: order.ifoodOrderCode,
        subtotal: subtotal.toFixed(2), discountAmount: "0.00", surchargeAmount: "0.00",
        finalAmount: subtotal.toFixed(2), paymentMethod: "Pago na Plataforma",
        notes: `Importado iFood - Pedido #${order.ifoodOrderCode}`, status: "ACTIVE",
        createdBy: userId, companyId, branchId,
      });
      const saleId = saleResult.insertId;
      for (const item of order.items) {
        await tx.insert(saleItems).values({ saleId, productId: item.productId, quantity: item.quantity,
          unitPrice: item.ifoodPrice.toFixed(2), totalPrice: item.lineTotal.toFixed(2), companyId, branchId });
        await tx.insert(productMovements).values({ productId: item.productId, date: order.orderDate,
          type: "SAIDA", quantity: (-item.quantity).toString(), documentNumber: `IFOOD-${order.ifoodOrderCode}`,
          userId, notes: `Venda iFood #${order.ifoodOrderCode}`, companyId, branchId });
        await tx.update(products).set({ currentStock: sql`${products.currentStock} - ${item.quantity}` })
          .where(and(eq(products.id, item.productId), eq(products.companyId, companyId)));
        if (item.hasPriceDivergence && item.abrwfPrice) {
          await tx.insert(ifoodPriceDivergences).values({ importLogId: logId, ifoodOrderId, productId: item.productId,
            ifoodProductName: item.ifoodProductName, ifoodPrice: item.ifoodPrice.toFixed(2),
            abrwfPrice: item.abrwfPrice.toFixed(2), divergencePercent: item.divergencePercent?.toFixed(2) || "0",
            companyId, branchId });
        }
      }
      await tx.update(ifoodImportedOrders).set({ saleId, ifoodOrderCode: order.ifoodOrderCode,
        orderDate: order.orderDate, orderValue: subtotal.toFixed(2) })
        .where(and(eq(ifoodImportedOrders.ifoodOrderId, ifoodOrderId), eq(ifoodImportedOrders.companyId, companyId)));
      return { status: "imported" as const, saleId, totalValue: subtotal };
    });
  } catch (error) {
    // Consultar FORA da transação abortada, inclusive quando o conflito UNIQUE
    // é reportado no commit. Só UUID confirmado da mesma empresa é duplicidade.
    if (isDuplicateKey(error)) {
      const [existing] = await db.select({ companyId: ifoodImportedOrders.companyId })
        .from(ifoodImportedOrders).where(eq(ifoodImportedOrders.ifoodOrderId, ifoodOrderId)).limit(1);
      if (existing) {
        if (existing.companyId !== companyId) throw new Error("UUID iFood já registrado em outra empresa.");
        return { status: "alreadyImported" };
      }
    }
    throw error;
  }
}
