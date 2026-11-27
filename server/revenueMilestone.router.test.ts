import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), active: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./operatorSecurity", () => ({ assertOperatorActive: mocks.active }));
import { revenueMilestoneRouter } from "./routers/revenueMilestone";
import { REVENUE_MILESTONE_KEY, REVENUE_MILESTONE_TARGET } from "./revenueMilestone";

const dialect = new MySqlDialect();
const TOKEN = "00000000-0000-4000-8000-000000000001";
const OTHER_TOKEN = "00000000-0000-4000-8000-000000000002";
const input = { viewToken: TOKEN };
const userId = "server-authenticated-admin";
const context = (companyId: number | undefined = 1): TrpcContext => ({
  user: { id: userId, role: "admin", blocked: false } as TrpcContext["user"],
  req: {} as TrpcContext["req"], res: {} as TrpcContext["res"],
  activeCompanyId: companyId, activeBranchId: undefined, operatorSessionId: "operator-session",
});
const sqlText = (statement: SQL) => dialect.sqlToQuery(statement).sql.replace(/\s+/g, " ").trim();
const control = {
  milestoneKey: REVENUE_MILESTONE_KEY, year: 2026, targetAmount: REVENUE_MILESTONE_TARGET,
  status: "REACHED", observedTotal: "1000000.01", reachedAt: new Date("2026-11-25T11:23:20.123Z"),
  breakdownJson: JSON.stringify({ year: 2026, combinedTotal: "1000000.01", observedAtUtc: "2026-11-25T11:23:20.123Z" }),
};
const state = { memberships: [1, 2], databaseRole: "admin", databaseBlocked: false, activeCompanies: [1, 2], acknowledged: 0, leaseExpiresAtUtc: "2026-11-25T11:25:20.123000Z" };
let execute: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  state.memberships = [1, 2]; state.databaseRole = "admin"; state.databaseBlocked = false; state.activeCompanies = [1, 2]; state.acknowledged = 0;
  state.leaseExpiresAtUtc = "2026-11-25T11:25:20.123000Z";
  mocks.active.mockResolvedValue(undefined);
  execute = vi.fn(async (statement: SQL) => {
    const text = sqlText(statement);
    if (text.includes("FROM users AS u")) {
      const rows = state.databaseRole === "admin" && !state.databaseBlocked
        ? state.memberships.filter(id => state.activeCompanies.includes(id)).map(companyId => ({ companyId })) : [];
      return [rows, []];
    }
    if (text.startsWith("SELECT milestoneKey")) return [[{ ...control }], []];
    if (text.startsWith("SELECT claimToken"))
      return [[{ claimToken: TOKEN, acknowledged: state.acknowledged, leaseExpiresAtUtc: state.leaseExpiresAtUtc }], []];
    if (text.includes("SET acknowledgedAt")) state.acknowledged = 1;
    if (text.startsWith("INSERT IGNORE") || text.startsWith("UPDATE annualRevenueMilestoneReceipts")) return [{ affectedRows: 1 }, []];
    throw new Error(`Unexpected SQL: ${text}`);
  });
  mocks.getDb.mockResolvedValue({ execute });
});

