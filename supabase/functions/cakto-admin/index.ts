import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ADMIN_EMAIL = "alicegplima10@gmail.com";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Método não permitido" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return reply({ error: "Não autorizado" }, 401);

  const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const caller = authData.user;
  if (authError || !caller) return reply({ error: "Sessão inválida" }, 401);
  if ((caller.email ?? "").toLowerCase() !== ADMIN_EMAIL) return reply({ error: "Acesso restrito" }, 403);

  const body = await req.json().catch(() => ({}));
  if (body.action === "cancel") {
    const orderId = String(body.order_id ?? "");
    const reason = String(body.reason ?? "Cancelado manualmente pelo administrador").slice(0, 500);
    if (!orderId) return reply({ error: "Pedido não informado" }, 400);

    const { data: order, error: orderError } = await admin
      .from("payment_orders")
      .select("id,email,plan,status,auth_user_id,provider")
      .eq("id", orderId)
      .eq("provider", "cakto")
      .maybeSingle();
    if (orderError) return reply({ error: "Não foi possível consultar a compra" }, 500);
    if (!order) return reply({ error: "Compra não encontrada" }, 404);
    if (order.status !== "paid") return reply({ error: "Somente compras pagas e ativas podem ser encerradas" }, 409);

    const now = new Date().toISOString();
    const { error: updateError } = await admin.from("payment_orders").update({
      status: "canceled",
      cancelled_at: now,
      cancellation_reason: reason,
      activation_allowed: false,
    }).eq("id", orderId).eq("status", "paid");
    if (updateError) return reply({ error: "Não foi possível encerrar o plano" }, 500);

    if (order.auth_user_id) {
      const { data: otherOrders, error: otherError } = await admin
        .from("payment_orders")
        .select("plan,expires_at,paid_at,created_at")
        .eq("provider", "cakto")
        .eq("auth_user_id", order.auth_user_id)
        .eq("status", "paid")
        .neq("id", orderId)
        .order("created_at", { ascending: false });
      if (otherError) return reply({ error: "Plano encerrado, mas não foi possível recalcular o acesso" }, 500);

      const rank: Record<string, number> = { base: 1, pro: 2, business: 3 };
      const { data: profile, error: profileLookupError } = await admin
        .from("profiles")
        .select("plano_source")
        .eq("user_id", order.auth_user_id)
        .maybeSingle();
      if (profileLookupError) return reply({ error: "Não foi possível consultar a origem do plano" }, 500);

      // O cancelamento de uma compra Cakto não altera um plano liberado manualmente.
      if (profile?.plano_source === "cakto") {
        const active = (otherOrders ?? [])
          .filter((item) => !item.expires_at || new Date(item.expires_at).getTime() > Date.now())
          .sort((a, b) =>
            (rank[b.plan] ?? 0) - (rank[a.plan] ?? 0) ||
            new Date(b.paid_at ?? b.created_at).getTime() - new Date(a.paid_at ?? a.created_at).getTime()
          );
        const best = active[0] ?? null;
        const { error: profileError } = await admin.from("profiles")
          .update({
            plano: best?.plan ?? "gratis",
            plano_expires_at: best?.expires_at ?? null,
            plano_source: best ? "cakto" : "expired",
          })
          .eq("user_id", order.auth_user_id);
        if (profileError) return reply({ error: "Plano encerrado, mas o perfil precisa ser sincronizado" }, 500);
      }
    }

    return reply({ success: true, cancelled: true });
  }

  const { data: orders, error } = await admin
    .from("payment_orders")
    .select("id,email,plan,amount_cents,status,payment_method,provider_payment_id,created_at,paid_at,expires_at,cancelled_at,cancellation_reason,auth_user_id")
    .eq("provider", "cakto")
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) return reply({ error: "Não foi possível carregar as assinaturas" }, 500);

  const userIds = [...new Set((orders ?? []).map((item) => item.auth_user_id).filter(Boolean))] as string[];
  const profileMap = new Map<string, string>();
  if (userIds.length) {
    const { data: profiles } = await admin.from("profiles").select("user_id,display_name").in("user_id", userIds);
    for (const profile of profiles ?? []) profileMap.set(profile.user_id, profile.display_name ?? "");
  }

  const result = (orders ?? []).map((item) => ({
    ...item,
    customer_name: item.auth_user_id ? profileMap.get(item.auth_user_id) ?? null : null,
    status: item.status === "paid" && item.expires_at && new Date(item.expires_at).getTime() <= Date.now() ? "expired" : item.status,
  }));
  return reply({ orders: result, total: result.length });
});
