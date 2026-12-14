import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
const folder =
  process.env.IFOOD_INCIDENT_OUTPUT ||
  "/home/ubuntu/outputs/saneamento-ifood-2026-12-14";
const names = fs
  .readdirSync(folder)
  .filter(name => name.startsWith("snapshot-pre-aplicacao-"))
  .sort();
assert(names.length, "Pre-application snapshot required.");
const before = JSON.parse(
  fs.readFileSync(path.join(folder, names.at(-1)), "utf8")
);
const result = JSON.parse(
  fs.readFileSync(path.join(folder, "resultado-aplicado.json"), "utf8")
);
const allIds = before.sales.map(row => row.id);
const p = allIds.map(() => "?").join(",");
const u = new URL(process.env.DATABASE_URL);
const db = await mysql.createConnection({
  host: u.hostname,
  port: Number(u.port || 3306),
  user: decodeURIComponent(u.username),
  password: decodeURIComponent(u.password),
  database: u.pathname.slice(1),
  ssl: { rejectUnauthorized: true },
  dateStrings: true,
  multipleStatements: false,
});
const select = async (sql, params = []) => {
  assert(/^SELECT\s/i.test(sql.trim()) && !sql.includes(";"));
  return (await db.execute(sql, params))[0];
};
try {
  const sales = await select(
    `SELECT * FROM sales WHERE companyId=1 AND id IN (${p}) ORDER BY id`,
    allIds
  );
  const links = await select(
    "SELECT * FROM ifoodImportedOrders WHERE companyId=1 AND importLogId IN (5370001,5370002) ORDER BY id"
  );
  const items = await select(
    `SELECT * FROM saleItems WHERE companyId=1 AND saleId IN (${p}) ORDER BY saleId,id`,
    allIds
  );
  assert.deepEqual(
    items,
    before.items,
    "Sale items must be preserved exactly."
  );
  assert.deepEqual(
    links,
    before.links,
    "The canonical UUID links must be preserved exactly."
  );
  const canonicalIds = new Set(links.map(row => row.saleId));
  const canonical = sales.filter(s => canonicalIds.has(s.id));
  const duplicates = sales.filter(s => !canonicalIds.has(s.id));
  assert.equal(canonical.length, 107);
  assert(canonical.every(s => s.status === "ACTIVE"));
  for (const row of canonical)
    assert.deepEqual(
      row,
      before.sales.find(s => s.id === row.id),
      "Canonical sale changed."
    );
  assert.equal(duplicates.length, 27);
  assert(
    duplicates.every(
      s =>
        s.status === "CANCELLED" &&
        String(s.cancellationReason).includes(result.batch)
    )
  );
  const oldIds = before.originalMovements.map(m => m.id);
  const oldMovements = await select(
    `SELECT * FROM productMovements WHERE companyId=1 AND id IN (${oldIds.map(() => "?").join(",")}) ORDER BY id`,
    oldIds
  );
  assert.deepEqual(
    oldMovements,
    before.originalMovements,
    "Original deductions must remain unchanged."
  );
  const returns = await select(
    "SELECT * FROM productMovements WHERE companyId=1 AND type='ESTORNO' AND documentNumber LIKE ? ORDER BY id",
    [`${result.batch}-DUP-%`]
  );
  assert.equal(returns.length, 48);
  assert.equal(
    returns.reduce((n, m) => n + Number(m.quantity), 0),
    155
  );
  const logs = await select(
    "SELECT * FROM ifoodImportLogs WHERE companyId=1 AND id IN (5370001,5370002) ORDER BY id"
  );
  assert.deepEqual(logs, before.logs);
  const audit = await select(
    "SELECT entityType,COUNT(*) count FROM auditLog WHERE companyId=1 AND entityName LIKE ? GROUP BY entityType",
    [`${result.batch}%`]
  );
  assert.equal(
    Number(audit.find(a => a.entityType === "VENDA_IFOOD_SANEAMENTO")?.count),
    27
  );
  assert.equal(
    Number(
      audit.find(a => a.entityType === "SANEAMENTO_IFOOD_20261214")?.count
    ),
    1
  );
  const summary = {
    verifiedAt: new Date().toISOString(),
    companyId: 1,
    canonicalOrders: 107,
    canonicalRevenueCents: canonical.reduce(
      (n, s) => n + Math.round(Number(s.finalAmount) * 100),
      0
    ),
    cancelledDuplicates: 27,
    removedExcessRevenueCents: duplicates.reduce(
      (n, s) => n + Math.round(Number(s.finalAmount) * 100),
      0
    ),
    returnMovementCount: 48,
    returnedUnits: 155,
    canonicalSalesUnchanged: true,
    allItemsUnchanged: true,
    canonicalLinksUnchanged: true,
    originalMovementsUnchanged: true,
    importLogsUnchanged: true,
    auditRecords: 28,
  };
  assert.equal(summary.canonicalRevenueCents, 460823);
  assert.equal(summary.removedExcessRevenueCents, 92173);
  fs.writeFileSync(
    path.join(folder, "verificacao-independente.json"),
    JSON.stringify(summary, null, 2) + "\n",
    { mode: 0o600 }
  );
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await db.end();
}