describe("revenueMilestoneRouter — contrato e proteção", () => {
  it("exporta apenas poll/ack como mutations, sem cron nem callback externo", () => {
    expect(Object.keys(revenueMilestoneRouter._def.procedures).sort()).toEqual(["ack", "poll"]);
    expect(revenueMilestoneRouter._def.procedures.poll._def.type).toBe("mutation");
    expect(revenueMilestoneRouter._def.procedures.ack._def.type).toBe("mutation");
  });
  it.each([1, 2, undefined])("permite seleção %s apenas após gate operador e SQL de ambas empresas", async company => {
    const ctx = context(); ctx.activeCompanyId = company;
    const result = await revenueMilestoneRouter.createCaller(ctx).poll(input);
    expect(result.finished).toBe(false);
    expect(result.notice).toEqual({
      key: REVENUE_MILESTONE_KEY,
      title: "R$ 1 milhão de faturamento em 2026!",
      message: expect.stringContaining("Adega e a A Brasa"),
      totalFormatted: "R$ 1.000.000,01",
      observedAtUtc: "2026-11-25T11:23:20.123Z",
      leaseExpiresAtUtc: "2026-11-25T11:25:20.123Z",
    });
    expect(mocks.active).toHaveBeenCalledWith(ctx.user, "operator-session", company);
    expect(mocks.active.mock.invocationCallOrder[0]).toBeLessThan(mocks.getDb.mock.invocationCallOrder[0]);
    expect(sqlText(execute.mock.calls[0][0])).toContain("FROM users AS u");
    expect(execute.mock.calls.some(([statement]) => sqlText(statement).includes("UNION ALL"))).toBe(false);
    const receiptCalls = execute.mock.calls.filter(([statement]) => sqlText(statement).includes("annualRevenueMilestoneReceipts"));
    for (const [statement] of receiptCalls) expect(dialect.sqlToQuery(statement).params).toContain(userId);
  });
  it.each(["user", "operacional", "consultor", "garcom"])("papel global %s é inelegível sem ler financeiro", async role => {
    const ctx = context(); ctx.user!.role = role as NonNullable<TrpcContext["user"]>["role"];
    const caller = revenueMilestoneRouter.createCaller(ctx);
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("usuário blocked não consulta receita nem confirmação", async () => {
    const ctx = context(); ctx.user!.blocked = true;
    const caller = revenueMilestoneRouter.createCaller(ctx);
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it.each([3, 0, -1, 1.5, NaN])("empresa ativa %s nunca permite esse aviso", async companyId => {
    const caller = revenueMilestoneRouter.createCaller(context(companyId));
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it.each([[], [1], [2]])("vínculos %s sem ambas empresas não leem metadata ou financeiro", async (...memberships) => {
    state.memberships = memberships as number[];
    const caller = revenueMilestoneRouter.createCaller(context());
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(execute).toHaveBeenCalledTimes(2);
    for (const [statement] of execute.mock.calls) expect(sqlText(statement)).toContain("FROM users AS u");
  });
  it.each([1, 2])("empresa %s inativa impede acesso a snapshot já atingido", async companyId => {
    state.activeCompanies = state.activeCompanies.filter(id => id !== companyId);
    const caller = revenueMilestoneRouter.createCaller(context());
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(execute.mock.calls.every(([statement]) => sqlText(statement).includes("FROM users AS u"))).toBe(true);
  });
  it("revalida DB em cada poll/ack mesmo com ctx admin antigo e token dono", async () => {
    const caller = revenueMilestoneRouter.createCaller(context());
    expect((await caller.poll(input)).notice).not.toBeNull();
    state.databaseRole = "user";
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.databaseRole = "admin"; state.databaseBlocked = true;
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.acknowledged).toBe(0);
  });
  it.each([
    {}, { viewToken: "invalid" }, { viewToken: TOKEN, userId: "another-admin" },
    { viewToken: TOKEN, companyId: 3 }, { viewToken: TOKEN, milestoneKey: "other" },
    { viewToken: TOKEN, year: 2027 }, { viewToken: TOKEN, targetAmount: "1.00" },
  ])("ambas mutations recusam input não estrito %s", async raw => {
    const caller = revenueMilestoneRouter.createCaller(context());
    await expect(caller.poll(raw as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.ack(raw as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(execute).not.toHaveBeenCalled();
  });
  it("usuário ausente e sessão bloqueada mantêm gate protegido antes de SQL", async () => {
    const ctx = context(); ctx.user = null;
    await expect(revenueMilestoneRouter.createCaller(ctx).poll(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(revenueMilestoneRouter.createCaller(ctx).ack(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    mocks.active.mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "OPERATOR_LOCKED" }));
    const caller = revenueMilestoneRouter.createCaller(context());
    await expect(caller.poll(input)).rejects.toMatchObject({ code: "FORBIDDEN", message: "OPERATOR_LOCKED" });
    await expect(caller.ack(input)).rejects.toMatchObject({ code: "FORBIDDEN", message: "OPERATOR_LOCKED" });
    expect(execute).not.toHaveBeenCalled();
  });
  it("ack correto é idempotente e outro token não confirma", async () => {
    const caller = revenueMilestoneRouter.createCaller(context());
    expect(await caller.ack({ viewToken: OTHER_TOKEN })).toEqual({ acknowledged: false });
    expect(state.acknowledged).toBe(0);
    expect(await caller.ack(input)).toEqual({ acknowledged: true });
    expect(await caller.ack(input)).toEqual({ acknowledged: true });
    expect(execute.mock.calls.filter(([statement]) => sqlText(statement).includes("SET acknowledgedAt"))).toHaveLength(1);
    expect(await caller.poll(input)).toEqual({ notice: null, finished: true });
  });
  it.each(["getDb throws", "db null", "execute throws", "malformed result"])("falha %s retorna TRPC genérico, não divulga segredo nem finished falso", async mode => {
    if (mode === "getDb throws") mocks.getDb.mockRejectedValue(new Error("DATABASE_URL private-secret"));
    if (mode === "db null") mocks.getDb.mockResolvedValue(null);
    if (mode === "execute throws") execute.mockRejectedValue(new Error("DATABASE_URL private-secret"));
    if (mode === "malformed result") execute.mockResolvedValue({ secret: "DATABASE_URL private-secret" });
    const caller = revenueMilestoneRouter.createCaller(context());
    for (const call of [() => caller.poll(input), () => caller.ack(input)]) {
      const error = await call().catch(error => error);
      expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "Não foi possível processar o aviso de faturamento. Tente novamente." });
      expect(error.message).not.toMatch(/DATABASE_URL|private-secret/);
      expect(error.cause).toBeUndefined();
    }
  });
  it("importar router não obtém banco nem chama gate operador", async () => {
    vi.resetModules();
    await import("./routers/revenueMilestone");
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.active).not.toHaveBeenCalled();
  });
});
