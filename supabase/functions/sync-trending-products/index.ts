// Sync diário: cruza os produtos mais vendidos no Mercado Livre (por categoria)
// com o custo equivalente no AliExpress e grava em `trending_products_real` +
// snapshot em `trending_products_history`.
//
// ML público (client_credentials) foi restringido: search/trends retornam 403.
// Este sync usa um access_token válido de VENDEDOR (persistido em
// `user_integrations`, platform='mercadolivre') apenas para leitura pública
// autorizada (endpoints /highlights e /products) — não altera dados do vendedor.
// O ranking usa o endpoint oficial /highlights/MLB/category/{id} (best sellers),
// e o preço é obtido via /products/{id}/items (mediana das ofertas).
//
// AliExpress: Affiliate Open Platform com assinatura HMAC-SHA256.
//
// Secrets esperados (Deno.env):
//   ALIEXPRESS_APP_KEY, ALIEXPRESS_APP_SECRET
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Buffer configurável de frete/imposto aplicado sobre o custo AliExpress convertido.
const IMPORT_COST_BUFFER_PERCENT = 30;
const USD_TO_BRL = 5.0;
const TOP_N_PER_CATEGORY = 20;
// Thresholds baixos porque títulos ML (pt-BR) x AliExpress (en) têm pouca sobreposição léxica.
const SIM_THRESHOLD_MEDIO = 0.08;
const SIM_THRESHOLD_ALTO = 0.20;

// Mapeamento categoria (label frontend) -> ML category id.
const ML_CATEGORIES: Record<string, string> = {
  "Eletrônicos": "MLB1000",
  "Games": "MLB1144",
  "Automotivo": "MLB1743",
  "Bebê": "MLB1384",
  "Beleza": "MLB1246",
  "Livros": "MLB1196",
  "Colecionáveis": "MLB1367",
  "Informática": "MLB1648",
  "Moda": "MLB1430",
  "Alimentos": "MLB1403",
  "Casa": "MLB1574",
  "Saúde": "MLB264586",
  "Ferramentas": "MLB263532",
};

const ALI_KEYWORDS: Record<string, string> = {
  "Eletrônicos": "electronics",
  "Games": "video games",
  "Automotivo": "car accessories",
  "Bebê": "baby",
  "Beleza": "beauty",
  "Livros": "books",
  "Colecionáveis": "collectibles",
  "Informática": "computer",
  "Moda": "fashion",
  "Alimentos": "food",
  "Casa": "home",
  "Saúde": "health",
  "Ferramentas": "tools",
};

const STOPWORDS = new Set([
  "de","da","do","das","dos","a","o","e","com","para","por","em","no","na",
  "the","and","for","with","of","to","in","on","um","uma","uns","umas",
]);

