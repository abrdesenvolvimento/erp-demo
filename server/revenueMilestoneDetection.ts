import { sql, type SQL } from "drizzle-orm";
import {
  REVENUE_MILESTONE_KEY,
  REVENUE_MILESTONE_TARGET,
  REVENUE_MILESTONE_YEAR,
  affectedRows,
  buildRevenueMilestoneRevenueQuery,
  centsToDecimal,
  formatBrazilianReal,
  getRevenueMilestonePeriod,
  parseDecimalToCents,
  readControl,
  rowsFromResult,
  type RevenueMilestoneDb,
  type RevenueMilestonePeriod,
} from "./revenueMilestone";

export type RevenueMilestoneEvent = {
  kind: "SALE_CREATED" | "SALON_CLOSED" | "IFOOD_IMPORTED" | "SALE_UPDATED" | "HISTORICAL_APPROVED" | "RECOVERY";
  saleId?: number;
};

const TARGET_CENTS = 100000000n;
const MAX_DECIMAL_18_2_CENTS = 999999999999999999n;
const EVENT_KINDS = new Set<RevenueMilestoneEvent["kind"]>([
  "SALE_CREATED", "SALON_CLOSED", "IFOOD_IMPORTED", "SALE_UPDATED", "HISTORICAL_APPROVED", "RECOVERY",
]);
type Row = Record<string, unknown>;
type Source = "sales" | "historical";
type CompanyId = 1 | 2;

/**
 * A single statement supplies both attribution and all final totals from the same
 * financial set. Competence dates only filter/display; registration determines
 * the first crossing. This is ERP registration order, not a transaction timestamp
 * claim, and the triggering event's saleId never selects the attributed record.
 * The connection uses UTC, as does the base revenue query.
 */
export function buildRevenueMilestoneAttributionQuery(period: RevenueMilestonePeriod): SQL {
  return sql`
    WITH financialEvents AS (
      SELECT 'sales' AS source, 1 AS sourceOrder, s.id AS recordId,
             s.companyId AS companyId, s.finalAmount AS amount,
             s.saleType AS saleType, s.deliveryPlatform AS deliveryPlatform,
             s.platformOrderId AS platformOrderId,
             DATE_FORMAT(s.saleDate, '%Y-%m-%dT%H:%i:%s.%fZ') AS saleDateUtc,
             NULL AS competenceDate, s.createdAt AS registeredAt
      FROM sales AS s
      WHERE s.companyId IN (1, 2)
        AND s.status = 'ACTIVE'
        AND s.saleDate >= ${period.salesStartUtc}
        AND s.saleDate < ${period.salesEndUtcExclusive}
        AND s.saleDate <= ${period.salesObservedThroughUtc}
      UNION ALL
      SELECT 'historical' AS source, 0 AS sourceOrder, h.id AS recordId,
             h.companyId AS companyId, h.amount AS amount,
             h.channel AS saleType, NULL AS deliveryPlatform,
             NULL AS platformOrderId, NULL AS saleDateUtc,
             DATE_FORMAT(h.adjustmentDate, '%Y-%m-%d') AS competenceDate,
             COALESCE(h.approvedAt, h.createdAt) AS registeredAt
      FROM historicalRevenueAdjustments AS h
      WHERE h.companyId IN (1, 2)
        AND h.status = 'APPROVED'
        AND h.adjustmentDate >= ${period.adjustmentsStartDate}
        AND h.adjustmentDate <= ${period.adjustmentsThroughDate}
    ), runningRevenue AS (
      SELECT financialEvents.*,
             COALESCE(SUM(amount) OVER (
               ORDER BY registeredAt ASC, sourceOrder ASC, recordId ASC
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ), 0) AS beforeAmount,
             SUM(amount) OVER (
               ORDER BY registeredAt ASC, sourceOrder ASC, recordId ASC
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
             ) AS afterAmount,
             SUM(amount) OVER () AS combinedTotal,
             SUM(CASE WHEN companyId = 1 AND source = 'sales' THEN amount ELSE 0 END) OVER () AS adegaSales,
             SUM(CASE WHEN companyId = 1 AND source = 'historical' THEN amount ELSE 0 END) OVER () AS adegaHistorical,
             SUM(CASE WHEN companyId = 2 AND source = 'sales' THEN amount ELSE 0 END) OVER () AS aBrasaSales,
             SUM(CASE WHEN companyId = 2 AND source = 'historical' THEN amount ELSE 0 END) OVER () AS aBrasaHistorical
      FROM financialEvents
    )
    SELECT source, recordId, companyId, CAST(amount AS CHAR) AS amount,
           saleType, deliveryPlatform, platformOrderId, saleDateUtc, competenceDate,
           DATE_FORMAT(registeredAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS registeredAtUtc,
           CAST(beforeAmount AS CHAR) AS beforeAmount,
           CAST(afterAmount AS CHAR) AS afterAmount,
           CAST(combinedTotal AS CHAR) AS combinedTotal,
           CAST(adegaSales AS CHAR) AS adegaSales,
           CAST(adegaHistorical AS CHAR) AS adegaHistorical,
           CAST(aBrasaSales AS CHAR) AS aBrasaSales,
           CAST(aBrasaHistorical AS CHAR) AS aBrasaHistorical
    FROM runningRevenue
    WHERE beforeAmount < ${REVENUE_MILESTONE_TARGET}
      AND afterAmount >= ${REVENUE_MILESTONE_TARGET}
      AND combinedTotal >= ${REVENUE_MILESTONE_TARGET}
    ORDER BY registeredAt ASC, sourceOrder ASC, recordId ASC
    LIMIT 1
  `;
}

