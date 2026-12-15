/**
 * c7dropBotDispatch
 * -----------------
 * Resolve o SKU do fornecedor C7Drop de cada item de um pedido do Mercado Livre
 * e grava/atualiza o pedido em `dropship_orders` (integração central do worker).
 *
 * Onde vive o SKU do fornecedor na Velo:
 *   catalog_products.variants[].sku  → SKU real usado no C7Drop (ex.: "CTR-GEM1003")
 *   catalog_products.external_id     → slug do produto no C7Drop (usado na URL)
 *   catalog_products.product_url     → link direto do produto no C7Drop
 *
 * NUNCA usamos item.seller_sku do Mercado Livre como sku_c7drop: ele é o SKU
 * interno do anúncio (slug), servindo apenas como chave de busca no catálogo.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { resolveShippingLabel } from "./mlShippingLabel.ts";
import { fetchBuyerDetails } from "./mlBuyerDetails.ts";

export interface BotOrderItem {
  sku_c7drop: string | null;
  c7drop_product_url: string | null;
  nome: string;
  quantidade: number;
  preco: number;
  ml_item_id: string | null;
  variacao: string | null;
}

export interface BotOrderPayload {
  ml_order_id: string;
  velo_seller_id: string;
  seller_email: string;
  sku_c7drop: string | null;
  c7drop_product_url: string | null;
  quantidade: number;
  itens: BotOrderItem[];
  preco_ml: number;
}

// deno-lint-ignore no-explicit-any -- estrutura crua do pedido varia por versão da API do ML
type MlOrder = any;

function normalize(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function onlyDigits(value: string | null): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits || null;
}

/** Escolhe a variante do catálogo que corresponde à variação vendida no ML. */
function pickVariantSku(
  // deno-lint-ignore no-explicit-any -- variants tem formato livre por fornecedor
  variants: any,
  variationValue: string | null,
): string | null {
  if (!Array.isArray(variants) || variants.length === 0) return null;

  if (variationValue) {
    const wanted = normalize(variationValue);
    const match = variants.find((v) =>
      normalize(v?.value) === wanted ||
      normalize(v?.name) === wanted ||
      normalize(v?.sku) === wanted
    );
    if (match?.sku) return String(match.sku);
  }

  const first = variants.find((v) => v?.sku);
  return first?.sku ? String(first.sku) : null;
}

async function findCatalogRow(
  supabase: SupabaseClient,
  { catalogProductId, sellerSku, itemTitle }: { catalogProductId: string | null; sellerSku: string | null; itemTitle: string | null },
) {
  const columns = "id, external_id, product_url, title, variants, source";

  if (catalogProductId) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(catalogProductId);
    const { data } = await supabase
      .from("catalog_products")
      .select(columns)
      .eq(isUuid ? "id" : "external_id", catalogProductId)
      .maybeSingle();
    if (data) return data;
  }

  if (sellerSku) {
    const { data } = await supabase
      .from("catalog_products")
      .select(columns)
      .eq("external_id", sellerSku)
      .maybeSingle();
    if (data) return data;
  }

  // Pedidos antigos podem não ter seller_sku nem catalog_product_id.
  // Nesses casos, tenta localizar o produto C7 pelo título real do item do ML.
  const stopWords = new Set(["para", "com", "por", "sem", "dos", "das", "uma", "preto", "branco"]);
  const tokens = String(itemTitle ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !stopWords.has(token))
    .slice(0, 5);

  if (tokens.length >= 2) {
    let query = supabase
      .from("catalog_products")
      .select(columns)
      .eq("source", "c7drop")
      .ilike("title", `%${tokens[0]}%`)
      .ilike("title", `%${tokens[1]}%`);
    if (tokens[2]) query = query.ilike("title", `%${tokens[2]}%`);
    const { data } = await query.limit(20);
    const ranked = (data ?? [])
      .map((row) => ({
        row,
        score: tokens.filter((token) =>
          normalize(row.title).includes(token) ||
          normalize(row.external_id).includes(token)
        ).length,
      }))
      .sort((a, b) => b.score - a.score);
    if (ranked[0] && ranked[0].score >= 2) return ranked[0].row;
  }

  return null;
}

