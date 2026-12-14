import assert from "node:assert/strict";
import fs from "node:fs";
import test, { before, after } from "node:test";
import mysql from "mysql2/promise";
import { sanitizeIncident, BATCH } from "./sanitize-ifood-december-2026.mjs";

assert.equal(
  process.env.MANUS_WEBDEV_TEST_ACTIVE,
  "1",
  "Only the isolated Webdev environment may execute these tests."
);
const url = new URL(process.env.DATABASE_URL);
assert(
  ["127.0.0.1", "localhost"].includes(url.hostname),
  "Production hosts are forbidden."
);
const evidence = JSON.parse(
  fs.readFileSync(
    new URL(
      "./fixtures/ifood-incident-december-2026.test.json",
      import.meta.url
    ),
    "utf8"
  )
);
let db;
const run = async (sql, params = []) => (await db.query(sql, params))[0];
const bulk = async (table, columns, rows) => {
  if (!rows.length) return;
  const values = rows.map(row => columns.map(column => row[column] ?? null));
  await db.query(`INSERT INTO ${table} (${columns.join(",")}) VALUES ?`, [
    values,
  ]);
};
const ddl = [
  `CREATE TABLE sales (id INT PRIMARY KEY,companyId INT,branchId INT,saleType VARCHAR(30),deliveryPlatform VARCHAR(30),platformOrderId VARCHAR(100),saleDate TIMESTAMP NULL,finalAmount DECIMAL(10,2),createdAt TIMESTAMP NULL,createdBy VARCHAR(64),status VARCHAR(30),cancelledAt TIMESTAMP NULL,cancelledBy VARCHAR(64),cancellationReason TEXT)`,
  `CREATE TABLE saleItems (id INT PRIMARY KEY AUTO_INCREMENT,saleId INT,companyId INT,branchId INT,productId INT,quantity INT,unitPrice DECIMAL(10,2),totalPrice DECIMAL(10,2))`,
  `CREATE TABLE ifoodImportedOrders (id INT PRIMARY KEY AUTO_INCREMENT,companyId INT,branchId INT,ifoodOrderId VARCHAR(64) UNIQUE,ifoodOrderCode VARCHAR(20),saleId INT,importLogId INT)`,
  `CREATE TABLE ifoodImportLogs (id INT PRIMARY KEY,companyId INT,status VARCHAR(30))`,
  `CREATE TABLE productMovements (id INT PRIMARY KEY AUTO_INCREMENT,companyId INT,branchId INT,productId INT,date TIMESTAMP NULL,type VARCHAR(30),quantity DECIMAL(10,3),documentNumber VARCHAR(100),userId VARCHAR(64),notes TEXT,createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE products (id INT PRIMARY KEY,companyId INT,branchId INT,currentStock INT)`,
  `CREATE TABLE auditLog (id INT PRIMARY KEY AUTO_INCREMENT,companyId INT,branchId INT,entityType VARCHAR(50),entityId INT,entityName VARCHAR(300),action VARCHAR(30),changes TEXT,userId VARCHAR(64),userName VARCHAR(200))`,
  `CREATE TABLE users (id VARCHAR(64) PRIMARY KEY,name VARCHAR(100),role VARCHAR(30),blocked INT)`,
  `CREATE TABLE revenueEntries (id INT PRIMARY KEY,saleId INT)`,
  `CREATE TABLE journalSources (id INT PRIMARY KEY,sourceType VARCHAR(30),sourceId INT)`,
  `CREATE TABLE receivables (id INT PRIMARY KEY,saleId INT)`,
];
const tables = [
  "auditLog",
  "productMovements",
  "saleItems",
  "ifoodImportedOrders",
  "ifoodImportLogs",
  "products",
  "sales",
  "users",
  "revenueEntries",
  "journalSources",
  "receivables",
];
async function seed() {
  for (const table of tables) await run(`DELETE FROM ${table}`);
  await bulk(
    "sales",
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
      "createdBy",
      "status",
    ],
    evidence.sales.map(s => ({ ...s, createdBy: "incident-admin" }))
  );
  await bulk(
    "saleItems",
    [
      "saleId",
      "companyId",
      "branchId",
      "productId",
      "quantity",
      "unitPrice",
      "totalPrice",
    ],
    evidence.items
  );
  await bulk(
    "ifoodImportedOrders",
    [
      "companyId",
      "branchId",
      "ifoodOrderId",
      "ifoodOrderCode",
      "saleId",
      "importLogId",
    ],
    evidence.canonicalOrders
  );
  await bulk(
    "ifoodImportLogs",
    ["id", "companyId", "status"],
    [
      { id: 5370001, companyId: 1, status: "PARTIAL" },
      { id: 5370002, companyId: 1, status: "PARTIAL" },
    ]
  );
  await bulk(
    "productMovements",
    [
      "id",
      "companyId",
      "branchId",
      "productId",
      "date",
      "type",
      "quantity",
      "documentNumber",
      "createdAt",
    ],
    evidence.movements
  );
  const productIds = [...new Set(evidence.items.map(i => i.productId))];
  await bulk(
    "products",
    ["id", "companyId", "branchId", "currentStock"],
    productIds.map(id => ({ id, companyId: 1, branchId: 1, currentStock: 77 }))
  );
  await run(
    "INSERT INTO users (id,name,role,blocked) VALUES ('incident-admin','Test admin','admin',0)"
  );
  await run(
    "INSERT INTO sales (id,companyId,branchId,saleType,status,finalAmount) VALUES (999999999,2,2,'DELIVERY','ACTIVE',12.34)"
  );
  await run(
    "INSERT INTO products (id,companyId,branchId,currentStock) VALUES (999999999,2,2,123)"
  );
}
before(async () => {
  db = await mysql.createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    dateStrings: true,
    multipleStatements: false,
  });
  for (const sql of ddl) await run(sql);
});
after(async () => {
  if (db) await db.end();
});