function decimal(value: unknown): bigint {
  const cents = parseDecimalToCents(value);
  if (cents > MAX_DECIMAL_18_2_CENTS || cents < -MAX_DECIMAL_18_2_CENTS)
    throw new Error("Milestone amount exceeds DECIMAL(18,2)");
  return cents;
}

function validSource(value: unknown): Source {
  if (value !== "sales" && value !== "historical") throw new Error("Invalid milestone source");
  return value;
}

function validCompany(value: unknown): CompanyId {
  if (value !== 1 && value !== 2) throw new Error("Invalid milestone company");
  return value;
}

/** Cheap precheck only: its totals must never become the persisted snapshot. */
function precheckTotal(rows: Row[]): bigint {
  const seen = new Set<string>();
  let total = 0n;
  for (const row of rows) {
    const key = `${validCompany(row.companyId)}:${validSource(row.source)}`;
    if (seen.has(key)) throw new Error("Duplicate milestone aggregate");
    seen.add(key);
    total += decimal(row.amount);
  }
  if (total > MAX_DECIMAL_18_2_CENTS || total < -MAX_DECIMAL_18_2_CENTS)
    throw new Error("Milestone total exceeds DECIMAL(18,2)");
  return total;
}

function utcText(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{3})?Z$/.test(value))
    throw new Error("Invalid milestone UTC date");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.slice(0, 23) + "Z")
    throw new Error("Invalid milestone UTC date");
  return date.toISOString();
}

function competenceText(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error("Invalid milestone competence date");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new Error("Invalid milestone competence date");
  return value;
}

function optionalStoredText(value: unknown, maxLength: number): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error("Invalid milestone stored metadata");
  return value;
}

function channelName(saleType: unknown, platform: string | null): string {
  switch (saleType) {
    case "BALCAO": return "Balcão";
    case "A_PRAZO": return "A prazo";
    case "SALAO": return "Salão";
    case "DELIVERY":
      // Only explicitly stored provenance: no order UUID or channel inference.
      return platform === "IFOOD" ? "Delivery · iFood" : platform === "99FOOD" ? "Delivery · 99Food" : "Delivery";
    default: throw new Error("Invalid milestone sale type");
  }
}

function eventMetadata(event: RevenueMilestoneEvent | undefined): RevenueMilestoneEvent | undefined {
  if (!event || !EVENT_KINDS.has(event.kind)) return undefined;
  return {
    kind: event.kind,
    ...(Number.isSafeInteger(event.saleId) && event.saleId! > 0 ? { saleId: event.saleId } : {}),
  };
}

