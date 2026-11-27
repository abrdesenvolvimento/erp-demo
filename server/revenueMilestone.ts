import { sql, type SQL } from "drizzle-orm";

export const REVENUE_MILESTONE_KEY = "revenue-2026-companies-1-2-million";
export const REVENUE_MILESTONE_YEAR = 2026;
export const REVENUE_MILESTONE_TARGET = "1000000.00";
export const REVENUE_MILESTONE_TIME_ZONE = "America/Sao_Paulo";
export const REVENUE_MILESTONE_LEASE_SECONDS = 120;
const TARGET_CENTS = 100000000n;
const YEAR_START_UTC = "2026-01-01 03:00:00.000";
const YEAR_END_UTC = "2027-01-01 03:00:00.000";
const YEAR_END_INSTANT = Date.parse("2027-01-01T03:00:00.000Z");
const MAX_DECIMAL_18_2_CENTS = 999999999999999999n;

export interface RevenueMilestoneDb {
  execute(statement: SQL): PromiseLike<unknown>;
}

/** Required authorization runs on every request, before any milestone/financial read. */
export interface RevenueMilestoneDependencies {
  getDb: () => PromiseLike<RevenueMilestoneDb | null | undefined>;
  authorize: (db: RevenueMilestoneDb, userId: string) => PromiseLike<boolean>;
  now?: () => Date;
  /** Runtime detector also runs from sale completion; optional for legacy adapters. */
  detect?: (db: RevenueMilestoneDb, now: Date) => PromiseLike<boolean>;
}

/** The userId comes exclusively from the authenticated server context, never RPC input. */
export interface RevenueMilestoneRequest {
  userId: string;
  viewToken: string;
}

export interface RevenueMilestoneCrossing {
  heading: string;
  reference: string;
  companyName: string;
  channelName: string;
  amountFormatted: string;
  saleDateUtc: string | null;
  competenceDate: string | null;
  registeredAtUtc: string | null;
  beforeFormatted: string;
  afterFormatted: string;
  attributionNote: string;
}

export interface RevenueMilestoneNotice {
  key: string;
  title: string;
  message: string;
  totalFormatted: string;
  observedAtUtc: string;
  leaseExpiresAtUtc: string;
  crossing?: RevenueMilestoneCrossing;
}

export interface RevenueMilestonePollResult {
  notice: RevenueMilestoneNotice | null;
  finished: boolean;
}

export class RevenueMilestoneForbiddenError extends Error {
  constructor() {
    super("Acesso negado ao aviso de faturamento.");
    this.name = "RevenueMilestoneForbiddenError";
  }
}

export interface RevenueMilestonePeriod {
  year: number;
  observedAtUtc: string;
  observedDateSaoPaulo: string;
  salesStartUtc: string;
  salesEndUtcExclusive: string;
  salesObservedThroughUtc: string;
  adjustmentsStartDate: string;
  adjustmentsThroughDate: string;
}

type Row = Record<string, unknown>;
function isRow(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Supports direct adapter rows and mysql2 [rows, fields], rejecting malformed shapes. */
export function rowsFromResult(result: unknown): Row[] {
  if (!Array.isArray(result)) throw new Error("Invalid query result");
  let rows: unknown[] = result;
  if (Array.isArray(result[0])) {
    if (result.length !== 2 || !Array.isArray(result[1]))
      throw new Error("Invalid mysql2 query result");
    rows = result[0];
  }
  if (!rows.every(isRow)) throw new Error("Invalid query rows");
  return rows;
}

export function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  if (!isRow(header) || (header.affectedRows !== 0 && header.affectedRows !== 1))
    throw new Error("Invalid affected-row result");
  return header.affectedRows;
}

