export type VeloPaidPlanId = "base" | "pro" | "business";

export const VELO_PLAN_PRICES: Record<VeloPaidPlanId, { monthly: number; annual: number; lifetime: number; compareAt: number }> = {
  base: { monthly: 97, annual: 97, lifetime: 97, compareAt: 97 },
  pro: { monthly: 149.9, annual: 149.9, lifetime: 149.9, compareAt: 149.9 },
  business: { monthly: 297, annual: 297, lifetime: 297, compareAt: 297 },
};

export const billingCycleForPlan = (plan: string): "monthly" | "lifetime" =>
  plan.toLowerCase() === "business" ? "lifetime" : "monthly";

export const VELO_STARTING_MONTHLY_PRICE = Math.min(
  ...Object.values(VELO_PLAN_PRICES).map((plan) => plan.monthly),
);

export const formatPlanPriceBRL = (value: number) =>
  new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
  }).format(value);