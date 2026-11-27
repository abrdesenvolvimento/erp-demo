import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildRevenueMilestoneAttributionQuery, detectRevenueMilestone, observeRevenueMilestoneSafely } from "./revenueMilestoneDetection";
import { centsToDecimal, formatBrazilianReal, getRevenueMilestonePeriod, parseDecimalToCents, pollRevenueMilestone, ackRevenueMilestone, REVENUE_MILESTONE_KEY } from "./revenueMilestone";

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb: dbMock.getDb }));
const dialect = new MySqlDialect();
const NOW = "2026-11-27T11:00:00.000Z";
const TOKEN = "00000000-0000-4000-8000-000000000001";
type EventRow = { source: "sales" | "historical"; recordId: number; companyId: number; amount: string; saleType: string; deliveryPlatform: string | null; platformOrderId: string | null; saleDateUtc: string | null; competenceDate: string | null; registeredAtUtc: string | null; status: string };
const sale = (patch: Partial<EventRow> = {}): EventRow => ({ source: "sales", recordId: 1, companyId: 1, amount: "999999.99", saleType: "BALCAO", deliveryPlatform: null, platformOrderId: null, saleDateUtc: "2026-01-01T03:00:00.000Z", competenceDate: null, registeredAtUtc: "2026-01-01T03:00:00.000Z", status: "ACTIVE", ...patch });
const crossingSale = (patch: Partial<EventRow> = {}) => sale({ recordId: 2, companyId: 2, amount: "0.01", saleType: "SALAO", saleDateUtc: NOW, registeredAtUtc: NOW, ...patch });
function harness(records: EventRow[] = [sale(), crossingSale()]) {
  let control = { milestoneKey: REVENUE_MILESTONE_KEY, year: 2026, targetAmount: "1000000.00", status: "ARMED", observedTotal: null as string | null, breakdownJson: null as string | null, reachedAt: null as string | null };
  const statements: { sql: string; params: unknown[] }[] = [];
  const receipts = new Map<string, { claimToken: string | null; acknowledged: number; lease: string | null }>();
  const state = { records, writes: 0, attributionOverride: undefined as Record<string, unknown>[] | undefined, precheckOverride: undefined as unknown[] | undefined, eligible: true, clock: NOW };
  function included() {
    return state.records.filter(row => (row.companyId === 1 || row.companyId === 2) && (row.source === "sales" ? row.status === "ACTIVE" && row.saleDateUtc !== null && row.saleDateUtc >= "2026-01-01T03:00:00.000Z" && row.saleDateUtc < "2027-01-01T03:00:00.000Z" && row.saleDateUtc <= state.clock : row.status === "APPROVED" && row.competenceDate !== null && row.competenceDate >= "2026-01-01" && row.competenceDate <= getRevenueMilestonePeriod(new Date(state.clock)).adjustmentsThroughDate));
  }
  function attribution() {
    const records = included().slice().sort((a,b) => String(a.registeredAtUtc ?? "").localeCompare(String(b.registeredAtUtc ?? "")) || (a.source === "historical" ? 0 : 1) - (b.source === "historical" ? 0 : 1) || a.recordId - b.recordId);
    const total = records.reduce((sum,row) => sum + parseDecimalToCents(row.amount), 0n);
    const subtotal = (id: number, source: string) => centsToDecimal(records.filter(row => row.companyId === id && row.source === source).reduce((sum,row) => sum + parseDecimalToCents(row.amount), 0n));
    let running = 0n;
    for (const row of records) {
      const before = running;
      running += parseDecimalToCents(row.amount);
      if (before < 100000000n && running >= 100000000n && total >= 100000000n) return [{ ...row, beforeAmount: centsToDecimal(before), afterAmount: centsToDecimal(running), combinedTotal: centsToDecimal(total), adegaSales: subtotal(1,"sales"), adegaHistorical: subtotal(1,"historical"), aBrasaSales: subtotal(2,"sales"), aBrasaHistorical: subtotal(2,"historical") }];
    }
    return [];
  }
  const execute = vi.fn(async (query: SQL): Promise<unknown> => {
    const compiled = dialect.sqlToQuery(query); const text = compiled.sql.replace(/\s+/g," ").trim(); const p = compiled.params as (string | number)[];
    statements.push(compiled);
    if (text.startsWith("SELECT milestoneKey")) return [[{...control}],[]];
    if (text.startsWith("WITH financialEvents")) return [state.attributionOverride ?? attribution(),[]];
    if (text.includes("UNION ALL")) {
      if (state.precheckOverride) return [state.precheckOverride,[]];
      const aggregates = new Map<string,{companyId:number;source:string;amount:string}>();
      for (const row of included()) { const key = `${row.companyId}:${row.source}`; aggregates.set(key,{companyId:row.companyId,source:row.source,amount:centsToDecimal(parseDecimalToCents(aggregates.get(key)?.amount ?? "0.00") + parseDecimalToCents(row.amount))}); }
      return [[...aggregates.values()],[]];
    }
    if (text.startsWith("UPDATE annualRevenueMilestones")) {
      if (control.status !== "ARMED" || p[4] !== control.milestoneKey || p[5] !== control.year || p[6] !== control.targetAmount) return [{affectedRows:0},[]];
      control = {...control,status:"REACHED",observedTotal:String(p[0]),breakdownJson:String(p[1]),reachedAt:String(p[2])}; state.writes++; return [{affectedRows:1},[]];
    }
    if (text.startsWith("INSERT IGNORE INTO annualRevenueMilestoneReceipts")) {
      const key = String(p[1]); if (receipts.has(key)) return [{affectedRows:0},[]]; receipts.set(key,{claimToken:null,acknowledged:0,lease:null}); return [{affectedRows:1},[]];
    }
    if (text.startsWith("SELECT claimToken")) { const row=receipts.get(String(p[1])); return [row?[{claimToken:row.claimToken,acknowledged:row.acknowledged,leaseExpiresAtUtc:row.lease}]:[],[]]; }
    if (text.includes("SET claimToken")) { const row=receipts.get(String(p[4])); if (!row || row.acknowledged || (row.claimToken !== p[5] && row.lease && row.lease > String(p[6]).replace(" ","T")+"Z")) return [{affectedRows:0},[]]; row.claimToken=String(p[0]); row.lease=String(p[1]).replace(" ","T")+"Z"; return [{affectedRows:1},[]]; }
    if (text.includes("SET acknowledgedAt")) { const row=receipts.get(String(p[3])); if(!row || row.claimToken !== p[4] || row.acknowledged) return [{affectedRows:0},[]]; row.acknowledged=1; return [{affectedRows:1},[]]; }
    throw new Error(`Unexpected SQL: ${text}`);
  });
  const db={execute};
  return { db,state,statements,receipts,control:()=>control,snapshot:()=>JSON.parse(control.breakdownJson!),attribution };
}
beforeEach(()=>{ dbMock.getDb.mockReset(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("detecção nativa sem administrador conectado",()=>{
  it("registra venda e números exatos, sem recibos e sem rede externa",async()=>{
    const h=harness(); expect(await detectRevenueMilestone(h.db,new Date(NOW),{kind:"SALON_CLOSED",saleId:2})).toBe(true);
    expect(h.state.writes).toBe(1);expect(h.receipts.size).toBe(0);expect(h.control().observedTotal).toBe("1000000.00");
    const snapshot=h.snapshot();expect(snapshot.version).toBe(2);expect(snapshot.crossing.reference).toBe("Venda #2");expect(snapshot.crossing.companyName).toBe("A Brasa");expect(snapshot.crossing.channelName).toBe("Salão");expect(snapshot.crossing.beforeFormatted).toBe("R$ 999.999,99");expect(snapshot.crossing.afterFormatted).toBe("R$ 1.000.000,00");expect(snapshot.event).toEqual({kind:"SALON_CLOSED",saleId:2});
    expect(h.statements.filter(q=>/^\s*(INSERT|UPDATE|DELETE)/.test(q.sql)).map(q=>q.sql)).toHaveLength(1);
  });
  it.each(["0.01","18.55","5000.00"])("exatidão acima do marco com venda de %s",async amount=>{
    const h=harness([sale(),crossingSale({amount})]);await detectRevenueMilestone(h.db,new Date(NOW));
    const expected=parseDecimalToCents("999999.99")+parseDecimalToCents(amount);expect(h.control().observedTotal).toBe(centsToDecimal(expected));expect(h.snapshot().crossing.afterFormatted).toBe(formatBrazilianReal(expected));
  });
  it("abaixo do marco não escreve e não executa window query",async()=>{
    const h=harness([sale()]);expect(await detectRevenueMilestone(h.db,new Date(NOW))).toBe(false);expect(h.state.writes).toBe(0);expect(h.statements.some(q=>q.sql.includes("WITH financialEvents"))).toBe(false);
  });
  it("snapshot alcançado não recalcula, não troca venda nem rearma após cancelamento",async()=>{
    const h=harness();await detectRevenueMilestone(h.db,new Date(NOW));const original=h.control().breakdownJson;h.state.records.length=0;h.statements.length=0;
    expect(await detectRevenueMilestone(h.db,new Date(NOW))).toBe(false);expect(h.control().breakdownJson).toBe(original);expect(h.state.writes).toBe(1);expect(h.statements).toHaveLength(1);
  });
  it.each(["2026-01-01T02:59:59.999Z","2027-01-01T03:00:00.000Z"])("não detecta fora de 2026 local: %s",async now=>{
    const h=harness();expect(await detectRevenueMilestone(h.db,new Date(now))).toBe(false);expect(h.statements).toHaveLength(1);expect(h.state.writes).toBe(0);
  });
  it("CAS concorrente escolhe uma única fotografia durável",async()=>{
    const h=harness();const results=await Promise.all(Array.from({length:8},()=>detectRevenueMilestone(h.db,new Date(NOW),{kind:"SALE_CREATED",saleId:200})));
    expect(results.filter(Boolean)).toHaveLength(1);expect(h.state.writes).toBe(1);expect(h.snapshot().crossing.reference).toBe("Venda #2");
  });
  it.each([{status:"CANCELLED"},{companyId:3},{saleDateUtc:"2026-11-27T11:00:01.000Z"},{saleDateUtc:"2025-12-31T23:59:59.000Z"},{saleDateUtc:"2027-01-01T03:00:00.000Z"}])("não inclui venda cancelada, futura, fora do ano ou empresa 3: %s",async patch=>{
    const h=harness([sale(),crossingSale(patch)]);expect(await detectRevenueMilestone(h.db,new Date(NOW))).toBe(false);expect(h.state.writes).toBe(0);
  });
  it("importação antiga ordena registro no ERP, não competência antiga nem ID do evento",async()=>{
    const h=harness([sale(),crossingSale({saleDateUtc:"2026-08-24T20:00:00.000Z",registeredAtUtc:NOW,saleType:"DELIVERY",deliveryPlatform:"IFOOD",platformOrderId:"0203"}),crossingSale({recordId:3,amount:"10.00",registeredAtUtc:"2026-11-27T11:00:01.000Z"})]);
    await detectRevenueMilestone(h.db,new Date(NOW),{kind:"IFOOD_IMPORTED",saleId:3});const crossing=h.snapshot().crossing;
    expect(crossing.reference).toBe("Pedido 0203 · Venda #2");expect(crossing.saleDateUtc).toBe("2026-08-24T20:00:00.000Z");expect(crossing.registeredAtUtc).toBe(NOW);expect(h.snapshot().observedAtUtc).toBe(NOW);expect(crossing.attributionNote).toBe("Apurado pela ordem de registro no ERP.");
  });
  it("empate de registro entre empresas é determinístico por ID",async()=>{
    const h=harness([sale(),crossingSale({recordId:4,companyId:1}),crossingSale({recordId:3,companyId:2})]);await detectRevenueMilestone(h.db,new Date(NOW));expect(h.snapshot().crossing.reference).toBe("Venda #3");
  });
  it("implantação que cruza limite é identificada honestamente e empate histórico vem primeiro",async()=>{
    const historical=sale({source:"historical",recordId:5,companyId:2,amount:"0.01",saleDateUtc:null,competenceDate:"2026-08-24",registeredAtUtc:NOW,status:"APPROVED"});
    const h=harness([sale(),crossingSale(),historical]);await detectRevenueMilestone(h.db,new Date(NOW),{kind:"HISTORICAL_APPROVED"});expect(h.snapshot().crossing.heading).toBe("Implantação que completou o marco");expect(h.snapshot().crossing.reference).toBe("Implantação #5");expect(h.snapshot().crossing.saleDateUtc).toBeNull();expect(h.snapshot().crossing.competenceDate).toBe("2026-08-24");
  });
  it.each(["DRAFT","CANCELLED"])("histórico %s não completa marco",async status=>{
    const h=harness([sale(),sale({source:"historical",amount:"0.01",saleDateUtc:null,competenceDate:"2026-08-24",registeredAtUtc:NOW,status})]);expect(await detectRevenueMilestone(h.db,new Date(NOW))).toBe(false);
  });
  it.each(["2025-12-31","2026-11-28"])("histórico com competência inválida %s não participa",async competenceDate=>{
    const h=harness([sale(),sale({source:"historical",amount:"0.01",saleDateUtc:null,competenceDate,registeredAtUtc:NOW,status:"APPROVED"})]);expect(await detectRevenueMilestone(h.db,new Date(NOW))).toBe(false);
  });
  it.each(["IFOOD","99FOOD",null])("plataforma é armazenada, nunca adivinhada pelo pedido: %s",async deliveryPlatform=>{
    const h=harness([sale(),crossingSale({saleType:"DELIVERY",deliveryPlatform,platformOrderId:"0203"})]);await detectRevenueMilestone(h.db,new Date(NOW));expect(h.snapshot().crossing.channelName).toBe(deliveryPlatform==="IFOOD"?"Delivery · iFood":deliveryPlatform==="99FOOD"?"Delivery · 99Food":"Delivery");
  });
  it("mudança entre pré-checagem e consulta consistente não mistura totais",async()=>{
    const h=harness([sale(),crossingSale({amount:"18.55"})]);h.state.precheckOverride=[{companyId:1,source:"sales",amount:"1009999.99"}];await detectRevenueMilestone(h.db,new Date(NOW));expect(h.control().observedTotal).toBe(centsToDecimal(parseDecimalToCents("999999.99")+parseDecimalToCents("18.55")));
  });
  it("cancelamento entre pré-checagem e leitura consistente não grava marco",async()=>{
    const h=harness();h.state.attributionOverride=[];expect(await detectRevenueMilestone(h.db,new Date(NOW))).toBe(false);expect(h.state.writes).toBe(0);
  });
  it.each([{amount:1},{companyId:3},{recordId:0},{beforeAmount:"1000000.00"},{afterAmount:"999999.99"},{combinedTotal:"999999.99"},{adegaSales:"0.00"},{saleDateUtc:"2026-02-30T00:00:00.000Z"},{deliveryPlatform:"x\n"},{source:"unknown"}])("recusa snapshot inconsistente sem escrever: %s",async patch=>{
    const h=harness();h.state.attributionOverride=[{...h.attribution()[0],...patch}];await expect(detectRevenueMilestone(h.db,new Date(NOW))).rejects.toThrow();expect(h.state.writes).toBe(0);
  });
  it("snapshot fica pendente para admin que só entra em 2027 e confirma individualmente",async()=>{
    const h=harness();await detectRevenueMilestone(h.db,new Date(NOW));expect(h.receipts.size).toBe(0);h.state.clock="2027-01-02T11:00:00.000Z";
    const detect=vi.fn((db,now)=>detectRevenueMilestone(db,now));const deps={getDb:async()=>h.db,authorize:async()=>h.state.eligible,now:()=>new Date(h.state.clock),detect};
    const request={userId:"gabriel",viewToken:TOKEN};const first=await pollRevenueMilestone(deps,request);expect(first.notice?.crossing?.reference).toBe("Venda #2");expect(detect).not.toHaveBeenCalled();
    expect(await ackRevenueMilestone(deps,request)).toEqual({acknowledged:true});expect((await pollRevenueMilestone(deps,request)).finished).toBe(true);
    const other=await pollRevenueMilestone(deps,{userId:"ricardo",viewToken:TOKEN});expect(other.notice?.crossing?.reference).toBe("Venda #2");
  });
  it("poll recupera evento perdido com detector nativo, autorizado antes do financeiro",async()=>{
    const h=harness();const authorize=vi.fn(async()=>true);const result=await pollRevenueMilestone({getDb:async()=>h.db,authorize,now:()=>new Date(NOW),detect:detectRevenueMilestone},{userId:"gabriel",viewToken:TOKEN});
    expect(authorize).toHaveBeenCalledOnce();expect(result.notice?.crossing?.reference).toBe("Venda #2");expect(h.state.writes).toBe(1);
  });
  it("usuário sem escopo não aciona recuperação nem vê snapshot financeiro",async()=>{
    const h=harness();const detector=vi.fn();const result=await pollRevenueMilestone({getDb:async()=>h.db,authorize:async()=>false,now:()=>new Date(NOW),detect:detector},{userId:"operador",viewToken:TOKEN});expect(result).toEqual({notice:null,finished:true});expect(detector).not.toHaveBeenCalled();expect(h.statements).toHaveLength(0);
  });
  it("wrapper não falha venda por indisponibilidade do banco ou do log",async()=>{
    dbMock.getDb.mockRejectedValueOnce(new Error("credentials-secret"));const warn=vi.spyOn(console,"warn").mockImplementation(()=>{throw new Error("logger-off");});await expect(observeRevenueMilestoneSafely({kind:"SALE_CREATED",saleId:2})).resolves.toBe(false);expect(warn.mock.calls.flat().join(" ")).not.toContain("credentials-secret");
    dbMock.getDb.mockResolvedValueOnce(null);await expect(observeRevenueMilestoneSafely({kind:"SALE_CREATED",saleId:2})).resolves.toBe(false);
  });
  it("wrapper pós-conclusão executa o detector sem consulta do admin",async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date(NOW));const h=harness();dbMock.getDb.mockResolvedValue(h.db);expect(await observeRevenueMilestoneSafely({kind:"SALE_CREATED",saleId:2})).toBe(true);expect(h.receipts.size).toBe(0);
  });
});

describe("contrato SQL e pontos nativos de conclusão",()=>{
  it("window query é consistente, limitada e sem multiplicação por itens ou nome de cliente",()=>{
    const q=dialect.sqlToQuery(buildRevenueMilestoneAttributionQuery(getRevenueMilestonePeriod(new Date(NOW))));const text=q.sql.replace(/\s+/g," ");
    for(const fragment of ["WITH financialEvents", "SUM(amount) OVER () AS combinedTotal", "ORDER BY registeredAt ASC, sourceOrder ASC, recordId ASC", "ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING", "COALESCE(h.approvedAt, h.createdAt)", "s.finalAmount AS amount", "h.amount AS amount", "s.companyId IN (1, 2)", "h.companyId IN (1, 2)", "s.status = 'ACTIVE'", "h.status = 'APPROVED'", "s.saleDate <= ?", "h.adjustmentDate <= ?", "CAST(beforeAmount AS CHAR)", "LIMIT 1"])expect(text).toContain(fragment);
    expect(q.params).toEqual(["2026-01-01 03:00:00.000","2027-01-01 03:00:00.000","2026-11-27 11:00:00.000","2026-01-01","2026-11-27","1000000.00","1000000.00","1000000.00"]);
    expect(text).not.toMatch(/saleItems|JOIN|partners|SUM\(s.subtotal\)|NOW\(|YEAR\(/);expect(text).not.toContain("ORDER BY saleDateUtc");
  });
  it("venda, salão, pedido importado e aprovação chamam depois do último passo de sucesso",()=>{
    const router=readFileSync(resolve(import.meta.dirname,"routers.ts"),"utf8");const salon=readFileSync(resolve(import.meta.dirname,"routers/salon.ts"),"utf8");const ifood=readFileSync(resolve(import.meta.dirname,"routers/ifoodImport.ts"),"utf8");const history=readFileSync(resolve(import.meta.dirname,"routers/historicalRevenueAdjustments.ts"),"utf8");
    expect(router).toMatch(/observeRevenueMilestoneSafely\(\{ kind: 'SALE_CREATED', saleId: id \}\);\s*return \{ id, success: true \}/);expect(router).toMatch(/observeRevenueMilestoneSafely\(\{ kind: 'SALE_UPDATED', saleId \}\);\s*return \{ success: true, newTotal: finalAmount \}/);
    expect(salon).toMatch(/\.where\(eq\(salonTables.id, order.tableId\)\);\s*if.*observeRevenueMilestoneSafely\(\{ kind: "SALON_CLOSED", saleId \}\);\s*return \{ success: true, saleId, totalAmount \}/);
    const marker=ifood.indexOf("// Registrar pedido importado");expect(marker).toBeGreaterThan(0);expect(ifood.indexOf('kind: "IFOOD_IMPORTED"',marker)).toBeGreaterThan(ifood.indexOf("importedCount++;",marker));expect(history).toMatch(/const result = await db.approveHistoricalRevenueAdjustments[^;]+;\s*if.*observeRevenueMilestoneSafely\(\{ kind: "HISTORICAL_APPROVED" \}\);\s*return result;/);
  });
});
