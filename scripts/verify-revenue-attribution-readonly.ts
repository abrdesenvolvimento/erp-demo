import mysql from "mysql2/promise";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { buildRevenueMilestoneAttributionQuery } from "../server/revenueMilestoneDetection";
import { getRevenueMilestonePeriod, REVENUE_MILESTONE_KEY } from "../server/revenueMilestone";

// SOMENTE SELECT. Não importa/calla observe, detect, poll ou ack; não altera valores financeiros.
async function main() {
  const connection = await mysql.createConnection(process.env.DATABASE_URL!);
  try {
    const now = new Date();
    const compiled = new MySqlDialect().sqlToQuery(buildRevenueMilestoneAttributionQuery(getRevenueMilestonePeriod(now)));
    if (!/^\s*WITH financialEvents/.test(compiled.sql) || /\b(UPDATE|INSERT|DELETE|ALTER|CREATE)\b/i.test(compiled.sql)) throw new Error("Consulta não autorizada");
    const [actual] = await connection.execute(compiled.sql, compiled.params);
    // Apenas validar tipos e formato de retorno de UMA linha: alvo menor na consulta diagnóstica.
    // Isto não é marco real nem é armazenado: o controle permanece com alvo R$1 milhão.
    const sampleParameters = compiled.params.map(value => value === "1000000.00" ? "998000.00" : value);
    const [sample] = await connection.execute(compiled.sql, sampleParameters);
    const rows = sample as Record<string, unknown>[];
    const example = rows[0];
    const [control] = await connection.execute("SELECT status, observedTotal, reachedAt FROM annualRevenueMilestones WHERE milestoneKey = ?", [REVENUE_MILESTONE_KEY]);
    const [receipts] = await connection.execute("SELECT COUNT(*) AS count FROM annualRevenueMilestoneReceipts");
    console.log(JSON.stringify({ readOnly: true, observedAtUtc: now.toISOString(), actualMilestoneRows: (actual as unknown[]).length, diagnosticTargetOnly: "998000.00", sampleCount: rows.length, types: example ? Object.fromEntries(["recordId", "companyId", "amount", "beforeAmount", "afterAmount", "combinedTotal", "saleDateUtc", "registeredAtUtc"].map(key => [key, typeof example[key]])) : null, validUtcFormat: example ? [example.saleDateUtc, example.registeredAtUtc].every(value => value === null || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value))) : null, control, receipts }, null, 2));
  } finally { await connection.end(); }
}
main().catch(() => { console.error("Verificação somente leitura da atribuição falhou; nenhum marco foi alterado."); process.exitCode = 1; });
