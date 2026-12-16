import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import PostPurchaseTutorial from "@/components/dashboard/PostPurchaseTutorial";

const PLAN_LABEL: Record<string, string> = {
  base: "Base",
  pro: "Pro",
  business: "Business",
  go: "Go",
};

const SubscriptionConfirmedPage = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const requestedPlan = (params.get("plan") ?? "").toLowerCase();
  const [status, setStatus] = useState<"aguardando" | "ativo" | "ativar">("aguardando");
  const [isLifetime, setIsLifetime] = useState(false);
  const [accessUntil, setAccessUntil] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      // Compras Cakto não exigem cadastro antes do pagamento.
      // Quem ainda não tem sessão precisa criar a senha em /ativar.
      navigate("/ativar", { replace: true });
      return;
    }

    let cancelled = false;
    let timeoutId: number | undefined;
    let tries = 0;

    const checkPlan = async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("plano, plano_expires_at, plano_source")
        .eq("user_id", user.id)
        .maybeSingle();

      if (cancelled) return;

      const plan = String(data?.plano ?? "gratis").toLowerCase();
      const expiresAt = data?.plano_expires_at ?? null;
      const expiryTime = expiresAt ? new Date(expiresAt).getTime() : null;
      const active =
        !error &&
        ["base", "pro", "business", "go"].includes(plan) &&
        (expiryTime === null || (Number.isFinite(expiryTime) && expiryTime > Date.now())) &&
        (!requestedPlan || plan === requestedPlan);

      if (active) {
        setIsLifetime(plan === "business" || (expiryTime === null && data?.plano_source === "admin"));
        setAccessUntil(expiresAt);
        setStatus("ativo");
        return;
      }

      tries += 1;
      if (tries < 40) {
        timeoutId = window.setTimeout(checkPlan, 3000);
      } else {
        setStatus("ativar");
      }
    };

    void checkPlan();
    return () => {
      cancelled = true;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [authLoading, user, navigate, requestedPlan]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <div className="w-full max-w-[460px] rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
        {status === "ativo" ? (
          <CheckCircle2 className="mx-auto h-12 w-12 text-success" aria-hidden />
        ) : status === "aguardando" ? (
          <Loader2 className="mx-auto h-12 w-12 animate-spin text-foreground" aria-hidden />
        ) : (
          <CheckCircle2 className="mx-auto h-12 w-12 text-success" aria-hidden />
        )}
        <h1 className="mt-5 text-[22px] font-bold text-foreground">
          {status === "ativo"
            ? "Seu plano está ativo!"
            : status === "ativar"
              ? "Finalize a ativação da sua conta"
              : "Confirmando seu pagamento..."}
        </h1>
        <p className="mt-2 text-[14px] leading-6 text-muted-foreground">
          {status === "ativo"
            ? isLifetime
              ? `Seu plano ${PLAN_LABEL[requestedPlan] ?? "Business"} está ativo sem vencimento.`
              : `Seu plano ${PLAN_LABEL[requestedPlan] ?? "contratado"} está ativo${accessUntil ? ` até ${new Date(accessUntil).toLocaleDateString("pt-BR")}` : ""}.`
            : status === "ativar"
              ? "Se o pagamento já foi aprovado, use o mesmo e-mail da compra para criar sua senha e liberar o acesso."
              : "Estamos aguardando a confirmação da compra pela Cakto. Isso costuma levar poucos segundos."}
        </p>
        {status === "ativo" ? (
          <>
            <PostPurchaseTutorial />
            <Link
              to="/dashboard"
              className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#0A0A0A] text-[14px] font-semibold text-white transition-opacity hover:opacity-90"
            >
              Ir para o painel
            </Link>
          </>
        ) : status === "ativar" ? (
          <Link
            to="/ativar"
            className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#0A0A0A] text-[14px] font-semibold text-white transition-opacity hover:opacity-90"
          >
            Ativar meu acesso
          </Link>
        ) : null}
      </div>
    </main>
  );
};

export default SubscriptionConfirmedPage;