test("dry-run performs no writes and captures the complete incident", async () => {
  await seed();
  let snapshot;
  const result = await sanitizeIncident(db, evidence, {
    saveSnapshot: s => {
      snapshot = s;
    },
  });
  assert.equal(result.status, "DRY_RUN_VALIDATED");
  assert.equal(snapshot.sales.length, 134);
  assert.equal(snapshot.links.length, 107);
  assert.equal(
    (
      await run(
        "SELECT COUNT(*) n FROM sales WHERE companyId=1 AND status='ACTIVE'"
      )
    )[0].n,
    134
  );
  assert.equal((await run("SELECT COUNT(*) n FROM auditLog"))[0].n, 0);
  assert(
    (await run("SELECT currentStock FROM products WHERE companyId=1")).every(
      p => p.currentStock === 77
    )
  );
});
test("approved repair cancels exactly 27, returns 155 units and preserves canonical and company 2", async () => {
  await seed();
  const beforeItems = await run("SELECT * FROM saleItems ORDER BY id");
  const beforeMoves = await run("SELECT * FROM productMovements ORDER BY id");
  const result = await sanitizeIncident(db, evidence, { apply: true });
  assert.equal(result.status, "APPLIED");
  assert.equal(result.cancelledDuplicates, 27);
  assert.equal(result.returnedUnits, 155);
  const active = (
    await run(
      "SELECT COUNT(*) n,SUM(finalAmount) amount FROM sales WHERE companyId=1 AND status='ACTIVE'"
    )
  )[0];
  assert.equal(active.n, 107);
  assert.equal(active.amount, "4608.23");
  assert.deepEqual(
    await run("SELECT * FROM saleItems ORDER BY id"),
    beforeItems
  );
  const oldMoves = await run(
    `SELECT * FROM productMovements WHERE id IN (${beforeMoves.map(() => "?").join(",")}) ORDER BY id`,
    beforeMoves.map(m => m.id)
  );
  assert.deepEqual(oldMoves, beforeMoves);
  assert.equal(
    (
      await run(
        "SELECT COUNT(*) n,SUM(quantity) units FROM productMovements WHERE type='ESTORNO'"
      )
    )[0].n,
    48
  );
  for (const [id, delta] of Object.entries(result.productDeltas))
    assert.equal(
      (await run("SELECT currentStock FROM products WHERE id=?", [id]))[0]
        .currentStock,
      77 + delta
    );
  assert.equal(
    (await run("SELECT currentStock FROM products WHERE id=999999999"))[0]
      .currentStock,
    123
  );
  assert.equal(
    (await run("SELECT status FROM sales WHERE id=999999999"))[0].status,
    "ACTIVE"
  );
  assert.equal(
    (await run("SELECT COUNT(*) n FROM ifoodImportedOrders"))[0].n,
    107
  );
  assert.equal((await run("SELECT COUNT(*) n FROM auditLog"))[0].n, 28);
  const countBefore = (await run("SELECT COUNT(*) n FROM productMovements"))[0]
    .n;
  const repeated = await sanitizeIncident(db, evidence, { apply: true });
  assert.equal(repeated.status, "ALREADY_APPLIED");
  assert.equal(
    (await run("SELECT COUNT(*) n FROM productMovements"))[0].n,
    countBefore
  );
});
test("a failure after cancellations rolls back stock, sales, movements and audit", async () => {
  await seed();
  await assert.rejects(
    sanitizeIncident(db, evidence, {
      apply: true,
      injectFailure: () => {
        throw new Error("Injected failure");
      },
    }),
    /Injected failure/
  );
  assert.equal(
    (
      await run(
        "SELECT COUNT(*) n FROM sales WHERE companyId=1 AND status='ACTIVE'"
      )
    )[0].n,
    134
  );
  assert.equal((await run("SELECT COUNT(*) n FROM auditLog"))[0].n, 0);
  assert.equal(
    (
      await run("SELECT COUNT(*) n FROM productMovements WHERE type='ESTORNO'")
    )[0].n,
    0
  );
  assert(
    (await run("SELECT currentStock FROM products WHERE companyId=1")).every(
      p => p.currentStock === 77
    )
  );
});
test("financial artifacts block all mutations", async () => {
  await seed();
  await run("INSERT INTO revenueEntries (id,saleId) VALUES (1,?)", [
    evidence.duplicates[0].duplicateSaleId,
  ]);
  await assert.rejects(
    sanitizeIncident(db, evidence, { apply: true }),
    /Financial artifacts/
  );
  assert.equal(
    (
      await run(
        "SELECT COUNT(*) n FROM sales WHERE companyId=1 AND status='ACTIVE'"
      )
    )[0].n,
    134
  );
});
test("changed canonical items or snapshot persistence failure block before writes", async () => {
  await seed();
  await run("UPDATE saleItems SET quantity=quantity+1 WHERE saleId=? LIMIT 1", [
    evidence.canonicalOrders[0].saleId,
  ]);
  await assert.rejects(
    sanitizeIncident(db, evidence, { apply: true }),
    /Canonical items/
  );
  await seed();
  await assert.rejects(
    sanitizeIncident(db, evidence, {
      apply: true,
      saveSnapshot: () => {
        throw new Error("Snapshot unavailable");
      },
    }),
    /Snapshot unavailable/
  );
  assert.equal((await run("SELECT COUNT(*) n FROM auditLog"))[0].n, 0);
});