/** The database identity, both admin memberships and both active companies are rechecked. */
export async function authorizeRevenueMilestoneAdministrator(
  db: RevenueMilestoneDb,
  userId: string
): Promise<boolean> {
  const rows = rowsFromResult(await db.execute(sql`
    SELECT DISTINCT uc.companyId AS companyId
    FROM users AS u
    INNER JOIN userCompanies AS uc ON uc.userId = u.id
    INNER JOIN companies AS c ON c.id = uc.companyId
    WHERE u.id = ${userId} AND u.role = 'admin' AND u.blocked = 0
      AND uc.role = 'admin' AND uc.companyId IN (1, 2) AND c.active = 1
      AND NOT EXISTS (
        SELECT b.id FROM branches AS b
        WHERE b.companyId = uc.companyId AND b.active = 1
          AND NOT EXISTS (
            SELECT scope.id FROM userCompanies AS scope
            WHERE scope.userId = u.id AND scope.companyId = b.companyId
              AND scope.role = 'admin'
              AND (scope.branchId IS NULL OR scope.branchId = b.id)
          )
      )
  `));
  if (rows.some(row => row.companyId !== 1 && row.companyId !== 2))
    throw new Error("Invalid authorization result");
  const companyIds = new Set(rows.map(row => row.companyId));
  return companyIds.size === 2;
}

/** DECIMAL strings only; JS numbers may already have lost precision. */
export function parseDecimalToCents(value: unknown): bigint {
  if (typeof value !== "string") throw new Error("Invalid DECIMAL string");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match || match[0] !== value) throw new Error("Invalid DECIMAL string");
  const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -cents : cents;
}

