import { describe, expect, it } from "vitest";
import { VELO_PLAN_PRICES, billingCycleForPlan } from "./planPricing";
import { LIFETIME_PLANS, lifetimePaymentMatches, lifetimePeriod } from "../../supabase/functions/_shared/lifetimePlans";

describe("preços e períodos dos planos", () => {
  it.each([
    ["base", 97, 97], ["pro", 149.9, 149.9], ["business", 297, 297],
  ] as const)("vitalício %s custa o valor definido e a referência é 20% maior", (plan, amount, reference) => {
    expect(VELO_PLAN_PRICES[plan].lifetime).toBe(amount);
    expect(VELO_PLAN_PRICES[plan].compareAt).toBe(reference);
    expect(LIFETIME_PLANS[plan].amount).toBe(amount);
    expect(LIFETIME_PLANS[plan].compareAt).toBe(reference);
  });
  it("preços dos planos seguem a oferta atual", () => {
    expect(VELO_PLAN_PRICES.base.monthly).toBe(97);
    expect(VELO_PLAN_PRICES.pro.monthly).toBe(149.9);
    expect(VELO_PLAN_PRICES.business.monthly).toBe(297);
  });
  it("mantém o valor único definido para cada período de acesso", () => {
    expect(VELO_PLAN_PRICES.base.annual).toBe(97);
    expect(VELO_PLAN_PRICES.pro.annual).toBe(149.9);
    expect(VELO_PLAN_PRICES.business.annual).toBe(297);
  });
  it("vitalício não expira nem tem nova cobrança", () => {
    expect(lifetimePeriod.current_period_end).toBeNull();
    expect(lifetimePeriod.next_charge_at).toBeNull();
    expect(lifetimePeriod.next_charge_amount).toBeNull();
    expect(lifetimePeriod.cancel_at_period_end).toBe(false);
  });
  it("só confirma o valor integral esperado", () => {
    expect(lifetimePaymentMatches(297, 297)).toBe(true);
    expect(lifetimePaymentMatches(297, 296.99)).toBe(false);
    expect(lifetimePaymentMatches(297, null)).toBe(false);
  });
  it("Business é vitalício e Base/Pro têm períodos definidos", () => {
    expect(billingCycleForPlan("base")).toBe("monthly");
    expect(billingCycleForPlan("pro")).toBe("monthly");
    expect(billingCycleForPlan("business")).toBe("lifetime");
  });
});