import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

export const BATCH = "SANEAMENTO-IFOOD-20261214";
const COMPANY = 1;
const BRANCH = 1;
const LOG_IDS = [5370001, 5370002];
const APPROVED_DUPLICATE_IDS = [
  232440079, 232440082, 232440084, 232440085, 232440088, 232440091, 232440093,
  232440095, 232440097, 232440099, 232440101, 232440103, 232440107, 232440109,
  232440110, 232440113, 232440115, 232440117, 232440119, 232440121, 232440123,
  232440125, 232440127, 232440129, 232440131, 232440132, 232440135,
];
const moneyCents = value => Math.round(Number(value) * 100);
const placeholders = ids => ids.map(() => "?").join(",");
const signature = rows =>
  rows
    .map(row =>
      [
        row.productId,
        row.quantity,
        row.unitPrice,
        row.totalPrice,
        row.companyId,
        row.branchId,
      ].join("|")
    )
    .sort()
    .join(";");
const groupItems = rows => {
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row.saleId) || [];
    list.push(row);
    map.set(row.saleId, list);
  }
  return map;
};
const sameSale = (actual, expected) =>
  [
    "id",
    "companyId",
    "branchId",
    "saleType",
    "deliveryPlatform",
    "platformOrderId",
    "saleDate",
    "finalAmount",
    "createdAt",
  ].every(key => String(actual[key]) === String(expected[key]));