function snapshotFromAttribution(row: Row, period: RevenueMilestonePeriod, event?: RevenueMilestoneEvent) {
  const source = validSource(row.source);
  const companyId = validCompany(row.companyId);
  if (!Number.isSafeInteger(row.recordId) || (row.recordId as number) <= 0)
    throw new Error("Invalid milestone record ID");
  const amount = decimal(row.amount);
  const before = decimal(row.beforeAmount);
  const after = decimal(row.afterAmount);
  const total = decimal(row.combinedTotal);
  if (before >= TARGET_CENTS || after < TARGET_CENTS || before + amount !== after || total < TARGET_CENTS)
    throw new Error("Invalid milestone crossing totals");
  const company = {
    1: { sales: decimal(row.adegaSales), historical: decimal(row.adegaHistorical) },
    2: { sales: decimal(row.aBrasaSales), historical: decimal(row.aBrasaHistorical) },
  };
  const companies = ([1, 2] as const).map(id => {
    const value = company[id];
    const companyTotal = value.sales + value.historical;
    if (companyTotal > MAX_DECIMAL_18_2_CENTS || companyTotal < -MAX_DECIMAL_18_2_CENTS)
      throw new Error("Milestone company total exceeds DECIMAL(18,2)");
    return {
      companyId: id,
      name: id === 1 ? "Adega Beira Rio" : "A Brasa",
      sales: centsToDecimal(value.sales), historical: centsToDecimal(value.historical),
      total: centsToDecimal(companyTotal),
    };
  });
  if (company[1].sales + company[1].historical + company[2].sales + company[2].historical !== total)
    throw new Error("Inconsistent milestone breakdown");
  const platform = optionalStoredText(row.deliveryPlatform, 32);
  const orderId = optionalStoredText(row.platformOrderId, 100);
  const saleDateUtc = utcText(row.saleDateUtc);
  const competenceDate = competenceText(row.competenceDate);
  const registeredAtUtc = utcText(row.registeredAtUtc);
  // Validate the stored enum even when historical attribution uses its honest label.
  const saleChannel = channelName(row.saleType, platform);
  if (source === "sales") {
    if (!saleDateUtc || competenceDate !== null ||
        saleDateUtc < period.salesStartUtc.replace(" ", "T") + "Z" ||
        saleDateUtc >= period.salesEndUtcExclusive.replace(" ", "T") + "Z" ||
        saleDateUtc > period.observedAtUtc)
      throw new Error("Invalid milestone sale competence");
  } else if (saleDateUtc !== null || !competenceDate || platform !== null || orderId !== null ||
             competenceDate < period.adjustmentsStartDate || competenceDate > period.adjustmentsThroughDate) {
    throw new Error("Invalid milestone historical competence");
  }
  const eventValue = eventMetadata(event);
  return {
    version: 2,
    year: REVENUE_MILESTONE_YEAR,
    observedAtUtc: period.observedAtUtc,
    observedDateSaoPaulo: period.observedDateSaoPaulo,
    combinedTotal: centsToDecimal(total),
    companies,
    ...(eventValue ? { event: eventValue } : {}),
    crossing: {
      heading: source === "sales" ? "Venda que completou o marco" : "Implantação que completou o marco",
      reference: source === "historical" ? `Implantação #${row.recordId}` :
        orderId ? `Pedido ${orderId} · Venda #${row.recordId}` : `Venda #${row.recordId}`,
      companyName: companyId === 1 ? "Adega Beira Rio" : "A Brasa",
      channelName: source === "historical" ? "Implantação de faturamento" : saleChannel,
      amountFormatted: formatBrazilianReal(amount),
      saleDateUtc, competenceDate, registeredAtUtc,
      beforeFormatted: formatBrazilianReal(before), afterFormatted: formatBrazilianReal(after),
      attributionNote: "Apurado pela ordem de registro no ERP.",
    },
  };
}

/** Returns true only to the CAS winner; no administrator, receipt, or external I/O. */
export async function detectRevenueMilestone(
  db: RevenueMilestoneDb,
  now: Date,
  event?: RevenueMilestoneEvent
): Promise<boolean> {
  const control = await readControl(db);
  if (control.status === "REACHED") return false;
  const period = getRevenueMilestonePeriod(now);
  if (period.year !== REVENUE_MILESTONE_YEAR) return false;
  if (precheckTotal(rowsFromResult(await db.execute(buildRevenueMilestoneRevenueQuery(period)))) < TARGET_CENTS)
    return false;
  const rows = rowsFromResult(await db.execute(buildRevenueMilestoneAttributionQuery(period)));
  if (rows.length > 1) throw new Error("Invalid milestone attribution rows");
  // Cancellation/negative revenue between the precheck and this consistent read
  // can remove the crossing or put the final total below target. Never write then.
  if (rows.length === 0) return false;
  const snapshot = snapshotFromAttribution(rows[0], period, event);
  const timestamp = period.observedAtUtc.slice(0, 23).replace("T", " ");
  return affectedRows(await db.execute(sql`
    UPDATE annualRevenueMilestones
    SET status = 'REACHED', observedTotal = ${snapshot.combinedTotal},
        breakdownJson = ${JSON.stringify(snapshot)}, reachedAt = ${timestamp}, updatedAt = ${timestamp}
    WHERE milestoneKey = ${REVENUE_MILESTONE_KEY} AND year = ${REVENUE_MILESTONE_YEAR}
      AND targetAmount = ${REVENUE_MILESTONE_TARGET} AND status = 'ARMED'
  `)) === 1;
}

/** Post-operation best effort: no import-time DB load and no sensitive error data. */
export async function observeRevenueMilestoneSafely(event: RevenueMilestoneEvent): Promise<boolean> {
  try {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return false;
    return await detectRevenueMilestone(db, new Date(), event);
  } catch {
    // Even an unavailable logger must not turn an already successful operation into failure.
    try { console.warn("Não foi possível observar o marco anual de faturamento."); } catch { /* best effort */ }
    return false;
  }
}
