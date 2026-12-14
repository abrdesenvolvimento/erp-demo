import { beforeAll, beforeEach, afterAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { getDb } from "./db";
import { ifoodImportRouter } from "./routers/ifoodImport";
import { persistIfoodOrder, type PreparedIfoodOrder } from "./ifoodImportPersistence";
import { hashPin } from "./operatorSecurity";
import { categories, companies, ifoodImportedOrders, ifoodImportLogs, ifoodPriceDivergences,
  ifoodProductMappings, operatorPins, operatorSessions, productMovements, productPrices,
  products, saleItems, sales, userCompanies, users } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

// Não conectar nem escrever quando a suíte comum é executada com DATABASE_URL real.
// Execução: manus-webdev-test run --no-redis -- pnpm exec vitest run server/ifoodImport.integration.test.ts
const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
describe.skipIf(!isolated)("iFood: persistência real em banco isolado", () => {
  let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
  let productId: number;
  let otherProductId: number;
  const userId = "ifood-isolated-admin";
  const sid = randomUUID();
  const companyId = 3; // Não disparar integrações externas do milestone das empresas 1/2.
  const otherCompanyId = 4;
  let caller: ReturnType<typeof ifoodImportRouter.createCaller>;
  let otherCaller: ReturnType<typeof ifoodImportRouter.createCaller>;

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL || "mysql://invalid");
    if (!isolated || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || (!process.env.MANUS_WEBDEV_TEST_META && url.pathname !== "/ifood_import_test")) {
      throw new Error("Testes iFood exigem manus-webdev-test e DATABASE_URL loopback isolada.");
    }
    const connection = await getDb();
    if (!connection) throw new Error("Banco isolado indisponível");
    db = connection;
    const ddl = readFileSync(new URL("./__tests__/ifoodImport.schema.sql", import.meta.url), "utf8");
    for (const statement of ddl.split(";").map(part => part.trim()).filter(Boolean)) {
      await db.execute(sql.raw(statement.replace("CREATE TABLE `", "CREATE TABLE IF NOT EXISTS `")));
    }
    for (const table of [ifoodPriceDivergences, ifoodImportedOrders, saleItems, productMovements,
      sales, ifoodImportLogs, ifoodProductMappings, productPrices, products, categories,
      operatorSessions, operatorPins, userCompanies, users, companies]) await db.delete(table);
    await db.insert(companies).values([{ id: companyId, name: "iFood isolado A" }, { id: otherCompanyId, name: "iFood isolado B" }]);
    await db.insert(users).values({ id: userId, name: "Admin isolado", role: "admin", loginMethod: "oauth" });
    await db.insert(userCompanies).values([{ userId, companyId, role: "admin" }, { userId, companyId: otherCompanyId, role: "admin" }]);
    await db.insert(operatorPins).values({ userId, pinHash: await hashPin("482619") });
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    await db.insert(operatorSessions).values({ id: sid, userId, authenticatedAt: now, confirmedAt: now,
      lastActivityAt: now, expiresAt: new Date(now.getTime() + 60 * 60 * 1000) });
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    const context = (activeCompanyId: number): TrpcContext => ({
      user, activeCompanyId, activeBranchId: 1, operatorSessionId: sid,
      req: { headers: {} } as TrpcContext["req"], res: {} as TrpcContext["res"],
    });
    caller = ifoodImportRouter.createCaller(context(companyId));
    otherCaller = ifoodImportRouter.createCaller(context(otherCompanyId));
    const [category] = await db.insert(categories).values({ name: "iFood isolado", companyId });
    const [product] = await db.insert(products).values({ name: "Produto da empresa A", companyId,
      categoryId: category.insertId, uom: "UN", currentStock: 100 });
    productId = product.insertId;
    const [other] = await db.insert(products).values({ name: "Produto da empresa B", companyId: otherCompanyId,
      categoryId: category.insertId, uom: "UN", currentStock: 100 });
    otherProductId = other.insertId;
    await db.insert(productPrices).values({ productId, channelId: 2, price: "10.00", companyId });
  }, 30000);

  beforeEach(async () => {
    // Só fixtures vazias da instância efêmera; nenhuma execução fora da guarda acima.
    for (const table of [ifoodPriceDivergences, ifoodImportedOrders, saleItems, productMovements, sales, ifoodImportLogs, ifoodProductMappings]) {
      await db.delete(table);
    }
    await db.update(products).set({ currentStock: 100 });
    await db.update(productPrices).set({ price: "10.00", companyId });
    await db.insert(ifoodProductMappings).values({ ifoodSku: "sku-a", productId, companyId, quantityMultiplier: 1 });
  });

  afterAll(async () => {
    if (db) await (db as typeof db & { $client: { end: () => Promise<void> } }).$client.end();
  });

  const request = (ids: string[], codes = ids.map(() => "1234"), sku = "sku-a") => ({
    orderIds: ids,
    ordersJson: JSON.stringify(ids.map((id, index) => ({ id_pedido_ifood: id,
      codigo_do_pedido_no_ifood: codes[index], status: "CONCLUDED", inicio_da_entrega: "2026-12-14 14:00:00", valor_total_dos_itens: 20 }))),
    itemsJson: JSON.stringify(ids.map(id => ({ id_pedido_ifood: id, sku, produto: "Produto", quantidade: 2, valor: 20 }))),
  });
  const prepared = (code = "1234", id = productId): PreparedIfoodOrder => ({
    ifoodOrderCode: code, orderDate: new Date("2026-12-14T17:00:00Z"), totalValue: 20,
    items: [{ productId: id, ifoodProductName: "Produto", quantity: 2, ifoodPrice: 10,
      lineTotal: 20, abrwfPrice: 10, hasPriceDivergence: false, divergencePercent: null }],
  });
  const counts = async () => ({
    sales: (await db.select().from(sales)).length,
    items: (await db.select().from(saleItems)).length,
    movements: (await db.select().from(productMovements)).length,
    imported: (await db.select().from(ifoodImportedOrders)).length,
    divergences: (await db.select().from(ifoodPriceDivergences)).length,
    stock: (await db.select().from(products).where(eq(products.id, productId)))[0].currentStock,
  });

  it("duas solicitações concorrentes do mesmo UUID criam uma venda e baixam estoque uma vez", async () => {
    const input = request([randomUUID()]);
    const results = await Promise.all([caller.importOrders(input), caller.importOrders(input)]);
    expect(results.reduce((sum, result) => sum + result.importedCount, 0)).toBe(1);
    expect(results.reduce((sum, result) => sum + result.alreadyImportedCount, 0)).toBe(1);
    expect(results.every(result => result.success && result.failedCount === 0)).toBe(true);
    expect(await counts()).toEqual({ sales: 1, items: 1, movements: 1, imported: 1, divergences: 0, stock: 98 });
    const [record] = await db.select().from(ifoodImportedOrders);
    expect(record.saleId).toBeTruthy();
    expect(record.orderValue).toBe("20.00");
    expect(record.orderDate?.toISOString()).toBe("2026-12-14T17:00:00.000Z");
  }, 30000);

  it("oito transações concorrentes no helper real disputam o UNIQUE global sem efeitos duplicados", async () => {
    const id = randomUUID();
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => persistIfoodOrder(db, {
      ifoodOrderId: id, companyId, branchId: 1, userId, logId: index + 1,
      prepareOrder: () => prepared(),
    })));
    expect(results.filter(result => result.status === "imported")).toHaveLength(1);
    expect(results.filter(result => result.status === "alreadyImported")).toHaveLength(7);
    expect(await counts()).toEqual({ sales: 1, items: 1, movements: 1, imported: 1, divergences: 0, stock: 98 });
  });

  it("reimportar todo o lote é idempotente e não gera efeitos novos", async () => {
    const input = request([randomUUID(), randomUUID()], ["1234", "5678"]);
    expect(await caller.importOrders(input)).toMatchObject({ importedCount: 2, totalValue: 40, failedCount: 0 });
    const before = await counts();
    expect(await caller.importOrders(input)).toEqual({ success: true, importedCount: 0,
      alreadyImportedCount: 2, failedCount: 0, skipped: 2, totalValue: 0, errors: [] });
    expect(await counts()).toEqual(before);
  });

  it("UUID repetido dentro do mesmo request é ignorado sem duplicar estoque", async () => {
    const id = randomUUID();
    const input = request([id]);
    input.orderIds = [id, id];
    expect(await caller.importOrders(input)).toMatchObject({ importedCount: 1, alreadyImportedCount: 1, failedCount: 0 });
    expect((await counts()).stock).toBe(98);
  });

  it("duplicidade confirmada pula a preparação mesmo sem mapeamento atual", async () => {
    const id = randomUUID();
    await caller.importOrders(request([id]));
    await db.delete(ifoodProductMappings);
    expect(await caller.importOrders(request([id]))).toMatchObject({ importedCount: 0, alreadyImportedCount: 1, failedCount: 0 });
    expect((await counts()).stock).toBe(98);
  });

  it("falha real no UPDATE final após estoque reverte venda, itens, movimento, divergência e reserva", async () => {
    const id = randomUUID();
    // 21 caracteres cabem em vendas/movimentos, mas excedem varchar(20) do código
    // do pedido. O erro do banco acontece apenas no UPDATE final, após o estoque.
    const bad = prepared("X".repeat(21));
    bad.items[0].hasPriceDivergence = true;
    bad.items[0].abrwfPrice = 9;
    bad.items[0].divergencePercent = 11.11;
    await expect(persistIfoodOrder(db, { ifoodOrderId: id, companyId, branchId: 1,
      userId, logId: 123, prepareOrder: () => bad })).rejects.toThrow("ifoodImportedOrders");
    expect(await counts()).toEqual({ sales: 0, items: 0, movements: 0, imported: 0, divergences: 0, stock: 100 });
    expect(await caller.importOrders(request([id]))).toMatchObject({ importedCount: 1, failedCount: 0 });
  });

  it("UUIDs diferentes com mesmo código curto são dois pedidos válidos", async () => {
    const input = request([randomUUID(), randomUUID()]);
    expect(await caller.importOrders(input)).toMatchObject({ importedCount: 2, alreadyImportedCount: 0, failedCount: 0, totalValue: 40 });
    expect(await counts()).toEqual({ sales: 2, items: 2, movements: 2, imported: 2, divergences: 0, stock: 96 });
  });

  it("UUID global já pertencente a outra empresa falha sem ser apropriado nem marcado como skipped", async () => {
    const id = randomUUID();
    await caller.importOrders(request([id]));
    const before = await counts();
    const result = await otherCaller.importOrders(request([id]));
    expect(result).toMatchObject({ success: false, importedCount: 0, alreadyImportedCount: 0, failedCount: 1, skipped: 0, totalValue: 0 });
    expect(result.errors[0]).toContain("outra empresa");
    expect(await counts()).toEqual(before);
    expect((await db.select().from(ifoodImportedOrders))[0].companyId).toBe(companyId);
  });

  it("mapeamento da empresa ativa para produto de outra empresa é rejeitado antes da venda", async () => {
    await db.update(ifoodProductMappings).set({ productId: otherProductId });
    const result = await caller.importOrders(request([randomUUID()]));
    expect(result).toMatchObject({ success: false, importedCount: 0, failedCount: 1, skipped: 0 });
    expect(result.errors[0]).toContain("não pertence");
    expect(await counts()).toEqual({ sales: 0, items: 0, movements: 0, imported: 0, divergences: 0, stock: 100 });
    expect((await db.select().from(products).where(eq(products.id, otherProductId)))[0].currentStock).toBe(100);
    await expect(caller.updateMapping({ ifoodSku: "novo", productId: otherProductId })).rejects.toThrow("não pertence");
    await expect(caller.updateChannelPrice({ productId: otherProductId, channelId: 2, newPrice: 1 })).rejects.toThrow("não pertence");
  });

  it("mapeamentos e preços de outra empresa não são usados no preparo", async () => {
    await db.update(ifoodProductMappings).set({ companyId: otherCompanyId });
    expect(await caller.importOrders(request([randomUUID()]))).toMatchObject({ success: false, importedCount: 0, failedCount: 1 });
    await db.update(ifoodProductMappings).set({ companyId });
    await db.update(productPrices).set({ companyId: otherCompanyId, price: "999.00" });
    expect(await caller.importOrders(request([randomUUID()]))).toMatchObject({ importedCount: 1, failedCount: 0 });
    expect((await counts()).divergences).toBe(0); // Sem preço da empresa não usar preço alheio.
  });

  it("mapeamento legado NULL só é aceito com produto da própria empresa", async () => {
    await db.update(ifoodProductMappings).set({ companyId: null });
    expect((await caller.listMappings({})).items).toHaveLength(1);
    expect(await caller.importOrders(request([randomUUID()]))).toMatchObject({ importedCount: 1, failedCount: 0 });
    await caller.updateMapping({ ifoodSku: "sku-a", productId });
    expect((await otherCaller.listMappings({})).items).toEqual([]);
    expect(await otherCaller.importOrders(request([randomUUID()]))).toMatchObject({ success: false, failedCount: 1 });
    await expect(otherCaller.updateMapping({ ifoodSku: "sku-a", productId: otherProductId })).rejects.toThrow("não pertence");
    expect((await counts()).stock).toBe(98);
  });

  it("lote parcial tem falhas separadas de skipped e exclusão é bloqueada", async () => {
    const good = randomUUID();
    const missing = randomUUID();
    const input = request([good]);
    input.orderIds.push(missing);
    const result = await caller.importOrders(input);
    expect(result).toMatchObject({ success: false, importedCount: 1, failedCount: 1,
      alreadyImportedCount: 0, skipped: 0, totalValue: 20 });
    const [log] = await db.select().from(ifoodImportLogs);
    expect(log.status).toBe("PARTIAL");
    expect(log.importedOrders).toBe(1);
    expect(log.skippedOrders).toBe(0);
    await expect(caller.deleteImport({ logId: log.id })).rejects.toThrow("Exclusão bloqueada");
    expect((await counts()).sales).toBe(1);
  });

  it("histórico, detalhes, pesquisa e exportação não expõem dados de outra empresa", async () => {
    await caller.importOrders(request([randomUUID()]));
    const [log] = await db.select().from(ifoodImportLogs);
    expect(await otherCaller.listImportHistory({})).toEqual([]);
    await expect(otherCaller.getImportDetails({ logId: log.id })).rejects.toThrow("não encontrado");
    await expect(otherCaller.deleteImport({ logId: log.id })).rejects.toThrow("não encontrado");
    expect(await otherCaller.exportMappings()).toEqual([]);
    expect(await otherCaller.searchProducts({ search: "empresa A" })).toEqual([]);
    expect((await otherCaller.listMappings({})).items).toEqual([]);
  });

  it("processFiles acusa conflito de UUID com outra empresa, não already_imported silencioso", async () => {
    const input = request([randomUUID()]);
    await caller.importOrders(input);
    await expect(otherCaller.processFiles(input)).rejects.toThrow("outra empresa");
  });
});
