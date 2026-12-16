import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

export type PlanName = "gratis" | "go" | "base" | "pro" | "business";

type PlanState = {
  plan: PlanName;
  status: "active" | "pending" | "inactive" | "cancelled";
  loading: boolean;
};

const NORMALIZE: Record<string, PlanName> = {
  gratis: "gratis",
  free: "gratis",
  go: "go",
  base: "base",
  plus: "pro",
  pro: "pro",
  business: "business",
};

export const usePlan = (): PlanState => {
  const { user, loading: authLoading } = useAuth();
  const [state, setState] = useState<PlanState>({
    plan: "gratis",
    status: "inactive",
    loading: true,
  });

  useEffect(() => {
    if (authLoading) return;

    if (!user) {
      setState({ plan: "gratis", status: "inactive", loading: false });
      return;
    }

    let cancelled = false;

    const fetchPlan = async () => {
      // O Fornece Admin grava o plano autorizado em profiles.plano.
      // Esse campo é a única fonte de verdade: assinaturas antigas ou pendentes
      // não podem conceder um plano maior que o definido manualmente no Admin.
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("plano, plano_expires_at, plano_source")
        .eq("user_id", user.id)
        .maybeSingle();

      if (cancelled) return;

      if (profileError) {
        console.error("[usePlan] não foi possível confirmar o plano no Fornece Admin", profileError);
        setState({ plan: "gratis", status: "inactive", loading: false });
        return;
      }

      const storedPlan = NORMALIZE[String(profile?.plano ?? "gratis").toLowerCase()] ?? "gratis";
      const expiresAt = profile?.plano_expires_at ? new Date(profile.plano_expires_at).getTime() : null;
      const isExpiredCaktoPlan =
        profile?.plano_source === "cakto" &&
        expiresAt !== null &&
        Number.isFinite(expiresAt) &&
        expiresAt <= Date.now();
      const plan = isExpiredCaktoPlan ? "gratis" : storedPlan;
      setState({
        plan,
        status: plan === "gratis" ? "inactive" : "active",
        loading: false,
      });
    };

    void fetchPlan();
    // Revalida o plano durante sessões abertas e sempre que a pessoa volta à aba.
    const intervalId = window.setInterval(() => void fetchPlan(), 5 * 60 * 1000);
    const handleFocus = () => void fetchPlan();
    window.addEventListener("focus", handleFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleFocus);
    };
  }, [user, authLoading]);

  return state;
};
