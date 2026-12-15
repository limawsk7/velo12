import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { dispatchOrderToBot } from "./c7dropBotDispatch.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const clientId = Deno.env.get("ML_CLIENT_ID");
  const clientSecret = Deno.env.get("ML_CLIENT_SECRET");
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !clientId || !clientSecret) {
    console.error("[ml-sync-orders] Missing server configuration");
    return json({ error: "Server configuration error" }, 500);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser();
  if (authError || !authData.user) return json({ error: "Unauthorized" }, 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: integration, error: integrationError } = await admin
    .from("user_integrations")
    .select("access_token,refresh_token,expires_at,ml_user_id")
    .eq("user_id", authData.user.id)
    .eq("platform", "mercadolivre")
    .maybeSingle();

  if (integrationError) {
    console.error("[ml-sync-orders] Integration lookup failed:", integrationError.message);
    return json({ error: "Could not load Mercado Livre connection" }, 500);
  }
  if (!integration?.access_token || !integration.ml_user_id) {
    return json({ error: "Mercado Livre account is not connected" }, 400);
  }

  let accessToken = integration.access_token as string;
  const expiresAt = integration.expires_at ? new Date(integration.expires_at).getTime() : 0;
  if (expiresAt <= Date.now() + 60_000) {
    if (!integration.refresh_token) return json({ error: "Reconnect your Mercado Livre account" }, 401);
    const refreshResponse = await fetch("https://api.mercadolibre.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret,
        refresh_token: integration.refresh_token,
      }),
    });
    const refreshed = await refreshResponse.json().catch(() => ({}));
    if (!refreshResponse.ok || !refreshed.access_token) {
      console.error("[ml-sync-orders] Token refresh failed:", refreshResponse.status, refreshed.error ?? "");
      if (refreshed.error === "invalid_grant") {
        await admin.from("user_integrations").update({
          refresh_failed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).eq("user_id", authData.user.id).eq("platform", "mercadolivre");
      }
      return json({ error: "Mercado Livre authorization expired. Reconnect the account." }, 401);
    }
    accessToken = refreshed.access_token;
    const { error: tokenSaveError } = await admin.from("user_integrations").update({
      access_token: refreshed.access_token,
      refresh_token: refreshed.refresh_token ?? integration.refresh_token,
      expires_at: new Date(Date.now() + Number(refreshed.expires_in ?? 21600) * 1000).toISOString(),
      refresh_failed_at: null, updated_at: new Date().toISOString(),
    }).eq("user_id", authData.user.id).eq("platform", "mercadolivre");
    if (tokenSaveError) {
      console.error("[ml-sync-orders] Could not save refreshed token:", tokenSaveError.message);
      return json({ error: "Could not update Mercado Livre authorization" }, 500);
    }
  }

  const body = await req.json().catch(() => ({}));
  const requestedDays = Number(body?.days ?? 120);
  const days = Number.isFinite(requestedDays) ? Math.min(Math.max(Math.floor(requestedDays), 1), 365) : 120;
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400000);
  const params = new URLSearchParams({
    seller: String(integration.ml_user_id),
    "order.date_created.from": from.toISOString(),
    "order.date_created.to": to.toISOString(),
    sort: "date_desc", limit: "50", offset: "0",
  });

  let offset = 0;
  let total = 0;
  let synced = 0;
  const matched: Array<{ id: string; title: string; date: string; amount: number }> = [];
  let dispatched = 0;
  let dispatchNeedsReview = 0;
  for (let page = 0; page < 20; page++) {
    params.set("offset", String(offset));
    const response = await fetch("https://api.mercadolibre.com/orders/search?" + params.toString(), {
      headers: { Authorization: "Bearer " + accessToken },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("[ml-sync-orders] Mercado Livre search failed:", response.status, payload.message ?? "");
      return json({ error: "Could not retrieve orders from Mercado Livre", upstream_status: response.status }, 502);
    }
    const results = Array.isArray(payload.results) ? payload.results : [];
    total = Number(payload.paging?.total ?? results.length);
    for (const order of results) {
      if (String(order.status ?? "").toLowerCase() !== "paid") continue;
      const items = Array.isArray(order.order_items) ? order.order_items : [];
      if (!items.length) continue;
      const quantity = items.reduce((sum: number, row: any) => sum + Math.max(0, Number(row.quantity ?? 0)), 0) || 1;
      const title = items.map((row: any) => String(row.item?.title ?? "Produto Mercado Livre")).join(" + ");
      const amount = Number(order.total_amount ?? order.paid_amount ?? 0);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const buyerName = order.buyer?.nickname ?? ([order.buyer?.first_name, order.buyer?.last_name].filter(Boolean).join(" ") || null);
      const orderedAt = order.date_closed ?? order.date_created ?? new Date().toISOString();
      const row = {
        user_id: authData.user.id, external_order_id: String(order.id), platform: "mercadolivre",
        product_title: title,
        product_image: items[0]?.item?.thumbnail ?? items[0]?.item?.thumbnail_url ?? null,
        buyer_name: buyerName, sale_price: amount / quantity, total_amount: amount, quantity,
        status: "paid", ordered_at: orderedAt, created_at: order.date_created ?? orderedAt,
      };
      const { data: savedOrder, error: saveError } = await admin.from("orders").upsert(row, {
        onConflict: "user_id,platform,external_order_id",
      }).select("id").single();
      if (saveError || !savedOrder?.id) {
        console.error("[ml-sync-orders] Order upsert failed:", saveError?.message ?? "missing order id");
        return json({ error: "Could not save an order", synced }, 500);
      }
      synced++;

      // Além de salvar a venda na tela, conecta o pedido à fila real de
      // dropshipping. O upsert do dispatcher é idempotente por ml_order_id.
      const dispatchResult = await dispatchOrderToBot(admin, {
        orderId: savedOrder.id,
        mlOrderId: String(order.id),
        userId: authData.user.id,
        mlOrder: order,
        precoMl: amount,
        accessToken,
      });
      if (dispatchResult.dispatched) dispatched++;
      else dispatchNeedsReview++;
      if (/carregador/i.test(title) && /(ps5|controle)/i.test(title)) {
        matched.push({ id: String(order.id), title, date: orderedAt, amount });
      }
    }
    offset += results.length;
    if (!results.length || offset >= total || results.length < 50) break;
  }
  return json({
    success: true, scanned: total, synced, dispatched, dispatch_needs_review: dispatchNeedsReview,
    days, from: from.toISOString(), to: to.toISOString(), matched_products: matched,
  });
});