/** Monta a lista de itens do pedido já com o SKU do fornecedor resolvido. */
export async function resolveC7dropItems(
  supabase: SupabaseClient,
  userId: string,
  mlOrder: MlOrder,
): Promise<BotOrderItem[]> {
  const orderItems: MlOrder[] = Array.isArray(mlOrder?.order_items) ? mlOrder.order_items : [];
  const resolved: BotOrderItem[] = [];

  for (const oi of orderItems) {
    const mlItemId = oi?.item?.id ? String(oi.item.id) : null;
    const sellerSku = String(oi?.item?.seller_sku ?? "").trim() || null;
    const quantityRaw = Number(oi?.quantity ?? 1);
    const quantidade = Number.isFinite(quantityRaw) && quantityRaw > 0 ? quantityRaw : 1;
    const precoRaw = Number(oi?.unit_price ?? 0);
    const preco = Number.isFinite(precoRaw) ? precoRaw : 0;

    let catalogProductId: string | null = null;
    let variationValue: string | null = null;
    let fallbackUrl: string | null = null;

    if (mlItemId) {
      const { data: pub } = await supabase
        .from("user_publications")
        .select("catalog_product_id, cj_product_url, variation_value")
        .eq("ml_item_id", mlItemId)
        .eq("user_id", userId)
        .maybeSingle();
      if (pub) {
        catalogProductId = (pub.catalog_product_id as string | null) ?? null;
        variationValue = (pub.variation_value as string | null) ?? null;
        fallbackUrl = (pub.cj_product_url as string | null) ?? null;
      }
    }

    // A variação vendida no ML tem prioridade sobre a da publicação
    const mlVariation = Array.isArray(oi?.item?.variation_attributes)
      ? oi.item.variation_attributes.map((a: MlOrder) => a?.value_name).filter(Boolean).join(" / ")
      : null;

    const catalog = await findCatalogRow(supabase, {
      catalogProductId,
      sellerSku,
      itemTitle: String(oi?.item?.title ?? ""),
    });
    const sku = catalog ? pickVariantSku(catalog.variants, mlVariation || variationValue) : null;

    resolved.push({
      sku_c7drop: sku,
      c7drop_product_url: (catalog?.product_url as string | null) ?? fallbackUrl,
      nome: String(catalog?.title ?? oi?.item?.title ?? "Produto"),
      quantidade,
      preco,
      ml_item_id: mlItemId,
      variacao: mlVariation || variationValue || null,
    });
  }

  return resolved;
}

export function buildBotPayload(params: {
  mlOrderId: string;
  veloSellerId: string;
  sellerEmail: string;
  itens: BotOrderItem[];
  precoMl: number;
}): BotOrderPayload {
  const { mlOrderId, veloSellerId, sellerEmail, itens, precoMl } = params;
  const first = itens[0] ?? null;

  return {
    ml_order_id: String(mlOrderId),
    velo_seller_id: veloSellerId,
    seller_email: sellerEmail,
    sku_c7drop: first?.sku_c7drop ?? null,
    c7drop_product_url: first?.c7drop_product_url ?? null,
    quantidade: itens.reduce((acc, i) => acc + i.quantidade, 0),
    itens,
    preco_ml: precoMl,
  };
}

/**
 * Grava/atualiza o pedido do Mercado Livre em `dropship_orders`, que é a
 * integração central lida pelo worker. Idempotente por `ml_order_id`.
 * Sem SKU do C7Drop, o pedido é criado mas marcado para correção manual.
 */
