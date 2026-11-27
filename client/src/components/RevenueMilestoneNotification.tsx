import { useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useCompany } from "@/contexts/CompanyContext";
import { Button } from "@/components/ui/button";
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
  // Filtro visual apenas. O backend revalida identidade e vínculos em cada operação.
  const eligible = !loading && !switching && !needsSelection &&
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
      className="fixed bottom-4 right-4 z-40 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-xl border border-border bg-background p-5 text-foreground shadow-lg">
      <div className="flex items-start gap-3">
        <Bell className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0">
          <h2 className="text-base font-semibold leading-snug">{notice.title}</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{notice.message}</p>
          {notice.crossing && (
            <div className="mt-3 rounded-lg bg-primary/5 p-3 text-sm">
              <p className="text-xs font-semibold text-primary">{notice.crossing.heading}</p>
              <p className="mt-1 break-words font-semibold">{notice.crossing.reference}</p>
              <p className="mt-1 text-xs text-muted-foreground">{notice.crossing.companyName} · {notice.crossing.channelName}</p>
              <p className="mt-2 font-semibold">{notice.crossing.amountFormatted}</p>
              {notice.crossing.saleDateUtc && <p className="mt-1 text-xs text-muted-foreground">Data da venda: {dateInSaoPaulo(notice.crossing.saleDateUtc)}</p>}
              {notice.crossing.competenceDate && <p className="mt-1 text-xs text-muted-foreground">Competência: {notice.crossing.competenceDate.split("-").reverse().join("/")}</p>}
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">De {notice.crossing.beforeFormatted} para {notice.crossing.afterFormatted}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{notice.crossing.attributionNote}</p>
            </div>
          )}
          <p className="mt-3 text-sm font-medium">Acumulado: {notice.totalFormatted}</p>
          {notice.crossing && <p className="mt-1 text-xs text-muted-foreground">Marco registrado em {dateInSaoPaulo(notice.observedAtUtc)} (Brasília).</p>}
          <p className="mt-1 text-xs text-muted-foreground">Um marco construído a cada atendimento.</p>
          {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
          <Button size="sm" className="mt-4" onClick={() => { void acknowledge(); }} disabled={ack.isPending}>
            {ack.isPending ? "Confirmando…" : "Entendido"}
          </Button>
        </div>
      </div>
    </section>
  );
}