/** Operational tool for this one approved incident. Never called by an HTTP route. */
export async function sanitizeIncident(
  connection,
  evidence,
  { apply = false, saveSnapshot = () => {}, injectFailure = undefined } = {}
) {
  const duplicates = evidence.duplicates;
  assert.equal(
    duplicates.length,
    27,
    "Evidence must contain exactly 27 approved duplicate sales."
  );
  assert.deepEqual(
    duplicates.map(row => row.duplicateSaleId).sort((a, b) => a - b),
    APPROVED_DUPLICATE_IDS
  );
  assert.equal(evidence.canonicalOrders.length, 107);
  assert.equal(
    duplicates.reduce((sum, row) => sum + moneyCents(row.amount), 0),
    92173
  );
  assert.equal(
    duplicates.reduce(
      (sum, row) =>
        sum +
        row.duplicateItems.reduce((n, item) => n + Number(item.quantity), 0),
      0
    ),
    155
  );
  const select = async (sql, parameters = []) =>
    (await connection.execute(sql, parameters))[0];
  const mutate = async (sql, parameters) =>
    (await connection.execute(sql, parameters))[0];
  const allIds = [
    ...new Set([
      ...evidence.canonicalOrders.map(row => row.saleId),
      ...APPROVED_DUPLICATE_IDS,
    ]),
  ].sort((a, b) => a - b);
  assert.equal(allIds.length, 134);
  let committed = false;
  await connection.beginTransaction();
  try {
    // Same ordered locks serialize an accidental second execution of this tool.
    const sales = await select(
      `SELECT * FROM sales WHERE companyId=? AND id IN (${placeholders(allIds)}) ORDER BY id FOR UPDATE`,
      [COMPANY, ...allIds]
    );
    assert.equal(
      sales.length,
      allIds.length,
      "A sale is missing or belongs to a different company."
    );
    const salesById = new Map(sales.map(sale => [sale.id, sale]));
    const previous = await select(
      "SELECT * FROM auditLog WHERE companyId=? AND entityType=? AND entityName=? LIMIT 1",
      [COMPANY, "SANEAMENTO_IFOOD_20261214", BATCH]
    );
    if (previous.length) {
      assert(
        APPROVED_DUPLICATE_IDS.every(
          id =>
            salesById.get(id).status === "CANCELLED" &&
            String(salesById.get(id).cancellationReason).includes(BATCH)
        ),
        "Batch receipt conflicts with current sale statuses."
      );
      const returns = await select(
        "SELECT COUNT(*) count,COALESCE(SUM(quantity),0) units FROM productMovements WHERE companyId=? AND type=? AND documentNumber LIKE ?",
        [COMPANY, "ESTORNO", `${BATCH}-DUP-%`]
      );
      assert.equal(Number(returns[0].count), 48);
      assert.equal(Number(returns[0].units), 155);
      await connection.rollback();
      return {
        status: "ALREADY_APPLIED",
        batch: BATCH,
        cancelledDuplicates: 27,
        returnedUnits: 155,
      };
    }
    const items = await select(
      `SELECT * FROM saleItems WHERE companyId=? AND saleId IN (${placeholders(allIds)}) ORDER BY saleId,id FOR UPDATE`,
      [COMPANY, ...allIds]
    );
    const itemsBySale = groupItems(items);
    const links = await select(
      `SELECT * FROM ifoodImportedOrders WHERE saleId IN (${placeholders(allIds)}) OR importLogId IN (?,?) ORDER BY id FOR UPDATE`,
      [...allIds, ...LOG_IDS]
    );
    assert.equal(links.length, 107);
    assert(
      links.every(
        link =>
          link.companyId === COMPANY &&
          link.branchId === BRANCH &&
          LOG_IDS.includes(link.importLogId)
      )
    );
    const logs = await select(
      "SELECT * FROM ifoodImportLogs WHERE companyId=? AND id IN (?,?) ORDER BY id",
      [COMPANY, ...LOG_IDS]
    );
    assert.equal(logs.length, 2);
    const financial = await select(
      `SELECT s.id,
      (SELECT COUNT(*) FROM revenueEntries r WHERE r.saleId=s.id) revenueEntries,
      (SELECT COUNT(*) FROM journalSources j WHERE j.sourceType='sale' AND j.sourceId=s.id) journalSources,
      (SELECT COUNT(*) FROM receivables r WHERE r.saleId=s.id) receivables
      FROM sales s WHERE s.companyId=? AND s.id IN (${placeholders(APPROVED_DUPLICATE_IDS)})`,
      [COMPANY, ...APPROVED_DUPLICATE_IDS]
    );
    assert(
      financial.every(
        row =>
          Number(row.revenueEntries) === 0 &&
          Number(row.journalSources) === 0 &&
          Number(row.receivables) === 0
      ),
      "Financial artifacts require their own formal reversal."
    );
    const originalMovementIds = [
      ...new Set(duplicates.flatMap(row => row.stockMovementIds)),
    ].sort((a, b) => a - b);
    const originalMovements = await select(
      `SELECT * FROM productMovements WHERE companyId=? AND id IN (${placeholders(originalMovementIds)}) ORDER BY id FOR UPDATE`,
      [COMPANY, ...originalMovementIds]
    );
    assert.equal(originalMovements.length, originalMovementIds.length);
    const actorIds = [
      ...new Set(APPROVED_DUPLICATE_IDS.map(id => salesById.get(id).createdBy)),
    ];
    assert.equal(actorIds.length, 1);
    const [actor] = await select(
      "SELECT id,name,role,blocked FROM users WHERE id=?",
      [actorIds[0]]
    );
    assert(
      actor && actor.role === "admin" && !actor.blocked,
      "Original incident actor must be an active administrator."
    );
    const productDeltas = new Map();
    for (const canonical of evidence.canonicalOrders) {
      const sale = salesById.get(canonical.saleId);
      const expected = evidence.sales.find(row => row.id === canonical.saleId);
      assert(
        expected && sale.status === "ACTIVE" && sameSale(sale, expected),
        `Canonical sale ${canonical.saleId} changed.`
      );
      assert.equal(
        signature(itemsBySale.get(sale.id) || []),
        signature(evidence.items.filter(item => item.saleId === sale.id)),
        `Canonical items ${sale.id} changed.`
      );
      const link = links.find(
        row => row.ifoodOrderId === canonical.ifoodOrderId
      );
      assert(
        link &&
          link.saleId === sale.id &&
          link.importLogId === canonical.importLogId,
        "Canonical UUID link changed."
      );
    }
    for (const duplicate of duplicates) {
      const sale = salesById.get(duplicate.duplicateSaleId);
      const canonical = salesById.get(duplicate.canonicalSaleId);
      const expected = evidence.sales.find(row => row.id === sale.id);
      assert(
        sale.status === "ACTIVE" && sameSale(sale, expected),
        `Duplicate sale ${sale.id} changed or was cancelled.`
      );
      assert(
        !links.some(link => link.saleId === sale.id),
        "A duplicate gained a canonical UUID link."
      );
      assert(
        canonical.status === "ACTIVE" &&
          canonical.saleDate === sale.saleDate &&
          canonical.platformOrderId === sale.platformOrderId &&
          moneyCents(canonical.finalAmount) === moneyCents(sale.finalAmount)
      );
      const currentItems = itemsBySale.get(sale.id) || [];
      assert.equal(
        signature(currentItems),
        signature(duplicate.duplicateItems)
      );
      assert.equal(
        signature(currentItems),
        signature(itemsBySale.get(canonical.id) || [])
      );
      const original = originalMovements.filter(row =>
        duplicate.stockMovementIds.includes(row.id)
      );
      const byProduct = new Map();
      for (const movement of original) {
        const prior = evidence.movements.find(row => row.id === movement.id);
        assert(
          prior &&
            [
              "id",
              "productId",
              "quantity",
              "date",
              "type",
              "documentNumber",
              "companyId",
              "branchId",
              "createdAt",
            ].every(key => String(movement[key]) === String(prior[key])),
          "Original stock movement changed."
        );
        assert(
          movement.type === "SAIDA" &&
            movement.documentNumber === `IFOOD-${duplicate.code}` &&
            movement.date === sale.saleDate &&
            movement.branchId === BRANCH
        );
        byProduct.set(
          movement.productId,
          (byProduct.get(movement.productId) || 0) + Number(movement.quantity)
        );
      }
      const expectedQuantities = new Map();
      for (const item of currentItems)
        expectedQuantities.set(
          item.productId,
          (expectedQuantities.get(item.productId) || 0) + Number(item.quantity)
        );
      assert.equal(byProduct.size, expectedQuantities.size);
      for (const [id, quantity] of expectedQuantities) {
        assert.equal(
          byProduct.get(id),
          -2 * quantity,
          "The double deduction is no longer proven."
        );
        productDeltas.set(id, (productDeltas.get(id) || 0) + quantity);
      }
    }
    const productIds = [...productDeltas.keys()].sort((a, b) => a - b);
    const products = await select(
      `SELECT * FROM products WHERE companyId=? AND id IN (${placeholders(productIds)}) ORDER BY id FOR UPDATE`,
      [COMPANY, ...productIds]
    );
    assert.equal(
      products.length,
      productIds.length,
      "An affected product belongs to another company or is missing."
    );
    assert(
      products.every(
        product => product.branchId === BRANCH && product.currentStock !== null
      )
    );
    const summary = {
      batch: BATCH,
      companyId: COMPANY,
      branchId: BRANCH,
      canonicalOrders: 107,
      canonicalRevenueCents: 460823,
      cancelledDuplicates: 27,
      removedExcessRevenueCents: 92173,
      returnMovementCount: 48,
      returnedUnits: 155,
      affectedProducts: productIds.length,
    };
    const snapshot = {
      capturedAt: new Date().toISOString(),
      summary,
      sales,
      items,
      links,
      logs,
      financial,
      products,
      originalMovements,
    };
    // The snapshot must be durably saved BEFORE the first mutation.
    saveSnapshot(snapshot);
    if (!apply) {
      await connection.rollback();
      return { status: "DRY_RUN_VALIDATED", ...summary };
    }
    for (const product of products) {
      const delta = productDeltas.get(product.id);
      const changed = await mutate(
        "UPDATE products SET currentStock=currentStock+? WHERE id=? AND companyId=? AND branchId=?",
        [delta, product.id, COMPANY, BRANCH]
      );
      assert.equal(changed.affectedRows, 1);
    }
    for (const duplicate of duplicates) {
      const sale = salesById.get(duplicate.duplicateSaleId);
      const currentItems = itemsBySale.get(sale.id);
      for (const item of currentItems) {
        await mutate(
          "INSERT INTO productMovements (companyId,branchId,productId,date,type,quantity,documentNumber,userId,notes) VALUES (?,?,?,UTC_TIMESTAMP(),?,?,?,?,?)",
          [
            COMPANY,
            BRANCH,
            item.productId,
            "ESTORNO",
            String(item.quantity),
            `${BATCH}-DUP-${sale.id}`,
            actor.id,
            `Estorno exclusivo da cópia de importação do pedido #${duplicate.code}; UUID ${duplicate.uuid}; venda válida ${duplicate.canonicalSaleId}.`,
          ]
        );
      }
      const reason = `${BATCH}: cópia de importação concorrente; pedido #${duplicate.code}; UUID ${duplicate.uuid}; venda válida preservada #${duplicate.canonicalSaleId}.`;
      const changed = await mutate(
        "UPDATE sales SET status='CANCELLED',cancelledAt=UTC_TIMESTAMP(),cancelledBy=?,cancellationReason=? WHERE id=? AND companyId=? AND branchId=? AND status='ACTIVE'",
        [actor.id, reason, sale.id, COMPANY, BRANCH]
      );
      assert.equal(changed.affectedRows, 1);
      await mutate(
        "INSERT INTO auditLog (companyId,branchId,entityType,entityId,entityName,action,changes,userId,userName) VALUES (?,?,?,?,?,?,?,?,?)",
        [
          COMPANY,
          BRANCH,
          "VENDA_IFOOD_SANEAMENTO",
          sale.id,
          `${BATCH} — pedido #${duplicate.code}`,
          "EDICAO",
          JSON.stringify({
            batch: BATCH,
            uuid: duplicate.uuid,
            canonicalSaleId: duplicate.canonicalSaleId,
            before: sale,
            after: { status: "CANCELLED", reason },
            returnedItems: currentItems,
            originalMovementIds: duplicate.stockMovementIds,
          }),
          actor.id,
          `Saneamento iFood autorizado — ${actor.name || "Administrador"}`,
        ]
      );
    }
    if (injectFailure) await injectFailure(); // Dependency for isolated rollback regression only.
    const afterProducts = await select(
      `SELECT id,currentStock FROM products WHERE companyId=? AND id IN (${placeholders(productIds)})`,
      [COMPANY, ...productIds]
    );
    for (const product of products)
      assert.equal(
        Number(afterProducts.find(row => row.id === product.id).currentStock),
        Number(product.currentStock) + productDeltas.get(product.id)
      );
    const active = await select(
      `SELECT COUNT(*) count,COALESCE(SUM(finalAmount),0) total FROM sales WHERE companyId=? AND status='ACTIVE' AND id IN (${placeholders(allIds)})`,
      [COMPANY, ...allIds]
    );
    assert.equal(Number(active[0].count), 107);
    assert.equal(moneyCents(active[0].total), 460823);
    const returns = await select(
      "SELECT COUNT(*) count,COALESCE(SUM(quantity),0) units FROM productMovements WHERE companyId=? AND type=? AND documentNumber LIKE ?",
      [COMPANY, "ESTORNO", `${BATCH}-DUP-%`]
    );
    assert.equal(Number(returns[0].count), 48);
    assert.equal(Number(returns[0].units), 155);
    await mutate(
      "INSERT INTO auditLog (companyId,branchId,entityType,entityId,entityName,action,changes,userId,userName) VALUES (?,?,?,?,?,?,?,?,?)",
      [
        COMPANY,
        BRANCH,
        "SANEAMENTO_IFOOD_20261214",
        20261214,
        BATCH,
        "CRIACAO",
        JSON.stringify({
          ...summary,
          duplicateSaleIds: APPROVED_DUPLICATE_IDS,
          logIds: LOG_IDS,
          productDeltas: Object.fromEntries(productDeltas),
          snapshotDigest: crypto
            .createHash("sha256")
            .update(JSON.stringify(snapshot))
            .digest("hex"),
        }),
        actor.id,
        `Saneamento iFood autorizado — ${actor.name || "Administrador"}`,
      ]
    );
    await connection.commit();
    committed = true;
    return {
      status: "APPLIED",
      ...summary,
      productDeltas: Object.fromEntries(productDeltas),
    };
  } catch (error) {
    if (!committed) await connection.rollback();
    throw error;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const apply = process.argv.includes("--apply");
  if (apply)
    assert(
      process.argv.includes("--approved-incident-20261214"),
      "Explicit incident approval flag required."
    );
  const evidencePath =
    process.env.IFOOD_INCIDENT_EVIDENCE ||
    "/home/ubuntu/outputs/auditoria-ifood-2026-12-14.json";
  const outputDir =
    process.env.IFOOD_INCIDENT_OUTPUT ||
    "/home/ubuntu/outputs/saneamento-ifood-2026-12-14";
  const evidence = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
  const url = new URL(process.env.DATABASE_URL);
  const connection = await mysql.createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    ssl:
      url.protocol === "mysql:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname)
        ? undefined
        : { rejectUnauthorized: true },
    dateStrings: true,
    multipleStatements: false,
  });
  try {
    fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    const result = await sanitizeIncident(connection, evidence, {
      apply,
      saveSnapshot: snapshot => {
        const file = path.join(
          outputDir,
          `snapshot-${apply ? "pre-aplicacao" : "validacao"}-${Date.now()}.json`
        );
        fs.writeFileSync(file, JSON.stringify(snapshot, null, 2) + "\n", {
          mode: 0o600,
          flag: "wx",
        });
        console.log(`Snapshot salvo: ${file}`);
      },
    });
    fs.writeFileSync(
      path.join(outputDir, `${apply ? "resultado-aplicado" : "dry-run"}.json`),
      JSON.stringify(result, null, 2) + "\n",
      { mode: 0o600 }
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await connection.end();
  }
}
