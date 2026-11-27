import { describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import {
  REVENUE_MILESTONE_KEY,
  REVENUE_MILESTONE_TARGET,
  ackRevenueMilestone,
  authorizeRevenueMilestoneAdministrator,
  buildRevenueMilestoneRevenueQuery,
  centsToDecimal,
  formatBrazilianReal,
  getRevenueMilestonePeriod,
  parseDecimalToCents,
  pollRevenueMilestone,
  RevenueMilestoneForbiddenError,
  type RevenueMilestoneDependencies,
} from "./revenueMilestone";

const dialect = new MySqlDialect();
const NOW = "2026-11-25T11:23:20.123Z";
const TOKEN = "00000000-0000-4000-8000-000000000001";
const OTHER_TOKEN = "00000000-0000-4000-8000-000000000002";
const USER = "admin-one";
const request = (viewToken = TOKEN, userId = USER) => ({ userId, viewToken });
const compile = (statement: SQL) => dialect.sqlToQuery(statement);
type RevenueRow = { companyId: number; source: string; amount: unknown };
type Control = {
  milestoneKey: string;
  year: number;
  targetAmount: unknown;
  status: string;
  observedTotal: string | null;
  breakdownJson: string | null;
  reachedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
type Receipt = {
  claimToken: string | null;
  leaseUntil: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Stateful adapter executes the compiled parameterized SQL predicates atomically. No real I/O. */
function harness(options: {
  revenue?: RevenueRow[];
  now?: string;
  revenueBarrier?: () => Promise<void>;
  directRows?: boolean;
  beforeAck?: () => void;
} = {}) {
  const state: { control: Control | undefined; now: string; eligible: boolean; transitions: number } = {
    control: {
      milestoneKey: REVENUE_MILESTONE_KEY, year: 2026,
      targetAmount: REVENUE_MILESTONE_TARGET, status: "ARMED",
      observedTotal: null, breakdownJson: null, reachedAt: null,
      createdAt: "2026-01-01 03:00:00.000", updatedAt: "2026-01-01 03:00:00.000",
    },
    now: options.now ?? NOW, eligible: true, transitions: 0,
  };
  const revenue = options.revenue ?? [{ companyId: 1, source: "sales", amount: "1000000.00" }];
  const receipts = new Map<string, Receipt>();
  const statements: ReturnType<typeof compile>[] = [];
  const rowsResult = (rows: unknown[]) => options.directRows ? rows : [rows, []];
  const execute = vi.fn(async (statement: SQL): Promise<unknown> => {
    const compiled = compile(statement);
    const text = compiled.sql.replace(/\s+/g, " ").trim();
    const params = compiled.params as (string | number)[];
    statements.push(compiled);
    if (text.startsWith("SELECT milestoneKey"))
      return rowsResult(state.control ? [{ ...state.control }] : []);
    if (text.includes("UNION ALL")) {
      await options.revenueBarrier?.();
      return rowsResult(revenue.map(row => ({ ...row })));
    }
    if (text.startsWith("UPDATE annualRevenueMilestones")) {
      const row = state.control;
      if (!row || row.status !== "ARMED" || row.milestoneKey !== params[4] || row.year !== params[5] || row.targetAmount !== params[6])
        return [{ affectedRows: 0 }, []];
      row.status = "REACHED";
      row.observedTotal = params[0] as string;
      row.breakdownJson = params[1] as string;
      row.reachedAt = params[2] as string;
      row.updatedAt = params[3] as string;
      state.transitions += 1;
      return [{ affectedRows: 1 }, []];
    }
    if (text.startsWith("INSERT IGNORE")) {
      const key = `${params[0]}:${params[1]}`;
      if (receipts.has(key)) return [{ affectedRows: 0 }, []];
      receipts.set(key, {
        claimToken: null, leaseUntil: null, acknowledgedAt: null,
        createdAt: params[2] as string, updatedAt: params[3] as string,
      });
      return [{ affectedRows: 1 }, []];
    }
    if (text.startsWith("SELECT claimToken")) {
      const receipt = receipts.get(`${params[0]}:${params[1]}`);
      return rowsResult(receipt ? [{
        claimToken: receipt.claimToken,
        acknowledged: receipt.acknowledgedAt === null ? 0 : 1,
        leaseExpiresAtUtc: receipt.leaseUntil === null ? null : receipt.leaseUntil.replace(" ", "T") + "000Z",
      }] : []);
    }
    if (text.includes("SET claimToken")) {
      const receipt = receipts.get(`${params[3]}:${params[4]}`);
      if (!receipt || receipt.acknowledgedAt !== null ||
          !(receipt.claimToken === params[5] || receipt.leaseUntil === null || receipt.leaseUntil <= String(params[6])))
        return [{ affectedRows: 0 }, []];
      receipt.claimToken = params[0] as string;
      receipt.leaseUntil = params[1] as string;
      receipt.updatedAt = params[2] as string;
      return [{ affectedRows: 1 }, []];
    }
    if (text.includes("SET acknowledgedAt")) {
      options.beforeAck?.();
      const receipt = receipts.get(`${params[2]}:${params[3]}`);
      if (!receipt || receipt.claimToken !== params[4] || receipt.acknowledgedAt !== null)
        return [{ affectedRows: 0 }, []];
      receipt.acknowledgedAt = params[0] as string;
      receipt.updatedAt = params[1] as string;
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected mock SQL: ${text}`);
  });
  const db = { execute };
  const getDb = vi.fn(async () => db);
  const authorize = vi.fn(async () => state.eligible);
  const deps: RevenueMilestoneDependencies = { getDb, authorize, now: () => new Date(state.now) };
  const receipt = (userId = USER) => receipts.get(`${REVENUE_MILESTONE_KEY}:${userId}`)!;
  return { state, revenue, statements, receipts, db, getDb, authorize, deps, execute, receipt };
}

function barrier(participants: number) {
  let arrived = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return async () => { if (++arrived === participants) release(); await ready; };
}
const finance = (h: ReturnType<typeof harness>) => h.statements.filter(q => q.sql.includes("UNION ALL"));
const writes = (h: ReturnType<typeof harness>) => h.statements.filter(q => /^\s*(UPDATE|INSERT)/.test(q.sql));

// Helpers are deliberately string/BigInt based, including values beyond Number.MAX_SAFE_INTEGER.
describe("centavos e apresentação sem float", () => {
  it.each([
    ["0", 0n], ["0.00", 0n], ["1.2", 120n], ["1.02", 102n],
    ["999999.99", 99999999n], ["1000000.00", 100000000n], ["1000000.01", 100000001n],
    ["-0.01", -1n], ["-100.20", -10020n], ["9999999999999999.99", 999999999999999999n],
  ])("converte %s em centavos exatos", (value, expected) => {
    expect(parseDecimalToCents(value)).toBe(expected);
    expect(parseDecimalToCents(centsToDecimal(expected))).toBe(expected);
  });
  it.each([NaN, Infinity, 1000000, null, undefined, {}, "NaN", "Infinity", "1e6", "1,00", "R$ 1", "", " 1.00", "1.00 ", "1.001", ".50", "1.", "+1.00", "--1", "1000000.00\n", "1000000.00\r\n"])("recusa valor inválido %s", value => {
    expect(() => parseDecimalToCents(value)).toThrow("Invalid DECIMAL string");
  });
  it.each([[0n, "R$ 0,00"], [1n, "R$ 0,01"], [100000000n, "R$ 1.000.000,00"], [-105n, "-R$ 1,05"], [999999999999999999n, "R$ 9.999.999.999.999.999,99"]])("formata %s", (value, expected) => {
    expect(formatBrazilianReal(value)).toBe(expected);
  });
});

describe("período e composição SQL financeira", () => {
  it.each([
    ["2026-01-01T02:59:59.999Z", 2025, "2025-12-31"],
    ["2026-01-01T03:00:00.000Z", 2026, "2026-01-01"],
    ["2027-01-01T02:59:59.999Z", 2026, "2026-12-31"],
    ["2027-01-01T03:00:00.000Z", 2027, "2027-01-01"],
  ])("limites locais em %s", (date, year, localDate) => {
    const period = getRevenueMilestonePeriod(new Date(date));
    expect(period.year).toBe(year);
    expect(period.observedDateSaoPaulo).toBe(localDate);
    expect(period.salesStartUtc).toBe("2026-01-01 03:00:00.000");
    expect(period.salesEndUtcExclusive).toBe("2027-01-01 03:00:00.000");
  });
  it("preserva milissegundos UTC e limita builder ao ano 2026", () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "Pacific/Honolulu";
      const period = getRevenueMilestonePeriod(new Date(NOW));
      expect(period.observedAtUtc).toBe(NOW);
      expect(period.salesObservedThroughUtc).toBe("2026-11-25 11:23:20.123");
      const future = getRevenueMilestonePeriod(new Date("2028-02-01T10:00:00Z"));
      expect(future.salesObservedThroughUtc).toBe("2027-01-01 03:00:00.000");
      expect(future.adjustmentsThroughDate).toBe("2026-12-31");
    } finally {
      if (original === undefined) delete process.env.TZ; else process.env.TZ = original;
    }
  });
  it("usa finalAmount ACTIVE e amount APPROVED apenas nas empresas 1/2, sem joins ou função sobre data", () => {
    const statement = compile(buildRevenueMilestoneRevenueQuery(getRevenueMilestonePeriod(new Date(NOW))));
    const text = statement.sql.replace(/\s+/g, " ");
    expect(text.match(/\bSELECT\b/g)).toHaveLength(2);
    expect(text).toContain("UNION ALL");
    for (const fragment of ["CAST(COALESCE(SUM(s.finalAmount), 0) AS CHAR)", "CAST(COALESCE(SUM(h.amount), 0) AS CHAR)", "FROM sales AS s", "FROM historicalRevenueAdjustments AS h", "s.companyId IN (1, 2)", "h.companyId IN (1, 2)", "s.status = 'ACTIVE'", "h.status = 'APPROVED'", "s.saleDate >= ?", "s.saleDate < ?", "s.saleDate <= ?", "h.adjustmentDate >= ?", "h.adjustmentDate <= ?", "GROUP BY s.companyId", "GROUP BY h.companyId"])
      expect(text).toContain(fragment);
    expect(text).not.toMatch(/JOIN|saleItems|membership|consumption|transfers|finance|otherRevenues|SUM\(s.subtotal\)|NOW\(|YEAR\(/i);
    expect(statement.params).toEqual(["2026-01-01 03:00:00.000", "2027-01-01 03:00:00.000", "2026-11-25 11:23:20.123", "2026-01-01", "2026-11-25"]);
  });
  it("aplica limites compilados a vendas e históricos sem incluir cancelados, futuros, ano anterior ou empresa3", async () => {
    const h = harness({ now: "2026-01-01T03:00:00.999Z" });
    const sales = [
      [1, "ACTIVE", "2026-01-01 03:00:00.999", "200000.01"],
      [2, "ACTIVE", "2026-01-01 03:00:00.000", "300000.00"],
      [1, "ACTIVE", "2026-01-01 02:59:59.999", "9999999.00"],
      [1, "ACTIVE", "2026-01-01 03:00:01.000", "9999999.00"],
      [1, "ACTIVE", "2027-01-01 03:00:00.000", "9999999.00"],
      [2, "CANCELLED", "2026-01-01 03:00:00.000", "9999999.00"],
      [3, "ACTIVE", "2026-01-01 03:00:00.000", "9999999.00"],
    ];
    const historical = [
      [1, "APPROVED", "2026-01-01", "200000.00"],
      [2, "APPROVED", "2026-01-01", "299999.99"],
      [1, "DRAFT", "2026-01-01", "9999999.00"],
      [1, "CANCELLED", "2026-01-01", "9999999.00"],
      [1, "APPROVED", "2025-12-31", "9999999.00"],
      [2, "APPROVED", "2026-01-02", "9999999.00"],
      [2, "APPROVED", "2027-01-01", "9999999.00"],
      [3, "APPROVED", "2026-01-01", "9999999.00"],
    ];
    const db = { execute: async (statement: SQL) => {
      const compiled = compile(statement);
      if (!compiled.sql.includes("UNION ALL")) return h.db.execute(statement);
      const [start, end, through, histStart, histEnd] = compiled.params as string[];
      const aggregated = new Map<string, RevenueRow>();
      for (const [source, rows] of [["sales", sales], ["historical", historical]] as const) {
        for (const [companyId, status, date, amount] of rows) {
          if (companyId !== 1 && companyId !== 2) continue;
          if (source === "sales" && (status !== "ACTIVE" || String(date) < start || String(date) >= end || String(date) > through)) continue;
          if (source === "historical" && (status !== "APPROVED" || String(date) < histStart || String(date) > histEnd)) continue;
          const key = `${companyId}:${source}`;
          aggregated.set(key, { companyId, source, amount: centsToDecimal(parseDecimalToCents(aggregated.get(key)?.amount ?? "0.00") + parseDecimalToCents(amount)) });
        }
      }
      return [[...aggregated.values()], []];
    } };
    const result = await pollRevenueMilestone({ ...h.deps, getDb: async () => db }, request());
    expect(result.notice?.totalFormatted).toBe("R$ 1.000.000,00");
    expect(JSON.parse(h.state.control!.breakdownJson!).companies.map((row: { total: string }) => row.total)).toEqual(["400000.01", "599999.99"]);
  });
});

describe("detecção autorizada, limiar e snapshot único", () => {
  it.each(["999999.99", "1000000.00", "1000000.01"])("avalia limiar %s e não revela total abaixo", async amount => {
    const h = harness({ revenue: [{ companyId: 1, source: "sales", amount }] });
    const result = await pollRevenueMilestone(h.deps, request());
    if (amount === "999999.99") {
      expect(result).toEqual({ notice: null, finished: false });
      expect(writes(h)).toHaveLength(0);
    } else {
      expect(result.notice?.totalFormatted).toBe(formatBrazilianReal(parseDecimalToCents(amount)));
      expect(h.state.transitions).toBe(1);
    }
  });
  it("soma centavos nas duas fontes e empresas com ajustes negativos válidos", async () => {
    const h = harness({ revenue: [
      { companyId: 1, source: "sales", amount: "400000.01" },
      { companyId: 1, source: "historical", amount: "100000.02" },
      { companyId: 2, source: "sales", amount: "500000.00" },
      { companyId: 2, source: "historical", amount: "-0.03" },
    ] });
    await pollRevenueMilestone(h.deps, request());
    expect(h.state.control!.observedTotal).toBe("1000000.00");
    expect(JSON.parse(h.state.control!.breakdownJson!).companies.map((row: { total: string }) => row.total)).toEqual(["500000.03", "499999.97"]);
  });
  it.each([[], [{ companyId: 1, source: "sales", amount: "1000000.00" }, { companyId: 2, source: "historical", amount: "-0.01" }]])("zero ou ajuste abaixo do limiar não escreve", async (...rows) => {
    const h = harness({ revenue: rows as RevenueRow[] });
    expect(await pollRevenueMilestone(h.deps, request())).toEqual({ notice: null, finished: false });
    expect(writes(h)).toHaveLength(0);
  });
  it("autorização é obrigatória antes de qualquer financeiro ou metadata", async () => {
    const h = harness(); h.state.eligible = false;
    expect(await pollRevenueMilestone(h.deps, request())).toEqual({ notice: null, finished: true });
    await expect(ackRevenueMilestone(h.deps, request())).rejects.toBeInstanceOf(RevenueMilestoneForbiddenError);
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.authorize).toHaveBeenCalledTimes(2);
    expect(h.authorize).toHaveBeenCalledWith(h.db, USER);
  });
  it("propaga falhas de autorização, conexão e SQL, sem finalizar silenciosamente", async () => {
    const h = harness();
    await expect(pollRevenueMilestone({ ...h.deps, getDb: async () => null }, request())).rejects.toThrow("Database unavailable");
    await expect(pollRevenueMilestone({ ...h.deps, getDb: async () => { throw new Error("connection error"); } }, request())).rejects.toThrow("connection error");
    await expect(pollRevenueMilestone({ ...h.deps, authorize: async () => { throw new Error("authorization DB error"); } }, request())).rejects.toThrow("authorization DB error");
    h.execute.mockRejectedValue(new Error("SQL failure"));
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow("SQL failure");
  });
  it.each([{ year: 2027 }, { milestoneKey: "other" }, { targetAmount: "999999.99" }, { targetAmount: 1000000 }, { status: "SENT" }])("configuração divergente gera erro sem financeiro %s", async patch => {
    const h = harness(); Object.assign(h.state.control!, patch);
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow();
    expect(finance(h)).toHaveLength(0);
  });
  it("controle ausente não é criado automaticamente", async () => {
    const h = harness(); h.state.control = undefined;
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow("Missing or invalid milestone control");
    expect(writes(h)).toHaveLength(0);
  });
  it.each([
    [{ companyId: 1, source: "sales", amount: "NaN" }],
    [{ companyId: 1, source: "sales", amount: 1000000 }],
    [{ companyId: 3, source: "sales", amount: "1000000.00" }],
    [{ companyId: 1, source: "other", amount: "1000000.00" }],
    [{ companyId: 1, source: "sales", amount: "500000.00" }, { companyId: 1, source: "sales", amount: "500000.00" }],
    [{ companyId: 1, source: "sales", amount: "10000000000000000.00" }],
  ])("agregado inválido não grava snapshot %s", async (...rows) => {
    const h = harness({ revenue: rows as RevenueRow[] });
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow();
    expect(writes(h)).toHaveLength(0);
  });
  it("duas instâncias atingem concorrentemente: só um CAS grava e ambas usam snapshot persistido", async () => {
    const h = harness({ revenueBarrier: barrier(2) });
    const results = await Promise.all([
      pollRevenueMilestone(h.deps, request(TOKEN, "admin-one")),
      pollRevenueMilestone({ ...h.deps, now: () => new Date("2026-11-25T11:23:21.456Z") }, request(OTHER_TOKEN, "admin-two")),
    ]);
    expect(h.state.transitions).toBe(1);
    expect(results[0].notice?.totalFormatted).toEqual(results[1].notice?.totalFormatted);
    expect(results[0].notice?.observedAtUtc).toEqual(results[1].notice?.observedAtUtc);
    expect(results[0].notice?.observedAtUtc).toBe(JSON.parse(h.state.control!.breakdownJson!).observedAtUtc);
    expect(h.receipts.size).toBe(2);
    const cas = h.statements.filter(q => q.sql.includes("UPDATE annualRevenueMilestones"));
    expect(cas).toHaveLength(2);
    expect(cas[0].sql.replace(/\s+/g, " ")).toContain("AND targetAmount = ? AND status = 'ARMED'");
    expect(h.state.control!.createdAt).toBe("2026-01-01 03:00:00.000");
  });
  it("REACHED não recalcula, mesmo após cancelamento de receitas e ano2027", async () => {
    const h = harness(); const initial = await pollRevenueMilestone(h.deps, request());
    h.revenue.splice(0); h.state.now = "2027-11-25T11:23:20.000Z";
    const next = await pollRevenueMilestone(h.deps, request(OTHER_TOKEN, "new-admin"));
    expect(next.notice?.totalFormatted).toBe(initial.notice?.totalFormatted);
    expect(next.notice?.observedAtUtc).toBe(initial.notice?.observedAtUtc);
    expect(next.notice?.leaseExpiresAtUtc).toBe("2027-11-25T11:25:20.000Z");
    expect(finance(h)).toHaveLength(1);
    expect(h.state.transitions).toBe(1);
    expect(await ackRevenueMilestone(h.deps, request(OTHER_TOKEN, "new-admin"))).toEqual({ acknowledged: true });
  });
  it.each(["2025-12-30T12:00:00Z", "2026-01-01T02:59:59.999Z", "2027-01-01T03:00:00.000Z", "2028-11-25T12:00:00Z"])("ARMED fora do ano local não detecta %s", async now => {
    const h = harness({ now });
    expect(await pollRevenueMilestone(h.deps, request())).toEqual({ notice: null, finished: true });
    expect(h.authorize).toHaveBeenCalledTimes(1);
    expect(finance(h)).toHaveLength(0);
    expect(writes(h)).toHaveLength(0);
  });
  it.each(["2026-01-01T03:00:00.000Z", "2027-01-01T02:59:59.999Z"])("detecta no limite local válido %s", async now => {
    const h = harness({ now });
    expect((await pollRevenueMilestone(h.deps, request())).notice).not.toBeNull();
  });
  it("recusa data inválida antes de financeiro", async () => {
    const h = harness({ now: "invalid" });
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow("Invalid observation date");
    expect(finance(h)).toHaveLength(0);
  });
  it("aceita tanto rows diretas quanto mysql2", async () => {
    const h = harness({ directRows: true });
    expect((await pollRevenueMilestone(h.deps, request())).notice).not.toBeNull();
    expect(await ackRevenueMilestone(h.deps, request())).toEqual({ acknowledged: true });
  });
  it.each([{}, [[{}]], [[], {}], [[null], []]])("resultado SQL malformado falha %s", async result => {
    const h = harness(); h.execute.mockResolvedValue(result);
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow();
  });
  it.each([undefined, "1", 2, -1, null])("affectedRows desconhecido falha %s", async value => {
    const h = harness(); const base = h.execute.getMockImplementation()!;
    h.execute.mockImplementation(async statement => {
      if (compile(statement).sql.includes("UPDATE annualRevenueMilestones")) return [{ affectedRows: value }, []];
      return base(statement);
    });
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow("Invalid affected-row result");
    expect(h.receipts.size).toBe(0);
  });
});

describe("recibo por administrador e exclusão de duas abas", () => {
  it("somente uma aba recebe; concorrente retorna null finished false", async () => {
    const h = harness({ revenueBarrier: barrier(2) });
    const results = await Promise.all([pollRevenueMilestone(h.deps, request()), pollRevenueMilestone(h.deps, request(OTHER_TOKEN))]);
    expect(results.filter(result => result.notice !== null)).toHaveLength(1);
    expect(results.filter(result => result.notice === null)).toEqual([{ notice: null, finished: false }]);
    expect(h.receipts.size).toBe(1);
    expect(h.receipt().leaseUntil).toBe("2026-11-25 11:25:20.123");
    expect(results.find(result => result.notice)?.notice?.leaseExpiresAtUtc).toBe("2026-11-25T11:25:20.123Z");
  });
  it("dono renova lease em cada poll, preservando createdAt e snapshot", async () => {
    const h = harness(); const first = await pollRevenueMilestone(h.deps, request());
    const createdAt = h.receipt().createdAt;
    h.state.now = "2026-11-25T11:25:19.999Z";
    const next = await pollRevenueMilestone(h.deps, request());
    expect(next.notice?.observedAtUtc).toBe(first.notice?.observedAtUtc);
    expect(next.notice?.totalFormatted).toBe(first.notice?.totalFormatted);
    expect(next.notice?.leaseExpiresAtUtc).toBe("2026-11-25T11:27:19.999Z");
    expect(h.receipt().leaseUntil).toBe("2026-11-25 11:27:19.999");
    expect(h.receipt().updatedAt).toBe("2026-11-25 11:25:19.999");
    expect(h.receipt().createdAt).toBe(createdAt);
    h.state.now = "2026-11-25T11:25:20.124Z";
    expect(await pollRevenueMilestone(h.deps, request(OTHER_TOKEN))).toEqual({ notice: null, finished: false });
    expect(h.receipt().claimToken).toBe(TOKEN);
    expect(finance(h)).toHaveLength(1);
  });
  it("takeover somente quando lease expira, inclusive no milissegundo limite", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    h.state.now = "2026-11-25T11:25:20.122Z";
    expect((await pollRevenueMilestone(h.deps, request(OTHER_TOKEN))).notice).toBeNull();
    h.state.now = "2026-11-25T11:25:20.123Z";
    expect((await pollRevenueMilestone(h.deps, request(OTHER_TOKEN))).notice).not.toBeNull();
    expect(h.receipt().claimToken).toBe(OTHER_TOKEN);
    expect(await ackRevenueMilestone(h.deps, request())).toEqual({ acknowledged: false });
    expect((await pollRevenueMilestone(h.deps, request())).notice).toBeNull();
  });
  it("dono pode renovar após expiração se nenhum outro token tomou posse", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    h.state.now = "2026-11-25T12:00:00.000Z";
    expect((await pollRevenueMilestone(h.deps, request())).notice).not.toBeNull();
    expect(h.receipt().leaseUntil).toBe("2026-11-25 12:02:00.000");
  });
  it("lease nulo permite reivindicação de receipt preexistente", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    h.receipt().leaseUntil = null;
    expect((await pollRevenueMilestone(h.deps, request(OTHER_TOKEN))).notice).not.toBeNull();
  });
  it("ack requer token correto; idempotente com timestamps preservados e lease expirado", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    expect(await ackRevenueMilestone(h.deps, request(OTHER_TOKEN))).toEqual({ acknowledged: false });
    h.state.now = "2027-01-01T03:00:00.123Z";
    expect(await ackRevenueMilestone(h.deps, request())).toEqual({ acknowledged: true });
    const acknowledged = { ...h.receipt() };
    h.state.now = "2027-01-02T03:00:00.456Z";
    expect(await ackRevenueMilestone(h.deps, request())).toEqual({ acknowledged: true });
    expect(h.receipt()).toEqual(acknowledged);
    expect(await ackRevenueMilestone(h.deps, request(OTHER_TOKEN))).toEqual({ acknowledged: false });
    expect(await pollRevenueMilestone(h.deps, request(OTHER_TOKEN))).toEqual({ notice: null, finished: true });
    expect(h.receipt()).toEqual(acknowledged);
  });
  it("ack concorrente/reentrante confirma uma vez e ambos retornam true", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    expect(await Promise.all([ackRevenueMilestone(h.deps, request()), ackRevenueMilestone(h.deps, request())])).toEqual([{ acknowledged: true }, { acknowledged: true }]);
    expect(h.receipt().acknowledgedAt).toBe("2026-11-25 11:23:20.123");
  });
  it("takeover entre leitura e CAS impede ack do dono antigo", async () => {
    const h = harness({ beforeAck: () => { h.receipt().claimToken = OTHER_TOKEN; } });
    await pollRevenueMilestone(h.deps, request());
    expect(await ackRevenueMilestone(h.deps, request())).toEqual({ acknowledged: false });
    expect(h.receipt().acknowledgedAt).toBeNull();
  });
  it("confirmar um administrador não encerra aviso de outro", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    await ackRevenueMilestone(h.deps, request());
    expect((await pollRevenueMilestone(h.deps, request(OTHER_TOKEN, "admin-two"))).notice).not.toBeNull();
    expect(h.receipt("admin-two").acknowledgedAt).toBeNull();
    expect(h.receipt().acknowledgedAt).not.toBeNull();
  });
  it("mudança de permissão cancela acesso ao snapshot e impede ack, mesmo com token dono", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    const before = h.statements.length; h.state.eligible = false;
    expect(await pollRevenueMilestone(h.deps, request())).toEqual({ notice: null, finished: true });
    await expect(ackRevenueMilestone(h.deps, request())).rejects.toBeInstanceOf(RevenueMilestoneForbiddenError);
    expect(h.statements).toHaveLength(before);
    expect(h.receipt().acknowledgedAt).toBeNull();
    h.state.eligible = true;
    expect((await pollRevenueMilestone(h.deps, request())).notice).not.toBeNull();
  });
  it("ack sem receipt não cria receipt nem consulta financeiro", async () => {
    const h = harness();
    expect(await ackRevenueMilestone(h.deps, request())).toEqual({ acknowledged: false });
    expect(finance(h)).toHaveLength(0);
    expect(writes(h)).toHaveLength(0);
  });
  it("falha de write de receipt ou ack não é confirmação nem finished silencioso", async () => {
    const h = harness(); await pollRevenueMilestone(h.deps, request());
    const base = h.execute.getMockImplementation()!;
    h.execute.mockImplementation(async statement => {
      if (/UPDATE annualRevenueMilestoneReceipts/.test(compile(statement).sql)) throw new Error("write failure");
      return base(statement);
    });
    await expect(pollRevenueMilestone(h.deps, request())).rejects.toThrow("write failure");
    await expect(ackRevenueMilestone(h.deps, request())).rejects.toThrow("write failure");
    expect(h.receipt().acknowledgedAt).toBeNull();
  });
  it("mesmo poll no mesmo instante pode ter affectedRows 0 sem perder propriedade", async () => {
    const h = harness(); const result = await pollRevenueMilestone(h.deps, request());
    const base = h.execute.getMockImplementation()!;
    h.execute.mockImplementation(async statement => {
      if (compile(statement).sql.includes("SET claimToken")) return [{ affectedRows: 0 }, []];
      return base(statement);
    });
    expect(await pollRevenueMilestone(h.deps, request())).toEqual(result);
  });
});

describe("autorização SQL e segurança de import", () => {
  it("valida usuário atual não bloqueado, admin em ambas empresas ativas antes do financeiro", async () => {
    const execute = vi.fn(async (_statement: SQL): Promise<unknown> => [[{ companyId: 1 }, { companyId: 2 }], []]);
    expect(await authorizeRevenueMilestoneAdministrator({ execute }, USER)).toBe(true);
    const query = compile(execute.mock.calls[0][0]);
    const text = query.sql.replace(/\s+/g, " ");
    for (const fragment of ["SELECT DISTINCT uc.companyId", "INNER JOIN userCompanies", "INNER JOIN companies", "u.id = ?", "u.role = 'admin'", "u.blocked = 0", "uc.role = 'admin'", "uc.companyId IN (1, 2)", "c.active = 1"])
      expect(text).toContain(fragment);
    for (const fragment of ["FROM branches AS b", "b.active = 1", "scope.role = 'admin'", "scope.branchId IS NULL OR scope.branchId = b.id"])
      expect(text).toContain(fragment);
    expect(text.match(/NOT EXISTS/g)).toHaveLength(2);
    expect(query.params).toEqual([USER]);
    expect(text).not.toMatch(/sales|historicalRevenue|OWNER/i);
  });
  it.each([[], [{ companyId: 1 }], [{ companyId: 2 }], [{ companyId: 1 }, { companyId: 1 }]])("somente um vínculo ou nenhum não autoriza", async (...rows) => {
    const db = { execute: async () => [rows, []] };
    expect(await authorizeRevenueMilestoneAdministrator(db, USER)).toBe(false);
  });
  it("resultado inválido e erro SQL de autorização propagam", async () => {
    await expect(authorizeRevenueMilestoneAdministrator({ execute: async () => [[{ companyId: 3 }], []] }, USER)).rejects.toThrow("Invalid authorization result");
    await expect(authorizeRevenueMilestoneAdministrator({ execute: async () => { throw new Error("database error"); } }, USER)).rejects.toThrow("database error");
  });
  it("importar motor não chama banco, fetch, timers ou notificações", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      vi.resetModules();
      const imported = await import("./revenueMilestone");
      expect(imported.pollRevenueMilestone).toBeTypeOf("function");
      expect(imported).not.toHaveProperty("checkAndNotifyRevenueMilestoneOnce");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(intervalSpy).not.toHaveBeenCalled();
      expect(timeoutSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore(); intervalSpy.mockRestore(); timeoutSpy.mockRestore();
    }
  });
});
