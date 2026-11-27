import { useEffect, useRef, useState } from "react";
import { Trophy } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useCompany } from "@/contexts/CompanyContext";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/_core/hooks/useAuth";
import { APP_LOGO } from "@/const";
import type { RevenueMilestoneCrossing } from "../../../server/revenueMilestone";

// Somente identificadores opacos, nunca receita ou permissão. Cada aba possui seu token.
// Mantido em memória para navegação/bloqueio; confirmação definitiva é do servidor.
const tabTokens = new Map<string, string>();
function tokenForUser(userId: string): string | null {
  const existing = tabTokens.get(userId);
  if (existing) return existing;
  try {
    const token = crypto.randomUUID();
    tabTokens.set(userId, token);
    return token;
  } catch {
    // Recurso opcional não pode derrubar o ERP em navegador incompatível.
    return null;
  }
}

type Notice = {
  key: string;
  title: string;
  message: string;
  totalFormatted: string;
  observedAtUtc: string;
  leaseExpiresAtUtc: string;
  crossing?: RevenueMilestoneCrossing;
};

function dateInSaoPaulo(utc: string): string | null {
  const date = new Date(utc);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  }).format(date);
}

/** Exclusivamente dentro da barreira ACTIVE, nunca em página pública ou KDS. */
export default function RevenueMilestoneNotification({ userId }: { userId: string }) {
  const { companies, activeCompanyId, loading, switching, needsSelection } = useCompany();
  const { user } = useAuth();
  // Filtro visual apenas. O backend revalida identidade e vínculos em cada operação.
  // A identidade validada deve ser a mesma liberada pelo gate, com cargo ADM global.
  const eligible = user?.id === userId && user.role === "admin" && user.blocked === false &&
    !loading && !switching && !needsSelection &&
    (activeCompanyId === 1 || activeCompanyId === 2) &&
    [1, 2].every(id => companies.some(company => company.companyId === id && company.role === "admin"));
  return eligible ? <ActiveRevenueNotice key={userId} userId={userId} /> : null;
}

function ActiveRevenueNotice({ userId }: { userId: string }) {
  const [viewToken] = useState(() => tokenForUser(userId));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(false);
  const busy = useRef(false);
  const poll = trpc.revenueMilestone.poll.useMutation();
  const ack = trpc.revenueMilestone.ack.useMutation();

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      if (!viewToken || !mounted || finished.current || busy.current || document.visibilityState !== "visible") return;
      busy.current = true;
      try {
        const result = await poll.mutateAsync({ viewToken });
        if (!mounted || finished.current || document.visibilityState !== "visible") return;
        finished.current = result.finished;
        setNotice(result.notice);
      } catch {
        // Resposta antiga não conserva acesso financeiro após revogação/bloqueio.
        if (mounted && !finished.current) setNotice(null);
      } finally {
        busy.current = false;
      }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 30_000);
    const wake = () => { void check(); };
    const visibility = () => {
      setNotice(null);
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
    };
  }, [poll.mutateAsync, viewToken]);

  useEffect(() => {
    if (!notice) return;
    const expiry = Date.parse(notice.leaseExpiresAtUtc);
    const timer = window.setTimeout(() => setNotice(null), Math.max(0, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice]);

  const acknowledge = async () => {
    if (!viewToken || ack.isPending || finished.current) return;
    setError(null);
    try {
      const result = await ack.mutateAsync({ viewToken });
      if (result.acknowledged) {
        finished.current = true;
        setNotice(null);
      } else {
        setNotice(null); // Outra aba pode ter recebido a posse após expiração.
      }
    } catch {
      setError("Não foi possível salvar a confirmação. Verifique a conexão e tente novamente.");
    }
  };

  if (!viewToken || !notice || !Number.isFinite(Date.parse(notice.leaseExpiresAtUtc)) || Date.parse(notice.leaseExpiresAtUtc) <= Date.now()) return null;
  return (
    <section aria-label="Notificação de faturamento anual" role="status" aria-live="polite"
      className="fixed bottom-4 right-4 z-40 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-2xl border border-[#d8d9c8] border-t-[3px] border-t-[#d59e15] bg-[#faf9f1] text-[#183f3d] shadow-xl">
      <header className="flex items-center gap-3 bg-[linear-gradient(115deg,#114352,#285d45)] px-5 py-4 text-[#fffef4]">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#f6f4df] p-2">
          <img src={APP_LOGO} alt="ABRWF" className="h-full w-full object-contain" />
        </div>
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#f0cf75]">
            <Trophy className="h-3 w-3 shrink-0" aria-hidden="true" /> Marco ABRWF · 2026
          </p>
          <h2 className="mt-1 text-[17px] font-semibold leading-snug">{notice.title}</h2>
        </div>
      </header>
      <div className="p-5">
        <p className="text-sm leading-relaxed text-[#596c60]">{notice.message}</p>
        <div className="mt-4">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#647361]">Acumulado em 2026</p>
          <p className="mt-1 break-words text-[27px] font-semibold leading-tight tracking-tight text-[#114352]">{notice.totalFormatted}</p>
        </div>
        {notice.crossing && (
          <div className="mt-4 rounded-xl border border-[#e4d8ae] bg-[#fffef8] p-3.5 text-sm">
            <p className="text-[11px] font-semibold text-[#7d6221]">{notice.crossing.heading}</p>
            <div className="mt-1.5 flex items-start justify-between gap-3">
              <p className="min-w-0 break-words font-semibold text-[#194e48]">{notice.crossing.reference}</p>
              <p className="shrink-0 font-semibold text-[#194e48]">{notice.crossing.amountFormatted}</p>
            </div>
            <p className="mt-1 text-xs text-[#617365]">{notice.crossing.companyName} · {notice.crossing.channelName}</p>
            {notice.crossing.saleDateUtc && <p className="mt-2 text-xs text-[#617365]">Data da venda: {dateInSaoPaulo(notice.crossing.saleDateUtc)}</p>}
            {notice.crossing.competenceDate && <p className="mt-2 text-xs text-[#617365]">Competência: {notice.crossing.competenceDate.split("-").reverse().join("/")}</p>}
            <p className="mt-2 text-xs leading-relaxed text-[#617365]">De {notice.crossing.beforeFormatted} para {notice.crossing.afterFormatted}</p>
            <p className="mt-1 text-[10px] leading-relaxed text-[#6c7a69]">{notice.crossing.attributionNote}</p>
          </div>
        )}
        {notice.crossing && <p className="mt-3 text-[11px] leading-relaxed text-[#617365]">Marco registrado em {dateInSaoPaulo(notice.observedAtUtc)} (Brasília).</p>}
        <p className="mt-3 text-xs font-medium text-[#506a55]">Um marco construído a cada atendimento.</p>
        {error && <p role="alert" className="mt-3 text-xs text-[#a12626]">{error}</p>}
        <Button size="sm" className="mt-4 min-h-10 w-full bg-[#194e48] font-medium text-[#fffef4] shadow-none hover:bg-[#194e48] focus-visible:ring-[#d59e15] disabled:opacity-60" onClick={() => { void acknowledge(); }} disabled={ack.isPending}>
          {ack.isPending ? "Confirmando…" : "Entendido"}
        </Button>
      </div>
    </section>
  );
}