export async function dispatchOrderToBot(
  supabase: SupabaseClient,
  params: {
    orderId: string;
    mlOrderId: string;
    userId: string;
    mlOrder: MlOrder;
    precoMl: number;
    accessToken?: string | null;
  },
): Promise<{ dispatched: boolean; reason: string }> {
  const { orderId, mlOrderId, userId, mlOrder, precoMl, accessToken } = params;
  const mlOrderIdStr = String(mlOrderId);

  const itens = await resolveC7dropItems(supabase, userId, mlOrder);
  const missing = itens.filter((i) => !i.sku_c7drop);
  const needsManual = itens.length === 0 || missing.length > 0;

  const { data: profile } = await supabase
    .from("profiles")
    .select("email")
    .eq("user_id", userId)
    .maybeSingle();

  const payload = buildBotPayload({
    mlOrderId: mlOrderIdStr,
    veloSellerId: userId,
    sellerEmail: String(profile?.email ?? ""),
    itens,
    precoMl,
  });

  const buyer = mlOrder?.buyer ?? {};
  const addr = mlOrder?.shipping?.receiver_address ?? {};

  // CPF, telefone e e-mail reais do comprador (o pedido cru vem mascarado).
  // Sem eles o bot para no checkout da C7Drop.
  const details = await fetchBuyerDetails(supabase, {
    mlOrderId: mlOrderIdStr,
    userId,
    mlOrder,
    accessToken,
  });

  const customerName = details.name ?? (String(
    addr?.receiver_name ??
      [buyer?.first_name, buyer?.last_name].filter(Boolean).join(" ").trim() ??
      "",
  ).trim() || null);
  const customerDocument = details.document ?? onlyDigits(firstString(
    addr?.receiver_document,
    addr?.document,
    addr?.cpf,
    buyer?.identification?.number,
    buyer?.billing_info?.doc_number,
    mlOrder?.payments?.[0]?.payer?.identification?.number,
  ));
  const shippingAddress = details.receiverAddress ?? addr;

  // Etiqueta de envio do ML: se ainda não estiver disponível, o pedido é
  // gravado sem etiqueta e marcado com needs_shipping_label = true.
  const label = await resolveShippingLabel(supabase, {
    mlOrderId: mlOrderIdStr,
    userId,
    mlOrder,
    accessToken,
  });

  // A sincronização periódica chama esta função de novo para pedidos já
  // gravados. Status além de dados_completos (Pix, compra, cancelado...) é do
  // fluxo de pagamento/worker e não pode ser reaberto aqui.
  const { data: current } = await supabase
    .from("dropship_orders")
    .select("status")
    .eq("ml_order_id", mlOrderIdStr)
    .maybeSingle();
  const currentStatus = current?.status ? String(current.status) : null;
  const keepStatus = currentStatus !== null &&
    !["aguardando_dados_cliente", "dados_completos"].includes(currentStatus);

  const row = {
    ml_order_id: mlOrderIdStr,
    order_number: `ML-${mlOrderIdStr}`,
    user_id: userId,
    seller_email: payload.seller_email,
    sku_c7drop: payload.sku_c7drop,
    c7drop_product_url: payload.c7drop_product_url,
    quantidade: payload.quantidade,
    preco_ml: payload.preco_ml,
    total_amount: payload.preco_ml,
    items: payload.itens,
    ...(keepStatus ? {} : { status: needsManual ? "aguardando_dados_cliente" : "dados_completos" }),
    needs_manual_sku: needsManual,
    etiqueta_ml_url: label.url,
    etiqueta_ml_path: label.path,
    needs_shipping_label: !label.url,
    ...(label.url ? { shipping_label_wait_alerted_at: null } : {}),
    source: "mercadolivre",
    customer_name: customerName,
    customer_email: details.email ?? (buyer?.email ? String(buyer.email) : null),
    customer_phone: details.phone ?? (addr?.receiver_phone ? String(addr.receiver_phone) : null),
    customer_document: customerDocument,
    shipping_address: shippingAddress && Object.keys(shippingAddress).length > 0
      ? shippingAddress
      : null,
    metadata: { velo_order_id: orderId, payload },
  };

  // Idempotência por ml_order_id: nunca duplica o mesmo pedido.
  const { error } = await supabase
    .from("dropship_orders")
    .upsert(row, { onConflict: "ml_order_id", ignoreDuplicates: false });

  if (error) {
    console.error("[c7drop] falha ao gravar dropship_orders:", error.message);
    return { dispatched: false, reason: `dropship_upsert_error` };
  }

  // Espelha o estado no pedido original da Velo.
  await supabase
    .from("orders")
    .update({
      bot_payload: payload,
      needs_manual_sku: needsManual,
      ...(needsManual
        ? { fulfillment_status: "needs_review", fulfillment_error: "sku_c7drop_nao_mapeado" }
        : { bot_notified_at: new Date().toISOString() }),
    })
    .eq("id", orderId);

  if (!label.url) {
    console.warn(`[c7drop] pedido ${mlOrderIdStr} sem etiqueta do ML — worker deve aguardar`);
  }

  if (needsManual) {
    console.warn(`[c7drop] pedido ${mlOrderIdStr} sem sku_c7drop — correção manual`);
    return { dispatched: false, reason: "sku_c7drop_nao_mapeado" };
  }

  return { dispatched: true, reason: "ok" };
}

/**
 * Nova tentativa de obter a etiqueta de um pedido já gravado em
 * `dropship_orders`. Usado nas sincronizações periódicas: enquanto o ML não
 * gerar a etiqueta, o pedido segue com `needs_shipping_label = true`.
 */
export async function retryShippingLabel(
  supabase: SupabaseClient,
  params: {
    mlOrderId: string;
    userId: string;
    mlOrder: MlOrder;
    accessToken?: string | null;
  },
): Promise<boolean> {
  const mlOrderIdStr = String(params.mlOrderId);

  const { data: existing } = await supabase
    .from("dropship_orders")
    .select("id, needs_shipping_label")
    .eq("ml_order_id", mlOrderIdStr)
    .maybeSingle();

  if (!existing || existing.needs_shipping_label === false) return false;

  const label = await resolveShippingLabel(supabase, {
    mlOrderId: mlOrderIdStr,
    userId: params.userId,
    mlOrder: params.mlOrder,
    accessToken: params.accessToken,
  });
  if (!label.url) return false;

  await supabase
    .from("dropship_orders")
    .update({
      etiqueta_ml_url: label.url,
      etiqueta_ml_path: label.path,
      needs_shipping_label: false,
      shipping_label_wait_alerted_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", existing.id);

  return true;
}
