import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const BASE = "https://www.c7drop.com.br";
const headers = { "User-Agent": "Mozilla/5.0 (compatible; ForneceCloud/1.0)", Accept: "application/json" };
const num = (value: unknown): number | null => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const parsed = Number(String(value).replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
};
const cleanText = (value: unknown): string =>
  String(value ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET") return new Response(JSON.stringify({ ok: false, error: "Método não permitido" }), { status: 405, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const authorization = req.headers.get("Authorization") ?? "";
    const token = authorization.replace(/^Bearer\s+/i, "");
    if (!token) return new Response(JSON.stringify({ ok: false, error: "Faça login para sincronizar." }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || authData.user?.email?.toLowerCase() !== "alicegplima10@gmail.com") {
      return new Response(JSON.stringify({ ok: false, error: "Somente o administrador pode sincronizar o catálogo." }), { status: 403, headers: { ...cors, "Content-Type": "application/json" } });
    }

    const url = new URL(req.url);
    const start = Math.max(1, Number(url.searchParams.get("start") ?? "1") || 1);
    const end = Math.min(start + 4, Math.max(start, Number(url.searchParams.get("end") ?? String(start + 4)) || start + 4), 60);
    const listed: any[] = [];
    let supplierTotalPages = 0;

    for (let page = start; page <= end; page++) {
      const response = await fetch(`${BASE}/api/products?page=${page}&limit=50`, { headers });
      if (!response.ok) throw new Error(`A C7 Drop respondeu HTTP ${response.status} na página ${page}.`);
      const payload = await response.json();
      const products = Array.isArray(payload.products) ? payload.products : [];
      supplierTotalPages = Number(payload.totalPages ?? supplierTotalPages);
      if (products.length === 0) break;
      listed.push(...products);
      if (supplierTotalPages && page >= supplierTotalPages) break;
    }

    const candidates = listed.filter((item) => item?.slug && item?.name);
    const rows: Record<string, unknown>[] = [];
    let missingDetails = 0;
    let failures = 0;

    for (let offset = 0; offset < candidates.length; offset += 5) {
      const batch = candidates.slice(offset, offset + 5);
      const results = await Promise.all(batch.map(async (item) => {
        try {
          const detailResponse = await fetch(`${BASE}/api/products/${encodeURIComponent(item.slug)}`, { headers });
          if (!detailResponse.ok) return null;
          const raw = await detailResponse.json();
          const detail = raw.product ?? raw.data ?? raw;
          const images = Array.isArray(detail.images)
            ? detail.images.slice().sort((a: any, b: any) => Number(a.order ?? 0) - Number(b.order ?? 0))
                .map((entry: any) => typeof entry === "string" ? entry : entry?.url)
                .filter((entry: unknown) => typeof entry === "string" && /^https?:\/\//i.test(entry))
            : [];
          if (images.length === 0 && typeof item.image === "string" && /^https?:\/\//i.test(item.image)) images.push(item.image);

          const variants = Array.isArray(detail.variants) ? detail.variants : [];
          const dropshipping = variants.find((variant: any) => String(variant.tier ?? "").toUpperCase() === "DROPSHIPPING");
          const cost = num(dropshipping?.price) ?? num(detail.price) ?? num(item.price) ?? 0;
          const title = cleanText(detail.name ?? item.name).slice(0, 180);
          if (!title || cost <= 0) return null;

          const managed = detail.manageStock ?? item.manageStock ?? true;
          const stock = managed === false ? 100 : Math.max(0, num(detail.stock ?? item.stock) ?? 0);
          const categoryItem = detail.categories?.[0];
          const category = cleanText(categoryItem?.category?.name ?? categoryItem?.name ?? item.categories?.[0]?.name ?? "Outros");
          const slug = String(detail.slug ?? item.slug);
          // Prioriza a descrição completa cadastrada na C7 Drop.
          // shortDescription é apenas um resumo e costuma omitir marca,
          // linha, modelo e a ficha técnica do produto.
          const description = String(detail.description ?? detail.shortDescription ?? "");
          const brandValue = detail.brand?.name ?? detail.brand ?? null;
          const brand = typeof brandValue === "string" ? cleanText(brandValue) : null;
          const compareAt = num(detail.compareAtPrice ?? item.compareAtPrice);
          const rating = num(detail.avgRating);
          const reviewCount = num(detail.reviewCount);

          return {
            source: "c7drop",
            external_id: slug,
            title,
            description,
            images,
            cost_price: cost,
            suggested_price: Math.round(cost * 2 * 100) / 100,
            margin_percent: 100,
            category,
            supplier_name: "C7 Drop",
            stock_quantity: stock,
            variants,
            is_active: detail.active !== false,
            is_blocked: images.length < 3,
            brand: brand || null,
            weight: num(detail.weight),
            original_price: compareAt !== null && compareAt > cost ? compareAt : null,
            rating,
            orders_count: reviewCount,
            product_url: `${BASE}/produto/${slug}`,
            scraped_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          } as Record<string, unknown>;
        } catch (error) {
          console.error("[scrape-c7drop] falha no produto", item.slug, error);
          failures++;
          return null;
        }
      }));
      for (let i = 0; i < results.length; i++) {
        if (results[i]) rows.push(results[i]!);
        else missingDetails++;
      }
    }

    const ids = rows.map((row) => String(row.external_id));
    const existing = new Set<string>();
    const existingBlocks = new Set<string>();
    for (let offset = 0; offset < ids.length; offset += 200) {
      const part = ids.slice(offset, offset + 200);
      if (!part.length) continue;
      const { data, error } = await supabase.from("catalog_products")
        .select("external_id,is_blocked").eq("source", "c7drop").in("external_id", part);
      if (error) throw error;
      for (const row of data ?? []) {
        existing.add(String(row.external_id));
        if (row.is_blocked) existingBlocks.add(String(row.external_id));
      }
    }

    for (const row of rows) {
      if (existingBlocks.has(String(row.external_id))) row.is_blocked = true;
    }

    let inserted = 0;
    let updated = 0;
    for (let offset = 0; offset < rows.length; offset += 100) {
      const batch = rows.slice(offset, offset + 100);
      const { error } = await supabase.from("catalog_products").upsert(batch, { onConflict: "external_id" });
      if (error) throw error;
      for (const row of batch) {
        if (existing.has(String(row.external_id))) updated++;
        else inserted++;
      }
    }

    return new Response(JSON.stringify({
      ok: true, mode: "full", start_page: start, end_page: end,
      supplier_total_pages: supplierTotalPages, total_scraped: listed.length,
      processed: rows.length, inserted, updated, missing_details: missingDetails, failures,
      ran_at: new Date().toISOString(),
    }), { headers: { ...cors, "Content-Type": "application/json" } });
  } catch (error) {
    console.error("[scrape-c7drop] erro fatal", error);
    return new Response(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }), {
      status: 500, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});