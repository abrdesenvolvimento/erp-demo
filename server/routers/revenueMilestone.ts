import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { detectRevenueMilestone } from "../revenueMilestoneDetection";
import {
  ackRevenueMilestone,
  authorizeRevenueMilestoneAdministrator,
  pollRevenueMilestone,
  RevenueMilestoneForbiddenError,
  type RevenueMilestoneDependencies,
} from "../revenueMilestone";

const viewInput = z.object({ viewToken: z.string().uuid() }).strict();
const dependencies: RevenueMilestoneDependencies = {
  getDb,
  authorize: authorizeRevenueMilestoneAdministrator,
  detect: (db, now) => detectRevenueMilestone(db, now, { kind: "RECOVERY" }),
};

function locallyEligible(user: { role: string; blocked: boolean }, activeCompanyId: number | undefined) {
  // Selection is optional, but this cross-company notice never runs in company 3 (or any other).
  return user.role === "admin" && !user.blocked &&
    (activeCompanyId === undefined || activeCompanyId === 1 || activeCompanyId === 2);
}

function genericFailure(): never {
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Não foi possível processar o aviso de faturamento. Tente novamente.",
  });
}

export const revenueMilestoneRouter = router({
  poll: protectedProcedure.input(viewInput).mutation(async ({ ctx, input }) => {
    if (!locallyEligible(ctx.user, ctx.activeCompanyId))
      return { notice: null, finished: true };
    try {
      return await pollRevenueMilestone(dependencies, {
        userId: ctx.user.id,
        viewToken: input.viewToken,
      });
    } catch {
      return genericFailure();
    }
  }),
  ack: protectedProcedure.input(viewInput).mutation(async ({ ctx, input }) => {
    if (!locallyEligible(ctx.user, ctx.activeCompanyId))
      throw new TRPCError({ code: "FORBIDDEN", message: "Acesso negado ao aviso de faturamento." });
    try {
      return await ackRevenueMilestone(dependencies, {
        userId: ctx.user.id,
        viewToken: input.viewToken,
      });
    } catch (error) {
      if (error instanceof RevenueMilestoneForbiddenError)
        throw new TRPCError({ code: "FORBIDDEN", message: error.message });
      return genericFailure();
    }
  }),
});
