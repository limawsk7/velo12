import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CAKTO_SECRET =
  Deno.env.get("CAKTO_WEBHOOK_SECRET") ||
  Deno.env.get("CAKTO_SECRET") ||
  Deno.env.get("CAKTO_WEBHOOK_TOKEN") ||
  "";
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const RESEND_FROM = Deno.env.get("RESEND_FROM") ?? "";
const APP_URL = "https://velo-web-production-10c44cdf.up.railway.app";
const ACTIVATION_URL = `${APP_URL}/ativar`;
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

const PLANS: Record<number, { plan: string; days: number | null; label: string; amount: number }> = {
  9700: { plan: "base", days: 15, label: "Base", amount: 9700 },
  14900: { plan: "pro", days: 30, label: "Pro", amount: 14900 },
  14990: { plan: "pro", days: 30, label: "Pro", amount: 14990 },
  29700: { plan: "business", days: null, label: "Business", amount: 29700 },
};

const safeEqual = (left: string, right: string) => {
  if (!left || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
};

async function validSignature(raw: string, timestamp: string | null, signature: string | null) {
  if (!CAKTO_SECRET || !timestamp || !signature) return false;
  const rawTimestamp = Number(timestamp);
  const seconds = rawTimestamp > 1_000_000_000_000 ? rawTimestamp / 1000 : rawTimestamp;
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(CAKTO_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${raw}`),
  );
  const expected = Array.from(new Uint8Array(signed))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const supplied = signature
    .replace(/^v1=/i, "")
    .replace(/^sha256=/i, "")
    .trim()
    .toLowerCase();
  return safeEqual(expected, supplied);
}

async function findAuthUserId(email: string): Promise<string | null> {
  for (let page = 1; page <= 100; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const found = data.users.find((user) => user.email?.toLowerCase() === email);
    if (found) return found.id;
    if (!data.users || data.users.length < 1000) break;
  }
  return null;
}

async function sendActivationEmail(email: string, planLabel: string) {
  if (!RESEND_API_KEY || !RESEND_FROM) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [email],
      subject: "Seu acesso à Fornece Cloud está liberado",
      html: `
        <div style="font-family:Arial,sans-serif;background:#080d16;color:#eaf1ff;padding:32px;border-radius:14px;max-width:560px;margin:auto">
          <h1 style="color:#78aaff">Fornece Cloud</h1>
          <h2>Pagamento confirmado!</h2>
          <p>Sua compra do plano <b>${planLabel}</b> foi confirmada.</p>
          <p>Para criar sua senha e acessar a plataforma, clique no botão abaixo:</p>
          <p style="margin:28px 0">
            <a href="${ACTIVATION_URL}" style="background:#397eea;color:white;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Ativar meu acesso</a>
          </p>
          <p>Use o mesmo e-mail informado no checkout da Cakto.</p>
          <p>Se você já possui uma conta Fornece Cloud, basta entrar normalmente.</p>
        </div>
      `,
    }),
  });
  if (!response.ok) {
    console.error("[cakto-webhook] Resend recusou o e-mail:", await response.text());
    return false;
  }
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok");
  if (req.method !== "POST") return reply({ error: "Método não permitido" }, 405);
  if (!CAKTO_SECRET) return reply({ error: "Webhook ainda não configurado" }, 503);

  const raw = await req.text();
  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return reply({ error: "JSON inválido" }, 400);
  }

  const signed = await validSignature(
    raw,
    req.headers.get("X-Cakto-Timestamp"),
    req.headers.get("X-Cakto-Signature"),
  );
  const headerSecret = req.headers.get("X-Cakto-Secret") ?? req.headers.get("X-Webhook-Secret") ?? "";
  const legacySecret =
    safeEqual(String(payload?.secret ?? ""), CAKTO_SECRET) ||
    safeEqual(headerSecret, CAKTO_SECRET);
  if (!signed && !legacySecret) return reply({ error: "Assinatura inválida ou expirada" }, 401);

  const event = String(payload?.event ?? "").toLowerCase();
  const sale = payload?.data;
  const paymentId = String(sale?.id ?? "").trim();

  const terminalEvents: Record<string, string> = {
    refund: "refunded",
    purchase_refunded: "refunded",
    chargeback: "chargeback",
    purchase_chargeback: "chargeback",
    subscription_canceled: "canceled",
  };

  if (terminalEvents[event] && paymentId) {
    const { data: existing, error: lookupError } = await supabase
      .from("payment_orders")
      .select("id, auth_user_id")
      .eq("provider", "cakto")
      .eq("provider_payment_id", paymentId)
      .maybeSingle();

    if (lookupError) return reply({ error: "Falha ao localizar compra para encerramento" }, 500);
    if (!existing) return reply({ received: true, ignored: true, reason: "order_not_found" });

    const { error: updateError } = await supabase
      .from("payment_orders")
      .update({
        status: terminalEvents[event],
        cancelled_at: new Date().toISOString(),
        cancellation_reason: "Evento recebido automaticamente da Cakto: " + event,
        activation_allowed: false,
      })
      .eq("id", existing.id);

    if (updateError) return reply({ error: "Falha ao encerrar acesso" }, 500);

    if (existing.auth_user_id) {
      const { data: profile, error: profileLookupError } = await supabase
        .from("profiles")
        .select("plano_source")
        .eq("user_id", existing.auth_user_id)
        .maybeSingle();

      if (profileLookupError) return reply({ error: "Falha ao consultar origem do plano" }, 500);

      // Um reembolso não pode retirar um plano liberado manualmente pelo Fornece Admin.
      if (profile?.plano_source === "cakto") {
        const { data: otherOrders, error: ordersError } = await supabase
          .from("payment_orders")
          .select("plan, expires_at, paid_at, created_at")
          .eq("provider", "cakto")
          .eq("auth_user_id", existing.auth_user_id)
          .eq("status", "paid")
          .neq("id", existing.id);

        if (ordersError) return reply({ error: "Falha ao recalcular plano" }, 500);

        const rank: Record<string, number> = { base: 1, pro: 2, business: 3 };
        const active = (otherOrders ?? [])
          .filter((order: any) => !order.expires_at || new Date(order.expires_at).getTime() > Date.now())
          .sort((a: any, b: any) =>
            (rank[b.plan] ?? 0) - (rank[a.plan] ?? 0) ||
            new Date(b.paid_at ?? b.created_at).getTime() - new Date(a.paid_at ?? a.created_at).getTime()
          );
        const next = active[0] ?? null;
        const { error: profileError } = await supabase
          .from("profiles")
          .update({
            plano: next?.plan ?? "gratis",
            plano_expires_at: next?.expires_at ?? null,
            plano_source: next ? "cakto" : "expired",
          })
          .eq("user_id", existing.auth_user_id);

        if (profileError) return reply({ error: "Acesso encerrado; falha ao sincronizar perfil" }, 500);
      }
    }

    return reply({ received: true, access_revoked: true, event });
  }

  if (event !== "purchase_approved") return reply({ received: true, ignored: true });

  const email = String(sale?.customer?.email ?? sale?.customer_email ?? "").trim().toLowerCase();
  const status = String(sale?.status ?? "").toLowerCase();
  const rawAmount = sale?.amount ?? sale?.amount_cents ?? sale?.total_amount ?? sale?.total;
  const amount = typeof rawAmount === "string"
    ? Number(rawAmount.replace(",", "."))
    : Number(rawAmount);
  const cents = Number.isFinite(amount)
    ? Math.round(amount > 1000 ? amount : amount * 100)
    : 0;
  const selected = PLANS[cents];
  const paymentMethod = String(
    sale?.paymentMethod ?? sale?.payment_method ?? sale?.payment_type ?? sale?.method ?? "Não informado",
  ).slice(0, 80);

  if (!paymentId || !/^\S+@\S+\.\S+$/.test(email)) {
    return reply({ error: "Pedido sem ID ou e-mail válido" }, 400);
  }
  if (status !== "paid") return reply({ received: true, ignored: true, status });
  if (!selected) return reply({ error: "Valor não corresponde a nenhum plano Fornece Cloud" }, 409);

  const { data: prior, error: lookupError } = await supabase
    .from("payment_orders")
    .select("id, status, auth_user_id, activation_allowed, access_email_sent_at, paid_at, expires_at")
    .eq("provider", "cakto")
    .eq("provider_payment_id", paymentId)
    .maybeSingle();

  if (lookupError) return reply({ error: "Falha ao consultar pedido" }, 500);
  if (prior && ["refunded", "chargeback", "canceled"].includes(prior.status)) {
    return reply({ received: true, ignored: true, reason: "order_already_closed" });
  }

  const paidAt = prior?.paid_at ? new Date(prior.paid_at) : new Date();
  const calculatedExpiry = selected.days
    ? new Date(paidAt.getTime() + selected.days * 86400000).toISOString()
    : null;
  const expiresAt = prior?.expires_at ?? calculatedExpiry;

  let orderId = prior?.id ?? null;
  if (!orderId) {
    const { data: inserted, error: insertError } = await supabase
      .from("payment_orders")
      .insert({
        email,
        plan: selected.plan,
        amount_cents: cents,
        provider: "cakto",
        provider_payment_id: paymentId,
        status: "paid",
        payment_method: paymentMethod,
        paid_at: paidAt.toISOString(),
        expires_at: expiresAt,
      })
      .select("id")
      .single();

    if (insertError) {
      const { data: raced, error: racedError } = await supabase
        .from("payment_orders")
        .select("id, status, auth_user_id, activation_allowed, access_email_sent_at, paid_at, expires_at")
        .eq("provider", "cakto")
        .eq("provider_payment_id", paymentId)
        .maybeSingle();
      if (racedError || !raced) return reply({ error: "Não foi possível registrar o pedido" }, 500);
      if (["refunded", "chargeback", "canceled"].includes(raced.status)) {
        return reply({ received: true, ignored: true, reason: "order_already_closed" });
      }
      orderId = raced.id;
    } else {
      orderId = inserted.id;
    }
  }

  let userId: string | null = prior?.auth_user_id ?? null;
  let activationAllowed = prior?.activation_allowed === true;

  if (!userId) {
    const { data: profile, error: profileLookupError } = await supabase
      .from("profiles")
      .select("user_id")
      .ilike("email", email)
      .maybeSingle();

    if (profileLookupError) return reply({ error: "Falha ao localizar conta existente" }, 500);
    if (profile?.user_id) {
      userId = profile.user_id;
      activationAllowed = false;
    } else {
      const { data: created, error: createError } = await supabase.auth.admin.createUser({
        email,
        email_confirm: true,
        password: crypto.randomUUID() + "Aa1!",
        app_metadata: { cakto_activation_pending: true },
      });

      if (!createError && created.user) {
        userId = created.user.id;
        activationAllowed = true;
      } else if (createError?.message.toLowerCase().includes("already")) {
        userId = await findAuthUserId(email);
        activationAllowed = false;
      } else {
        return reply({ error: "Pagamento confirmado, mas a criação da conta falhou" }, 500);
      }
    }
  }

  if (!userId) return reply({ error: "Pagamento confirmado, mas a conta não foi localizada" }, 500);

  const { error: profileError } = await supabase
    .from("profiles")
    .upsert({
      user_id: userId,
      email,
      plano: selected.plan,
      plano_expires_at: expiresAt,
      plano_source: "cakto",
    }, { onConflict: "user_id" });

  if (profileError) return reply({ error: "Conta criada, mas não foi possível liberar o plano " + selected.label }, 500);

  const { error: orderUpdateError } = await supabase
    .from("payment_orders")
    .update({
      email,
      plan: selected.plan,
      amount_cents: cents,
      status: "paid",
      payment_method: paymentMethod,
      paid_at: paidAt.toISOString(),
      auth_user_id: userId,
      expires_at: expiresAt,
      activation_allowed: activationAllowed,
    })
    .eq("id", orderId);

  if (orderUpdateError) return reply({ error: "Não foi possível concluir o registro do pedido" }, 500);

  let emailSent = Boolean(prior?.access_email_sent_at);
  if (activationAllowed && !emailSent && RESEND_API_KEY && RESEND_FROM) {
    emailSent = await sendActivationEmail(email, selected.label);
    if (emailSent) {
      await supabase
        .from("payment_orders")
        .update({ access_email_sent_at: new Date().toISOString() })
        .eq("id", orderId);
    }
  }

  return reply({
    received: true,
    activated: true,
    plan: selected.plan,
    expires_at: expiresAt,
    activation_required: activationAllowed,
    activation_url: activationAllowed ? ACTIVATION_URL : `${APP_URL}/login`,
    activation_email_sent: emailSent,
  });
});
