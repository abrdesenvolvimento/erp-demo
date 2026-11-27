import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { authorizeRevenueMilestoneAdministrator, buildRevenueMilestoneRevenueQuery, getRevenueMilestonePeriod, parseDecimalToCents, centsToDecimal, REVENUE_MILESTONE_KEY } from "../server/revenueMilestone";
// SOMENTE SELECT: nunca invoca poll/ack, não altera alcance/recibos nem dados financeiros.
async function main() {
  const db = await getDb();
  if (!db) throw new Error("Banco indisponível");
  const now = new Date();
  const [rows] = await db.execute(buildRevenueMilestoneRevenueQuery(getRevenueMilestonePeriod(now)));
  const revenue = rows as unknown as { companyId: number; source: string; amount: string }[];
  const total = revenue.reduce((sum, row) => sum + parseDecimalToCents(row.amount), 0n);
  const [control] = await db.execute(sql`SELECT milestoneKey, status, CAST(targetAmount AS CHAR) AS targetAmount, observedTotal, reachedAt FROM annualRevenueMilestones WHERE milestoneKey=${REVENUE_MILESTONE_KEY}`);
  const [receipts] = await db.execute(sql`SELECT COUNT(*) AS count FROM annualRevenueMilestoneReceipts`);
  const [clock] = await db.execute(sql`SELECT @@session.time_zone AS sessionTimezone, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), CURRENT_TIMESTAMP()) AS utcOffsetSeconds`);
  const [admins] = await db.execute(sql`SELECT id, name FROM users WHERE role='admin' AND blocked=0`);
  const eligible = [];
  for (const user of admins as unknown as {id:string;name:string}[]) {
    if (await authorizeRevenueMilestoneAdministrator(db, user.id)) eligible.push(user.name);
  }
  console.log(JSON.stringify({readOnly:true,observedAtUtc:now.toISOString(),revenue,total:centsToDecimal(total),remaining:centsToDecimal(100000000n-total),control,receipts,clock,eligible},null,2));
}
main().then(()=>process.exit(0)).catch(()=>{console.error("Conferência somente leitura falhou; verificar conexão/schema sem alterar dados.");process.exit(1);});
