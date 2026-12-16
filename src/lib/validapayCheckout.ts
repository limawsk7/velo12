import { VELO_PLAN_PRICES } from "@/lib/planPricing";
import { metaVeloInicioCheckout } from "@/lib/veloMetaPixel";

export type VelloPlanId = "base" | "pro" | "business";
export type VelloBillingCycle = "monthly" | "annual" | "lifetime";
export type UpgradeQuote = {
  upgrade: boolean;
  id?: string;
  fromPlan?: string;
  toPlan?: string;
  amount?: number;
  recurringAmount?: number;
  nextChargeDate?: string;
  state?: string;
  payment?: { pix?: { emv?: string; qrCode?: string } } | null;
};

const CAKTO_CHECKOUTS: Record<VelloPlanId, string> = {
  base: "https://pay.cakto.com.br/oabgdnk_1351125",
  pro: "https://pay.cakto.com.br/r47vavz_1351136",
  business: "https://pay.cakto.com.br/vjpj8kx_1351009",
};

// Os planos atuais são compras únicas com períodos de acesso definidos na Cakto.
// Mantemos o retorno compatível para telas antigas de upgrade, que então seguem
// para o checkout oficial em vez de chamar a antiga função ValidaPay inexistente.
export async function requestPlanUpgrade(_body: Record<string, unknown> = {}): Promise<UpgradeQuote> {
  return { upgrade: false };
}

export type VelloCheckoutCustomer = {
  name?: string;
  document?: string;
  phone?: string;
  method?: "pix" | "credit_card";
};

export const startValidaPayCheckout = async (
  plan: VelloPlanId,
  _cycle: VelloBillingCycle = "monthly",
  _coupon?: string | null,
  _customer?: VelloCheckoutCustomer,
): Promise<{ ok: boolean; error?: string }> => {
  const checkoutUrl = CAKTO_CHECKOUTS[plan];
  if (!checkoutUrl) return { ok: false, error: "Plano não encontrado." };

  try {
    const url = new URL(checkoutUrl);
    if (url.protocol !== "https:" || url.hostname !== "pay.cakto.com.br") {
      throw new Error("invalid_checkout_url");
    }

    const cycle = plan === "business" ? "lifetime" : "monthly";
    metaVeloInicioCheckout({
      plano: plan,
      ciclo: cycle,
      valor: VELO_PLAN_PRICES[plan][cycle],
    });

    window.location.assign(url.toString());
    return { ok: true };
  } catch {
    return { ok: false, error: "Não foi possível abrir o checkout seguro da Cakto." };
  }
};