function normalize(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

function similarity(a: string, b: string): number {
  const ta = new Set(normalize(a));
  const tb = new Set(normalize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

// ---- ML: pega um token de vendedor válido do banco -----------------------
async function getMlSellerToken(supabase: any): Promise<string | null> {
  const { data } = await supabase
    .from("user_integrations")
    .select("access_token, expires_at")
    .eq("platform", "mercadolivre")
    .not("access_token", "is", null)
    .gt("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: false })
    .limit(1);
  const tok = data?.[0]?.access_token ?? null;
  if (!tok) console.warn("[sync-trending] nenhum ML seller token válido em user_integrations");
  return tok;
}

type HighlightEntry = {
  id: string;
  position: number;
  type: "PRODUCT" | "ITEM" | "USER_PRODUCT";
  rankingCategoryId?: string;
};

async function fetchHighlightsForCategory(categoryId: string, token: string): Promise<HighlightEntry[]> {
  const res = await fetch(
    `https://api.mercadolibre.com/highlights/MLB/category/${categoryId}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    console.warn(`[sync-trending] highlights ${categoryId} status:`, res.status);
    return [];
  }
  const data = await res.json();
  return ((data?.content ?? []) as HighlightEntry[])
    .filter((entry) => ["PRODUCT", "ITEM", "USER_PRODUCT"].includes(entry.type))
    .map((entry) => ({ ...entry, rankingCategoryId: categoryId }));
}

async function fetchHighlights(categoryId: string, token: string): Promise<HighlightEntry[]> {
  // Primeiro tenta a categoria principal. Se não houver ranking, consulta
  // subcategorias reais e agrega os melhores colocados de cada uma.
  const direct = await fetchHighlightsForCategory(categoryId, token);
  if (direct.length) return direct.slice(0, TOP_N_PER_CATEGORY);

  const categoryResponse = await fetch(`https://api.mercadolibre.com/categories/${categoryId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!categoryResponse.ok) return [];
  const categoryData = await categoryResponse.json();
  const children = (categoryData?.children_categories ?? [])
    .slice()
    .sort((a: any, b: any) => Number(b.total_items_in_this_category ?? 0) - Number(a.total_items_in_this_category ?? 0))
    .slice(0, 8);

  const childResults = await Promise.all(
    children.map((child: any) => fetchHighlightsForCategory(String(child.id), token)),
  );
  const unique = new Map<string, HighlightEntry>();
  for (const entry of childResults.flat()) {
    const previous = unique.get(entry.id);
    if (!previous || entry.position < previous.position) unique.set(entry.id, entry);
  }
  return Array.from(unique.values())
    .sort((a, b) => a.position - b.position)
    .slice(0, TOP_N_PER_CATEGORY);
}

type MlProduct = {
  id: string;
  name: string;
  pictures?: Array<{ url?: string }>;
  attributes?: Array<{ id?: string; value_name?: string }>;
  domain_id?: string;
  sold_quantity?: number;
  available_quantity?: number;
  price?: number;
  currency_id?: string;
  permalink?: string;
  buy_box_winner?: { price?: number; currency_id?: string; sold_quantity?: number } | null;
  buy_box_winner_price_range?: { min?: { price?: number; currency_id?: string }; max?: { price?: number; currency_id?: string } } | null;
};

async function fetchProduct(productId: string, token: string): Promise<MlProduct | null> {
  const res = await fetch(`https://api.mercadolibre.com/products/${productId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    console.error(`[sync-trending] product ${productId} status:`, res.status);
    return null;
  }
  const product = await res.json();
  if (!product?.name) console.warn(`[sync-trending] product ${productId} sem nome; campos:`, Object.keys(product ?? {}));
  return product;
}

async function fetchUserProduct(productId: string, token: string): Promise<MlProduct | null> {
  const res = await fetch(`https://api.mercadolibre.com/user-products/${productId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    console.error(`[sync-trending] user product ${productId} status:`, res.status);
    return null;
  }
  const product = await res.json();
  const name = product?.family_name ?? product?.name ?? product?.title;
  if (!name) return null;
  return {
    id: product.id ?? productId,
    name,
    pictures: (product.pictures ?? []).map((picture: any) => ({ url: picture.secure_url ?? picture.url ?? picture })),
    attributes: product.attributes ?? [],
    available_quantity: typeof product.available_quantity === "number" ? product.available_quantity : undefined,
    price: Number(product.price ?? 0),
    currency_id: product.currency_id,
    permalink: product.permalink,
  };
}

async function fetchItem(itemId: string, token: string): Promise<MlProduct | null> {
  const res = await fetch(`https://api.mercadolibre.com/items/${itemId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    console.error(`[sync-trending] item ${itemId} status:`, res.status);
    return null;
  }
  const item = await res.json();
  if (!item?.title) return null;
  return {
    id: item.id, name: item.title,
    pictures: (item.pictures ?? []).map((picture: any) => ({ url: picture.secure_url ?? picture.url })),
    attributes: item.attributes ?? [], sold_quantity: Number(item.sold_quantity ?? 0),
    available_quantity: Number(item.available_quantity ?? 0), price: Number(item.price ?? 0),
    currency_id: item.currency_id, permalink: item.permalink,
  };
}

function extractBrand(p: MlProduct): string | null {
  const a = p.attributes?.find((x) => x.id === "BRAND");
  return a?.value_name ?? null;
}

function extractImages(p: MlProduct): string[] {
  return (p.pictures ?? [])
    .map((x) => (x.url ?? "").replace("http://", "https://"))
    .filter(Boolean);
}

// ---- AliExpress ----------------------------------------------------------
async function aliexpressSign(params: Record<string, string>, secret: string): Promise<string> {
  const sorted = Object.keys(params).sort().map((k) => `${k}${params[k]}`).join("");
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(sorted));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

type AliCandidate = { product_id: string; title: string; price_usd: number; url: string };

async function searchAliexpress(keywords: string): Promise<AliCandidate[]> {
  const appKey = Deno.env.get("ALIEXPRESS_APP_KEY") ?? "531606";
  const appSecret = Deno.env.get("ALIEXPRESS_APP_SECRET") ?? "";
  if (!appSecret) return [];
  const timestamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const params: Record<string, string> = {
    method: "aliexpress.affiliate.product.query",
    app_key: appKey,
    timestamp,
    format: "json",
    v: "2.0",
    sign_method: "hmac-sha256",
    keywords,
    target_currency: "USD",
    target_language: "EN",
    tracking_id: "wuilli",
    page_no: "1",
    page_size: "20",
    sort: "SALE_PRICE_ASC",
  };
  params.sign = await aliexpressSign(params, appSecret);
  const url = new URL("https://api-sg.aliexpress.com/sync");
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  try {
    const res = await fetch(url.toString());
    if (!res.ok) return [];
    const data = await res.json();
    const arr = data?.aliexpress_affiliate_product_query_response?.resp_result?.result?.products?.product ?? [];
    return arr.map((p: any) => ({
      product_id: String(p.product_id ?? p.item_id ?? ""),
      title: String(p.product_title ?? ""),
      price_usd: parseFloat(p.target_sale_price ?? p.sale_price ?? "0"),
      url: p.promotion_link ?? p.product_detail_url ?? "",
    })).filter((c: AliCandidate) => c.product_id && c.price_usd > 0);
  } catch (e) {
    console.error("[sync-trending] AliExpress search error:", e);
    return [];
  }
}

function pickBestAliMatch(mlTitle: string, candidates: AliCandidate[]): { c: AliCandidate; score: number } | null {
  let best: { c: AliCandidate; score: number } | null = null;
  for (const c of candidates) {
    const s = similarity(mlTitle, c.title);
    if (!best || s > best.score) best = { c, score: s };
  }
  return best;
}

// ---- Handler -------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const authorization = req.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: adminRole, error: roleError } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", authData.user.id)
    .eq("role", "admin")
    .limit(1);
  if (roleError || !adminRole?.length) {
    return new Response(JSON.stringify({ ok: false, error: "forbidden" }), {
      status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Evita repetir a coleta pesada em toda abertura da página.
  const freshnessCutoff = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
  const [latestRanked, latestTrend] = await Promise.all([
    supabase.from("trending_products_real").select("updated_at").not("rank_position", "is", null).order("updated_at", { ascending: false }).limit(1),
    supabase.from("trending_search_trends").select("collected_at").order("collected_at", { ascending: false }).limit(1),
  ]);
  const rankingFresh = !!latestRanked.data?.[0]?.updated_at && latestRanked.data[0].updated_at >= freshnessCutoff;
  const trendsFresh = !!latestTrend.data?.[0]?.collected_at && latestTrend.data[0].collected_at >= freshnessCutoff;
  if (rankingFresh && trendsFresh) {
    return new Response(JSON.stringify({ ok: true, skipped: true, reason: "ranking_recently_synced" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const started = Date.now();
  const summary: Record<string, any> = { categories: {}, errors: [] };

  const token = await getMlSellerToken(supabase);
  if (!token) {
    return new Response(JSON.stringify({
      ok: false,
      error: "no_ml_seller_token",
      hint: "Nenhum access_token válido em user_integrations (platform=mercadolivre). Reconecte um vendedor ML.",
    }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  console.log("[sync-trending] ML seller token: ok");

  const todayIso = new Date().toISOString().slice(0, 10);

  // API oficial de tendências da semana: 10 buscas em crescimento, 20 mais desejadas e 20 populares.
  for (const [catLabel, mlCatId] of Object.entries(ML_CATEGORIES)) {
    try {
      const response = await fetch(`https://api.mercadolibre.com/trends/MLB/${mlCatId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        summary.errors.push({ category: catLabel, stage: "weekly_trends_unavailable", status: response.status });
        continue;
      }
      const terms = await response.json();
      const rows = (Array.isArray(terms) ? terms : []).map((term: any, index: number) => ({
        keyword: String(term.keyword ?? "").trim(),
        category: catLabel,
        category_id: mlCatId,
        trend_group: index < 10 ? "fastest_growing" : index < 30 ? "most_wanted" : "most_popular",
        source_url: term.url ?? null,
        collected_at: new Date().toISOString(),
      })).filter((term: any) => term.keyword);
      if (rows.length) {
        const { error } = await supabase.from("trending_search_trends")
          .upsert(rows, { onConflict: "keyword,category_id,trend_group" });
        if (error) summary.errors.push({ category: catLabel, stage: "save_weekly_trends", error: error.message });
      }
      summary.weekly_trends = (summary.weekly_trends ?? 0) + rows.length;
    } catch (error) {
      summary.errors.push({ category: catLabel, stage: "weekly_trends", error: String(error) });
    }
  }


  // Tendências oficiais da última semana: 10 em crescimento, 20 mais buscadas,
  // 20 mais populares. São termos de busca, não vendas de produtos.
  for (const [catLabel, mlCatId] of Object.entries(ML_CATEGORIES)) {
    try {
      const trendResponse = await fetch(`https://api.mercadolibre.com/trends/MLB/${mlCatId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!trendResponse.ok) {
        summary.errors.push({ category: catLabel, stage: "weekly_trends_unavailable", status: trendResponse.status });
        continue;
      }
      const terms = await trendResponse.json();
      const rows = (Array.isArray(terms) ? terms : []).map((term: any, index: number) => ({
        keyword: String(term.keyword ?? "").trim(),
        category: catLabel,
        category_id: mlCatId,
        trend_group: index < 10 ? "fastest_growing" : index < 30 ? "most_wanted" : "most_popular",
        source_url: term.url ?? null,
        collected_at: new Date().toISOString(),
      })).filter((term: any) => term.keyword);
      if (rows.length) {
        const { error: trendError } = await supabase.from("trending_search_trends")
          .upsert(rows, { onConflict: "keyword,category_id,trend_group" });
        if (trendError) summary.errors.push({ category: catLabel, stage: "save_weekly_trends", error: trendError.message });
      }
      summary.weekly_trends = (summary.weekly_trends ?? 0) + rows.length;
    } catch (trendError) {
      summary.errors.push({ category: catLabel, stage: "weekly_trends", error: String(trendError) });
    }
  }

  for (const [catLabel, mlCatId] of Object.entries(ML_CATEGORIES)) {
    try {
      const highlights = await fetchHighlights(mlCatId, token);
      if (highlights.length === 0) {
        summary.categories[catLabel] = { count: 0 };
        continue;
      }

      const aliCandidates = await searchAliexpress(ALI_KEYWORDS[catLabel] ?? catLabel);
      let saved = 0, staged = 0;

      for (const hi of highlights) {
        try {
          const prod = hi.type === "PRODUCT" ? await fetchProduct(hi.id, token) : hi.type === "USER_PRODUCT" ? await fetchUserProduct(hi.id, token) : await fetchItem(hi.id, token);
          if (!prod || !prod.name) {
            summary.errors.push({ ml_product_id: hi.id, stage: "product_details_unavailable" });
            continue;
          }

          // O Mercado Livre bloqueou /products/{id}/items com 403 (PolicyAgent).
          // Usa o preço público que ainda vem no próprio detalhe do produto.
          const winner = prod.buy_box_winner;
          const rangeMin = prod.buy_box_winner_price_range?.min;
          const rangeMax = prod.buy_box_winner_price_range?.max;
          const winnerCurrency = winner?.currency_id ?? rangeMin?.currency_id ?? rangeMax?.currency_id ?? prod.currency_id;
          const winnerPrice = Number(winner?.price ?? rangeMin?.price ?? rangeMax?.price ?? prod.price ?? 0);
          const sellPriceBrl = winnerCurrency === "BRL" && Number.isFinite(winnerPrice) && winnerPrice > 0
            ? +winnerPrice.toFixed(2)
            : null;
          if (sellPriceBrl === null) {
            summary.errors.push({ ml_product_id: hi.id, stage: "price_not_public_but_product_kept" });
          }

          const permalink = prod.permalink ?? `https://www.mercadolivre.com.br/p/${hi.id}`;
          const images = extractImages(prod);
          const brand = extractBrand(prod);
          const actualSold = Number(winner?.sold_quantity ?? prod.sold_quantity ?? 0);
          const soldTotal = actualSold > 0 ? Math.round(actualSold) : 0;
          const soldMonthEstimate = 0;

          let match = pickBestAliMatch(prod.name, aliCandidates);

          // Fallback: se match fraco, busca no AliExpress usando os tokens do próprio produto ML.
          if (!match || match.score < SIM_THRESHOLD_ALTO) {
            const tokens = normalize(prod.name).slice(0, 3).join(" ");
            if (tokens.length >= 4) {
              const perProduct = await searchAliexpress(tokens);
              const alt = pickBestAliMatch(prod.name, perProduct);
              if (alt && (!match || alt.score > match.score)) match = alt;
            }
          }

          // O produto em alta deve aparecer mesmo quando não houver correspondência
          // confiável no AliExpress. Nesse caso, custo e margem ficam sem estimativa.
          const hasAliMatch = !!match && match.score >= SIM_THRESHOLD_MEDIO;
          const confidence = hasAliMatch
            ? (match!.score >= SIM_THRESHOLD_ALTO ? "alto" : "medio")
            : "sem_match";
          const aliCostUsd = hasAliMatch ? match!.c.price_usd : null;
          const costBrlRaw = aliCostUsd !== null ? aliCostUsd * USD_TO_BRL : null;
          const costPriceBrl = costBrlRaw !== null
            ? +(costBrlRaw * (1 + IMPORT_COST_BUFFER_PERCENT / 100)).toFixed(2)
            : null;
          const marginPercent = costPriceBrl !== null && sellPriceBrl !== null && sellPriceBrl > 0
            ? +(((sellPriceBrl - costPriceBrl) / sellPriceBrl) * 100).toFixed(2)
            : null;
          const markup = costPriceBrl !== null && costPriceBrl > 0
            ? +(sellPriceBrl / costPriceBrl).toFixed(3)
            : null;

          const { data: upserted, error: upErr } = await supabase
            .from("trending_products_real")
            .upsert({
              ml_item_id: hi.id,
              ml_permalink: permalink,
              ali_product_id: hasAliMatch ? match!.c.product_id : null,
              ali_url: hasAliMatch ? match!.c.url : null,
              title: prod.name,
              image: images[0] ?? null,
              images,
              category: catLabel,
              brand,
              sell_price_brl: sellPriceBrl,
              ali_cost_usd: aliCostUsd,
              cost_price_brl: costPriceBrl,
              margin_percent: marginPercent,
              markup,
              sold_quantity_total: soldTotal,
              sold_quantity_month_estimate: soldMonthEstimate,
              stock_quantity: typeof prod.available_quantity === "number" ? prod.available_quantity : null,
              rank_position: hi.position,
              ranking_category_id: hi.rankingCategoryId ?? mlCatId,
              ranking_type: "BEST_SELLER",
              rating: null,
              match_confidence: confidence,
              updated_at: new Date().toISOString(),
            }, { onConflict: "ml_item_id" })
            .select("id, sold_quantity_total")
            .maybeSingle();

          if (upErr || !upserted) {
            console.error("[sync-trending] upsert error:", upErr?.message);
            summary.errors.push({ ml_item_id: hi.id, err: upErr?.message });
            continue;
          }

          await supabase.from("trending_products_history").upsert({
            trending_product_id: upserted.id,
            snapshot_date: todayIso,
            sell_price_brl: sellPriceBrl,
            sold_quantity_total: soldTotal,
            margin_percent: marginPercent,
          }, { onConflict: "trending_product_id,snapshot_date" });

          saved++;
          if (!hasAliMatch) staged++;
        } catch (perItem) {
          console.error("[sync-trending] item error:", perItem);
          summary.errors.push({ ml_item_id: hi.id, err: String(perItem) });
        }
      }
      summary.categories[catLabel] = { saved, staged, total: highlights.length };
      console.log(`[sync-trending] ${catLabel}: saved=${saved} staged=${staged} total=${highlights.length}`);
    } catch (catErr) {
      console.error(`[sync-trending] categoria ${catLabel} falhou:`, catErr);
      summary.errors.push({ category: catLabel, err: String(catErr) });
    }
  }

  summary.duration_ms = Date.now() - started;
  return new Response(JSON.stringify({ ok: true, ...summary }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