export function centsToDecimal(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function formatBrazilianReal(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents;
  const whole = String(absolute / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${cents < 0n ? "-" : ""}R$ ${whole},${String(absolute % 100n).padStart(2, "0")}`;
}

/** UTC SQL strings retain milliseconds; no driver-local Date serialization. */
function utcBinding(date: Date): string {
  return date.toISOString().slice(0, 23).replace("T", " ");
}

export function getRevenueMilestonePeriod(now: Date): RevenueMilestonePeriod {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid observation date");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REVENUE_MILESTONE_TIME_ZONE,
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)!.value;
  const localDate = `${part("year")}-${part("month")}-${part("day")}`;
  return {
    year: Number(part("year")),
    observedAtUtc: now.toISOString(),
    observedDateSaoPaulo: localDate,
    salesStartUtc: YEAR_START_UTC,
    salesEndUtcExclusive: YEAR_END_UTC,
    salesObservedThroughUtc: utcBinding(new Date(Math.min(now.getTime(), YEAR_END_INSTANT))),
    adjustmentsStartDate: "2026-01-01",
    adjustmentsThroughDate: localDate < "2026-12-31" ? localDate : "2026-12-31",
  };
}

/** One financial statement: no items, joins, cash flow or other revenue sources. */
export function buildRevenueMilestoneRevenueQuery(period: RevenueMilestonePeriod): SQL {
  return sql`
    SELECT s.companyId AS companyId, 'sales' AS source,
           CAST(COALESCE(SUM(s.finalAmount), 0) AS CHAR) AS amount
    FROM sales AS s
    WHERE s.companyId IN (1, 2)
      AND s.status = 'ACTIVE'
      AND s.saleDate >= ${period.salesStartUtc}
      AND s.saleDate < ${period.salesEndUtcExclusive}
      AND s.saleDate <= ${period.salesObservedThroughUtc}
    GROUP BY s.companyId
    UNION ALL
    SELECT h.companyId AS companyId, 'historical' AS source,
           CAST(COALESCE(SUM(h.amount), 0) AS CHAR) AS amount
    FROM historicalRevenueAdjustments AS h
    WHERE h.companyId IN (1, 2)
      AND h.status = 'APPROVED'
      AND h.adjustmentDate >= ${period.adjustmentsStartDate}
      AND h.adjustmentDate <= ${period.adjustmentsThroughDate}
    GROUP BY h.companyId
  `;
}

function sumRevenue(rows: Row[]) {
  const company = { 1: { sales: 0n, historical: 0n }, 2: { sales: 0n, historical: 0n } };
  const seen = new Set<string>();
  for (const row of rows) {
    if ((row.companyId !== 1 && row.companyId !== 2) || (row.source !== "sales" && row.source !== "historical"))
      throw new Error("Invalid revenue row");
    const key = `${row.companyId}:${row.source}`;
    if (seen.has(key)) throw new Error("Duplicate revenue aggregate");
    seen.add(key);
    company[row.companyId][row.source] = parseDecimalToCents(row.amount);
  }
  const adega = company[1].sales + company[1].historical;
  const aBrasa = company[2].sales + company[2].historical;
  return { company, adega, aBrasa, total: adega + aBrasa };
}

export async function readControl(db: RevenueMilestoneDb): Promise<Row> {
  const rows = rowsFromResult(await db.execute(sql`
    SELECT milestoneKey, year, CAST(targetAmount AS CHAR) AS targetAmount, status,
           CAST(observedTotal AS CHAR) AS observedTotal, breakdownJson, reachedAt
    FROM annualRevenueMilestones WHERE milestoneKey = ${REVENUE_MILESTONE_KEY} LIMIT 2
  `));
  if (rows.length !== 1) throw new Error("Missing or invalid milestone control");
  const row = rows[0];
  if (row.milestoneKey !== REVENUE_MILESTONE_KEY || row.year !== REVENUE_MILESTONE_YEAR ||
      parseDecimalToCents(row.targetAmount) !== TARGET_CENTS || !["ARMED", "REACHED"].includes(String(row.status)))
    throw new Error("Invalid milestone configuration");
  return row;
}

function crossingFromSnapshot(value: unknown): RevenueMilestoneCrossing {
  if (!isRow(value)) throw new Error("Invalid crossing snapshot");
  const fields = ["heading", "reference", "companyName", "channelName", "amountFormatted", "beforeFormatted", "afterFormatted", "attributionNote"] as const;
  for (const field of fields) {
    if (typeof value[field] !== "string" || !value[field] || (value[field] as string).length > 200)
      throw new Error("Invalid crossing snapshot");
  }
  const money = (formatted: unknown) => {
    if (typeof formatted !== "string" || !/^(-?)R\$ (\d{1,3}(?:\.\d{3})*),\d{2}$/.test(formatted))
      throw new Error("Invalid crossing amount");
    return parseDecimalToCents(formatted.replace("R$ ", "").replaceAll(".", "").replace(",", "."));
  };
  const before = money(value.beforeFormatted), after = money(value.afterFormatted), amount = money(value.amountFormatted);
  if (before >= TARGET_CENTS || after < TARGET_CENTS || before + amount !== after)
    throw new Error("Invalid crossing arithmetic");
  for (const field of ["saleDateUtc", "registeredAtUtc"] as const) {
    const text = value[field];
    if (text !== null && (typeof text !== "string" || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString() !== text))
      throw new Error("Invalid crossing date");
  }
  if (value.competenceDate !== null && (typeof value.competenceDate !== "string" || !/^2026-\d{2}-\d{2}$/.test(value.competenceDate)))
    throw new Error("Invalid crossing competence");
  if (!["Venda que completou o marco", "Implantação que completou o marco"].includes(String(value.heading)) ||
      !["Adega Beira Rio", "A Brasa"].includes(String(value.companyName)))
    throw new Error("Invalid crossing identity");
  return Object.fromEntries([...fields, "saleDateUtc", "registeredAtUtc", "competenceDate"].map(field => [field, value[field]])) as unknown as RevenueMilestoneCrossing;
}

function noticeFromControl(row: Row): Omit<RevenueMilestoneNotice, "leaseExpiresAtUtc"> {
  const total = parseDecimalToCents(row.observedTotal);
  if (total < TARGET_CENTS || total > MAX_DECIMAL_18_2_CENTS ||
      typeof row.breakdownJson !== "string" || row.reachedAt == null)
    throw new Error("Invalid milestone snapshot");
  const snapshot: unknown = JSON.parse(row.breakdownJson);
  if (!isRow(snapshot) || snapshot.year !== REVENUE_MILESTONE_YEAR ||
      snapshot.combinedTotal !== centsToDecimal(total) || typeof snapshot.observedAtUtc !== "string")
    throw new Error("Invalid milestone snapshot");
  const date = new Date(snapshot.observedAtUtc);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== snapshot.observedAtUtc ||
      getRevenueMilestonePeriod(date).year !== REVENUE_MILESTONE_YEAR)
    throw new Error("Invalid snapshot observation date");
  return {
    key: REVENUE_MILESTONE_KEY,
    title: "R$ 1 milhão de faturamento em 2026!",
    message: "A Adega e a A Brasa atingiram juntas R$ 1.000.000,00 de faturamento em 2026.",
    totalFormatted: formatBrazilianReal(total),
    observedAtUtc: snapshot.observedAtUtc,
    ...(snapshot.crossing === undefined ? {} : { crossing: crossingFromSnapshot(snapshot.crossing) }),
  };
}

async function readReceipt(db: RevenueMilestoneDb, userId: string): Promise<Row | undefined> {
  const rows = rowsFromResult(await db.execute(sql`
    SELECT claimToken, (acknowledgedAt IS NOT NULL) AS acknowledged,
           DATE_FORMAT(leaseUntil, '%Y-%m-%dT%H:%i:%s.%fZ') AS leaseExpiresAtUtc
    FROM annualRevenueMilestoneReceipts
    WHERE milestoneKey = ${REVENUE_MILESTONE_KEY} AND userId = ${userId} LIMIT 2
  `));
  if (rows.length > 1) throw new Error("Invalid receipt rows");
  const row = rows[0];
  if (row && ((row.claimToken !== null && typeof row.claimToken !== "string") ||
      (row.leaseExpiresAtUtc !== null && typeof row.leaseExpiresAtUtc !== "string") ||
      ![0, 1, false, true].includes(row.acknowledged as number | boolean)))
    throw new Error("Invalid receipt");
  return row;
}

async function authorizedDatabase(deps: RevenueMilestoneDependencies, request: RevenueMilestoneRequest) {
  if (!request.userId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.viewToken))
    throw new Error("Invalid server milestone request");
  const db = await deps.getDb();
  if (!db) throw new Error("Database unavailable");
  return (await deps.authorize(db, request.userId)) === true ? db : null;
}

/** No timers or import-time I/O. CAS stores one snapshot; all administrators receive that snapshot. */
export async function pollRevenueMilestone(
  deps: RevenueMilestoneDependencies,
  request: RevenueMilestoneRequest
): Promise<RevenueMilestonePollResult> {
  const db = await authorizedDatabase(deps, request);
  if (!db) return { notice: null, finished: true };
  const now = (deps.now ?? (() => new Date()))();
  const period = getRevenueMilestonePeriod(now);
  const timestamp = utcBinding(now);
  let control = await readControl(db);
  if (control.status === "ARMED") {
    // A reached 2026 snapshot remains receivable in later years; a new detection does not.
    if (period.year !== REVENUE_MILESTONE_YEAR) return { notice: null, finished: true };
    if (deps.detect) {
      await deps.detect(db, now);
      control = await readControl(db);
      if (control.status !== "REACHED") return { notice: null, finished: false };
    } else {
    const revenue = sumRevenue(rowsFromResult(await db.execute(buildRevenueMilestoneRevenueQuery(period))));
    if (revenue.total < TARGET_CENTS) return { notice: null, finished: false };
    if (revenue.total > MAX_DECIMAL_18_2_CENTS) throw new Error("Milestone total exceeds DECIMAL(18,2)");
    const breakdownJson = JSON.stringify({
      year: REVENUE_MILESTONE_YEAR,
      observedAtUtc: period.observedAtUtc,
      observedDateSaoPaulo: period.observedDateSaoPaulo,
      combinedTotal: centsToDecimal(revenue.total),
      companies: [1, 2].map(id => {
        const companyId = id as 1 | 2;
        const value = revenue.company[companyId];
        return {
          companyId,
          name: companyId === 1 ? "Adega" : "A Brasa",
          sales: centsToDecimal(value.sales), historical: centsToDecimal(value.historical),
          total: centsToDecimal(value.sales + value.historical),
        };
      }),
    });
    affectedRows(await db.execute(sql`
      UPDATE annualRevenueMilestones
      SET status = 'REACHED', observedTotal = ${centsToDecimal(revenue.total)},
          breakdownJson = ${breakdownJson}, reachedAt = ${timestamp}, updatedAt = ${timestamp}
      WHERE milestoneKey = ${REVENUE_MILESTONE_KEY} AND year = ${REVENUE_MILESTONE_YEAR}
        AND targetAmount = ${REVENUE_MILESTONE_TARGET} AND status = 'ARMED'
    `));
    // Even the winning detector returns the authoritative persisted snapshot, never its local candidate.
    control = await readControl(db);
    if (control.status !== "REACHED") throw new Error("Milestone transition not confirmed");
    }
  }
  const notice = noticeFromControl(control);
  affectedRows(await db.execute(sql`
    INSERT IGNORE INTO annualRevenueMilestoneReceipts
      (milestoneKey, userId, createdAt, updatedAt)
    VALUES (${REVENUE_MILESTONE_KEY}, ${request.userId}, ${timestamp}, ${timestamp})
  `));
  const receipt = await readReceipt(db, request.userId);
  if (!receipt) throw new Error("Receipt creation not confirmed");
  if (receipt.acknowledged) return { notice: null, finished: true };
  const leaseUntil = utcBinding(new Date(now.getTime() + REVENUE_MILESTONE_LEASE_SECONDS * 1000));
  affectedRows(await db.execute(sql`
    UPDATE annualRevenueMilestoneReceipts
    SET claimToken = ${request.viewToken}, leaseUntil = ${leaseUntil}, updatedAt = ${timestamp}
    WHERE milestoneKey = ${REVENUE_MILESTONE_KEY} AND userId = ${request.userId}
      AND acknowledgedAt IS NULL
      AND (claimToken = ${request.viewToken} OR leaseUntil IS NULL OR leaseUntil <= ${timestamp})
  `));
  const latest = await readReceipt(db, request.userId);
  if (!latest) throw new Error("Receipt disappeared");
  if (latest.acknowledged) return { notice: null, finished: true };
  if (latest.claimToken !== request.viewToken) return { notice: null, finished: false };
  // DATE_FORMAT returns UTC text independent of mysql2 Date conversion (SQL session is UTC).
  // Normalize MySQL's six fractional digits to the API's ISO UTC millisecond precision.
  if (typeof latest.leaseExpiresAtUtc !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{3})?Z$/.test(latest.leaseExpiresAtUtc))
    throw new Error("Invalid receipt lease");
  const expiry = new Date(latest.leaseExpiresAtUtc);
  if (!Number.isFinite(expiry.getTime())) throw new Error("Invalid receipt lease");
  return { notice: { ...notice, leaseExpiresAtUtc: expiry.toISOString() }, finished: false };
}

/** Same-token acknowledgement is idempotent and does not require a still-valid lease. */
export async function ackRevenueMilestone(
  deps: RevenueMilestoneDependencies,
  request: RevenueMilestoneRequest
): Promise<{ acknowledged: boolean }> {
  const db = await authorizedDatabase(deps, request);
  if (!db) throw new RevenueMilestoneForbiddenError();
  const receipt = await readReceipt(db, request.userId);
  if (!receipt || receipt.claimToken !== request.viewToken) return { acknowledged: false };
  if (receipt.acknowledged) return { acknowledged: true };
  const now = (deps.now ?? (() => new Date()))();
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid acknowledgement date");
  const timestamp = utcBinding(now);
  affectedRows(await db.execute(sql`
    UPDATE annualRevenueMilestoneReceipts
    SET acknowledgedAt = ${timestamp}, updatedAt = ${timestamp}
    WHERE milestoneKey = ${REVENUE_MILESTONE_KEY} AND userId = ${request.userId}
      AND claimToken = ${request.viewToken} AND acknowledgedAt IS NULL
  `));
  const latest = await readReceipt(db, request.userId);
  if (!latest) throw new Error("Receipt disappeared");
  return { acknowledged: latest.claimToken === request.viewToken && Boolean(latest.acknowledged) };
}
