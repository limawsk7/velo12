import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { supabase, withFreshSupabaseSession } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import {
  Heart,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ExternalLink,
  FilePlus2,
  PackagePlus,
  BadgeDollarSign,
  Boxes,
  Factory,
  PackageCheck,
  Scale,
  ShieldCheck,
  Tag,
} from "lucide-react";
import { formatPrice } from "@/components/dashboard/ProductCard";
import ImportProductModal from "@/components/dashboard/ImportProductModal";
import { getPremiumActionButtonStyle } from "@/components/PremiumActionButton";
import { getActiveStore } from "@/components/dashboard/FirstStoreOnboarding";
import { veloToast } from "@/components/ui/velo-toast";
import { marcarProdutoEscolhido } from "@/lib/primeiroProduto";
import { displayOrdersCountFor, displayRatingFor } from "@/lib/catalogFilters";
import { proxyImageList } from "@/lib/imageProxy";
import { useCatalogFavorites } from "@/hooks/useCatalogFavorites";
import { useAuth } from "@/contexts/AuthContext";
import { trackMobileHomeEvent } from "@/lib/mobileHomeTracking";
import { getProductPricingEstimate } from "@/lib/productPricing";

const FAQItem = ({ question, answer }: { question: string; answer: string }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="overflow-hidden rounded-[16px] border border-white/15 bg-white transition-colors hover:border-black/20">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between px-5 py-4 text-left text-[14px] font-semibold text-[#F9FAFB]"
      >
        <span>{question}</span>
        <ChevronDown
          size={16}
          className={`text-[#9CA3AF] transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      </button>
      <div className={`overflow-hidden px-5 transition-all duration-300 ${open ? "max-h-40 pb-5 opacity-100" : "max-h-0 opacity-0"}`}>
        <p className="max-w-3xl text-[13px] leading-6 text-[#AAB4C3]">{answer}</p>
      </div>
    </div>
  );
};

// ============================================================
// Tipo local — inclui galeria de imagens
// ============================================================
type DetailedProduct = {
  id: string;
  title: string;
  category: string;
  price: number; // preco de custo
  suggestedPrice: number; // preco sugerido de venda
  originalPrice: number | null;
  images: string[];
  product_url: string | null;
  supplier_name: string | null;
  description: string | null;
  rating: number | null;
  stockQuantity: number | null;
  ordersCount: number | null;
  marginPercent: number;
  weight: number | null;
  brand: string | null;
  model: string | null;
  source: string | null;
};

type CatalogProductRow = Database["public"]["Tables"]["catalog_products"]["Row"];

const FALLBACK_IMG =
  "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&h=800&fit=crop";

function extractImages(raw: unknown): string[] {
  if (!raw) return [];
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw);
    } catch {
      return proxyImageList([raw]);
    }
  }
  if (!Array.isArray(arr)) return [];
  const list = arr.filter((url): url is string => typeof url === "string" && url.length > 0);
  return proxyImageList(list);
}

function mapProduct(p: CatalogProductRow): DetailedProduct {
  const imgs = extractImages(p.images);
  const cost = p.cost_price || 0;
  const suggested = getProductPricingEstimate(cost, p.suggested_price).suggestedSalePrice;
  const storedOrdersCount = typeof p.orders_count === "number" ? p.orders_count : 0;
  const supplierLabel =
    p.source === "aliexpress"
      ? "AliExpress"
      : p.supplier_name ?? (p.source === "c7drop" ? "C7 Drop" : null);
  return {
    id: p.id,
    title: p.title || "Produto sem nome",
    category: p.category || "Produto",
    price: cost,
    suggestedPrice: suggested,
    originalPrice:
      p.original_price && p.original_price > suggested
        ? Number(p.original_price)
        : suggested && cost && suggested > cost
        ? null
        : null,
    images: imgs.length > 0 ? imgs : [FALLBACK_IMG],
    product_url: p.product_url ?? null,
    supplier_name: supplierLabel,
    description: p.description ?? null,
    rating: displayRatingFor(p.id),
    stockQuantity: typeof p.stock_quantity === "number" ? p.stock_quantity : null,
    ordersCount: Math.max(storedOrdersCount, displayOrdersCountFor(p.id)),
    marginPercent: typeof p.margin_percent === "number" ? p.margin_percent : 0,
    weight: typeof p.weight === "number" ? p.weight : null,
    brand: p.brand ?? null,
    model: p.model ?? null,
    source: p.source ?? null,
  };
}

// ============================================================
// Página
// ============================================================
// Altura máxima da descrição do fornecedor antes de recolher com "Expandir descrição".
const DESC_COLLAPSED_MAX = 340;

const PRODUCT_IMPORT_BUTTON_STYLE = getPremiumActionButtonStyle({
  background: "linear-gradient(180deg,#4F83F8 0%,#2563EB 62%,#1D4ED8 100%)",
});

const formatCategoryLabel = (category: string | null | undefined) =>
  category ? category.charAt(0).toUpperCase() + category.slice(1).toLowerCase() : "Produto";

const formatWeight = (weight: number | null) => {
  if (typeof weight !== "number" || Number.isNaN(weight) || weight <= 0) return "Não informado";
  return weight >= 1 ? `${weight.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg` : `${Math.round(weight * 1000)} g`;
};

const CatalogoProductDetailPage = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const pageRef = useRef<HTMLDivElement>(null);
  const openedAt = useRef(Date.now());
  const trackedDepths = useRef(new Set<number>());
  const [product, setProduct] = useState<DetailedProduct | null>(null);

  // Abrir a ficha de um produto conclui o passo "Escolher um produto" do Início no celular.
  useEffect(() => {
    if (user?.id && product?.id) marcarProdutoEscolhido(user.id);
  }, [user?.id, product?.id]);
  const [related, setRelated] = useState<DetailedProduct[]>([]);
  const [activeImg, setActiveImg] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { favoritedIds, toggleFavorite } = useCatalogFavorites();
  const [relatedIndex, setRelatedIndex] = useState(0);
  const [rawProduct, setRawProduct] = useState<CatalogProductRow | null>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [showSalesPageSoon, setShowSalesPageSoon] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [descOverflows, setDescOverflows] = useState(false);
  const descRef = useRef<HTMLDivElement>(null);

  // O Atlas manda o usuário para cá com ?publicar=1 no fim do guia de iniciante:
  // o modal de publicação abre sozinho para ele não ter que procurar o botão.
  useEffect(() => {
    if (!rawProduct) return;
    const querPublicar = new URLSearchParams(window.location.search).get("publicar");
    if (querPublicar === "1") setIsImportModalOpen(true);
  }, [rawProduct]);

  // Ao trocar de produto, volta a descrição para o estado recolhido.
  useEffect(() => {
    setDescExpanded(false);
  }, [product?.description]);


  // Decide se o botão "Expandir descrição" precisa aparecer. scrollHeight reflete a
  // altura real do conteúdo mesmo com o clamp de max-height aplicado. Medimos de forma
  // PONTUAL (imediato + rAF + timeout para fontes/layout tardio) e em resize — NUNCA
  // com ResizeObserver no próprio elemento, pois o clamp muda o tamanho dele e criaria
  // um loop infinito de medição/setState.
  // Callback ref: dispara exatamente quando o nó da descrição é anexado ao DOM
  // (garante que o elemento existe — um useEffect podia rodar antes do nó montar).
  // O nó medido NÃO é clampado (o clamp fica no wrapper pai), então scrollHeight é a
  // altura real do conteúdo e medir aqui é seguro/estável.
  const measureDescNode = useCallback((node: HTMLDivElement | null) => {
    descRef.current = node;
    if (node) setDescOverflows(node.scrollHeight > DESC_COLLAPSED_MAX + 24);
  }, []);

  // Re-mede em resize da janela (a largura muda a altura do texto).
  useEffect(() => {
    const measure = () => {
      const el = descRef.current;
      if (el) setDescOverflows(el.scrollHeight > DESC_COLLAPSED_MAX + 24);
    };
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const fetchData = async () => {
      if (!id) return;
      setLoading(true);
      setError(null);
      setActiveImg(0);
      try {
        const { data, error: e } = await withFreshSupabaseSession(() =>
          supabase
            .from("catalog_products")
            .select("*")
            .eq("id", id)
            .single(),
        );
        if (e) throw e;
        if (!data) throw new Error("Produto não encontrado.");

        const mapped = mapProduct(data);
        setProduct(mapped);
        setRawProduct(data);

        const { data: rel } = await withFreshSupabaseSession(() =>
          supabase
            .from("catalog_products")
            .select("*")
            .eq("is_active", true)
            .eq("is_blocked", false)
            .neq("id", id)
            .eq("category", data.category || "")
            .limit(12),
        );
        if (rel && rel.length > 0) {
          setRelated(rel.map(mapProduct));
        } else {
          const { data: fb } = await withFreshSupabaseSession(() =>
            supabase
              .from("catalog_products")
              .select("*")
              .eq("is_active", true)
              .eq("is_blocked", false)
              .neq("id", id)
              .limit(12),
          );
          if (fb) setRelated(fb.map(mapProduct));
        }
      } catch (err) {
        console.error(err);
        if (!cancelled) setError("Não foi possível carregar os detalhes do produto.");
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchData();
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (!id || !product?.id || !user?.id) return;
    openedAt.current = Date.now();
    trackedDepths.current.clear();
    trackMobileHomeEvent(user.id, "product_detail_view", { productId: id });

    const scrollContainer = pageRef.current?.closest("main");
    const onScroll = () => {
      if (!(scrollContainer instanceof HTMLElement)) return;
      const available = scrollContainer.scrollHeight - scrollContainer.clientHeight;
      if (available <= 0) return;
      const depth = Math.min(100, Math.round((scrollContainer.scrollTop / available) * 100));
      [25, 50, 75, 100].forEach((threshold) => {
        if (depth >= threshold && !trackedDepths.current.has(threshold)) {
          trackedDepths.current.add(threshold);
          trackMobileHomeEvent(user.id, "product_detail_scroll", { productId: id, detail: String(threshold) });
        }
      });
    };
    scrollContainer?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollContainer?.removeEventListener("scroll", onScroll);
      trackMobileHomeEvent(user.id, "product_detail_exit", {
        productId: id,
        elapsedMs: Date.now() - openedAt.current,
        detail: String(Math.max(0, ...trackedDepths.current)),
      });
    };
  }, [id, product?.id, user?.id]);

  const relatedWindow = useMemo(() => {
    if (related.length === 0) return [];
    return Array.from({ length: Math.min(4, related.length) }, (_, o) => related[(relatedIndex + o) % related.length]);
  }, [related, relatedIndex]);



  if (loading) {
    return (
      <div className="-m-5 min-h-[calc(100%+2.5rem)] w-[calc(100%+2.5rem)] bg-white p-6 text-[#F9FAFB] sm:-m-6 sm:min-h-[calc(100%+3rem)] sm:w-[calc(100%+3rem)] sm:p-8 lg:-m-7 lg:min-h-[calc(100%+3.5rem)] lg:w-[calc(100%+3.5rem)] lg:p-10">
        <div className="mx-auto grid max-w-[1200px] gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
          {/* GALERIA (miniaturas verticais + imagem principal) */}
          <div className="flex animate-pulse gap-4">
            <div className="flex w-[48px] shrink-0 flex-col gap-2">
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="h-[48px] w-[48px] rounded-[8px] bg-[#f3f4f6]" />
              ))}
            </div>
            <div className="aspect-square min-w-0 flex-1 rounded-[8px] bg-[#f3f4f6]" />
          </div>
          {/* INFORMAÇÕES */}
          <div className="animate-pulse">
            <div className="h-4 w-28 rounded-full bg-[#eef0f3]" />
            <div className="mt-4 h-7 w-4/5 rounded-full bg-[#eef0f3]" />
            <div className="mt-3 h-7 w-3/5 rounded-full bg-[#eef0f3]" />
            <div className="mt-6 h-10 w-44 rounded-full bg-[#eef0f3]" />
            <div className="mt-8 space-y-3 border-t border-white/15 pt-6">
              <div className="h-4 w-40 rounded-full bg-[#eef0f3]" />
              <div className="h-4 w-32 rounded-full bg-[#eef0f3]" />
            </div>
            <div className="mt-6 space-y-2">
              <div className="h-11 w-full rounded-[9px] bg-[#2563EB]" />
              <div className="h-11 w-full rounded-[9px] bg-[#EEF4FF]" />
              <div className="h-10 w-full rounded-[9px] bg-[#eef0f3]" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="pt-6 min-h-screen p-6">
        <div className="flex h-40 flex-col items-center justify-center rounded-2xl border border-red-100 bg-red-50/50 p-6 text-center text-red-600 max-w-xl mx-auto">
          <p className="font-medium">{error || "Produto não encontrado."}</p>
          <Link
            to="/dashboard/catalogo"
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white"
          >
            <ArrowLeft size={14} />
            Voltar ao Catálogo
          </Link>
        </div>
      </div>
    );
  }

  const gallery = product.images;
  const pricing = getProductPricingEstimate(product.price, product.suggestedPrice);
  // A página mostra apenas o custo real do fornecedor. Preço sugerido e margem
  // só entram na conversa no modal de publicação, onde o lojista define o preço
  // de venda de verdade. Ao lado do preço fica o selo de tendência de publicações
  // (quantos vendedores da Velo estão publicando este produto).

  const favorited = favoritedIds.includes(product.id);
  const categoryLabel = formatCategoryLabel(product.category);
  const supplierLabel = product.supplier_name ?? "Fornecedor verificado";
  const productCharacteristics = [
    product.brand ? { icon: Factory, label: "Marca", value: product.brand } : null,
    product.model ? { icon: Tag, label: "Modelo", value: product.model } : null,
    product.stockQuantity !== null ? { icon: Boxes, label: "Estoque", value: `${product.stockQuantity} unidades` } : null,
    product.weight && product.weight > 0 ? { icon: Scale, label: "Peso", value: formatWeight(product.weight) } : null,
    { icon: BadgeDollarSign, label: "Quanto você paga", value: formatPrice(product.price) },
    { icon: PackageCheck, label: "Fornecedor", value: supplierLabel },
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  const openImportFlow = (origin: string) => {
    trackMobileHomeEvent(user?.id, "product_detail_action", { productId: product.id, detail: origin });
    setIsImportModalOpen(true);
  };
  const handleCreateSalesPage = () => {
    const activeStore = getActiveStore();
    if (activeStore) {
      setShowSalesPageSoon(true);
      return;
    }

    const flowProduct = {
      id: product.id,
      title: product.title,
      price: product.price,
      imageUrl: product.images[0] || FALLBACK_IMG,
    };

    try {
      sessionStorage.setItem("velo-example-product", JSON.stringify(flowProduct));
      sessionStorage.setItem("velo-example-products", JSON.stringify([flowProduct]));
    } catch {
      // O fluxo também recebe o produto via state; storage é apenas continuidade entre reloads.
    }

    navigate("/onboarding/idioma", { state: { product: flowProduct, products: [flowProduct] } });
  };

  const handleToggleFavorite = () => {
    toggleFavorite(product.id);
    if (favorited) {
      veloToast.info("Removido dos favoritos");
    } else {
      veloToast.success("Adicionado aos favoritos");
    }
  };

  return (
    <div ref={pageRef} data-velo-catalog-detail className="-m-5 shrink-0 min-h-[calc(100%+2.5rem)] w-[calc(100%+2.5rem)] bg-[#090B10] pb-4 text-[#F3F4F6] sm:-m-6 sm:min-h-[calc(100%+3rem)] sm:w-[calc(100%+3rem)] lg:-m-7 lg:min-h-[calc(100%+3.5rem)] lg:w-[calc(100%+3.5rem)] lg:pb-0">
      <div key={product.id} className="mx-auto min-h-screen w-full max-w-[1200px] animate-fade-in px-5 py-6 text-[#F3F4F6] sm:px-8 sm:py-8 lg:px-8 lg:py-10">

        {/* CABEÇALHO DA PÁGINA */}
        <div className="mb-5 hidden items-center justify-between px-2 lg:flex">
          <button
            type="button"
            onClick={() => navigate("/dashboard/catalogo")}
            className="flex items-center gap-2 text-[12px] font-semibold text-[#AAB4C3] transition-colors hover:text-[#F9FAFB]"
          >
            <ArrowLeft size={14} strokeWidth={2} />
            <span>Catálogo / {categoryLabel}</span>
          </button>
          <div className="rounded-full bg-[#F3F3F2] px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#AAB4C3]">
            {supplierLabel}
          </div>
        </div>

        {/* SEÇÃO PRINCIPAL (duas colunas) */}
        <div className="-mx-5 -mt-6 pb-4 lg:hidden">
          <section className="bg-white">
            {/*
              250px em vez de 290px: a foto do produto vem quase sempre com fundo branco e
              muita margem própria, então a altura extra só empurrava o preço para fora da
              primeira tela sem mostrar mais produto.

              Fundo branco, igual ao das fotos do fornecedor. Cheguei a usar cinza claro
              como na referência, mas ali a foto ocupa a moldura inteira; aqui ela é
              `object-contain` sobre recorte branco, então o cinza aparecia só nas laterais
              e a área ficava com duas cores de fundo em vez de uma.
            */}
            <div className="relative h-[250px] overflow-hidden bg-white">
              <div className="absolute inset-x-4 top-4 z-10 flex items-center justify-between">
                <button
                  type="button"
                  aria-label="Voltar"
                  onClick={() => navigate(-1)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-[#F9FAFB] ring-1 ring-black/[0.06] backdrop-blur-sm transition-transform active:scale-95"
                >
                  <ArrowLeft size={18} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  aria-label={favorited ? "Remover dos favoritos" : "Salvar para depois"}
                  aria-pressed={favorited}
                  onClick={handleToggleFavorite}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-[#F9FAFB] ring-1 ring-black/[0.06] backdrop-blur-sm transition-transform active:scale-95"
                >
                  <Heart size={18} strokeWidth={2} className={favorited ? "fill-red-500 text-red-500" : ""} />
                </button>
              </div>

              <img
                src={gallery[activeImg] || gallery[0] || FALLBACK_IMG}
                alt={product.title}
                className="absolute inset-0 h-full w-full object-contain"
                referrerPolicy="no-referrer"
                loading="eager"
                fetchPriority="high"
              />

              {gallery.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Imagem anterior"
                    onClick={() => setActiveImg((current) => (current - 1 + gallery.length) % gallery.length)}
                    className="absolute inset-y-14 left-0 z-[1] w-1/2"
                  />
                  <button
                    type="button"
                    aria-label="Próxima imagem"
                    onClick={() => setActiveImg((current) => (current + 1) % gallery.length)}
                    className="absolute inset-y-14 right-0 z-[1] w-1/2"
                  />

                  <button
                    type="button"
                    aria-label="Imagem anterior"
                    onClick={() => setActiveImg((current) => (current - 1 + gallery.length) % gallery.length)}
                    className="absolute left-3 top-1/2 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-[#F9FAFB] ring-1 ring-black/[0.06] backdrop-blur-sm transition-transform active:scale-95"
                  >
                    <ChevronLeft size={20} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    aria-label="Próxima imagem"
                    onClick={() => setActiveImg((current) => (current + 1) % gallery.length)}
                    className="absolute right-3 top-1/2 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-[#F9FAFB] ring-1 ring-black/[0.06] backdrop-blur-sm transition-transform active:scale-95"
                  >
                    <ChevronRight size={20} strokeWidth={2} />
                  </button>
                </>
              )}

              {gallery.length > 1 && (
                <span className="absolute bottom-4 right-4 z-10 rounded-full bg-black/55 px-2.5 py-1 text-[12px] font-bold text-white">
                  {activeImg + 1}/{gallery.length}
                </span>
              )}
            </div>
          </section>

          <section className="px-5 pt-4">
            <span className="mb-3 inline-flex rounded-full bg-[#F3F3F2] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#52525B]">
              {categoryLabel}
            </span>

            <h1 className="max-w-[340px] text-[16px] font-normal leading-[1.3] tracking-[-0.01em] text-[#F9FAFB]">
              {product.title}
            </h1>

            {/*
              Um preço só, e é o custo — o número que não muda e não depende de decisão
              nenhuma. Antes esta dobra abria com "Por quanto você pode vender" e trazia
              preço sugerido, margem e lucro: três valores derivados de uma sugestão, num
              momento em que o vendedor ainda nem decidiu publicar. A conversa de margem
              foi para o modal de publicação, que é onde ele define o preço de venda de
              verdade (ImportProductModal, passo "Precificação").
            */}
            <div className="mt-5 border-t border-white/15 pt-5">
              <p className="text-[12px] font-semibold text-[#64748B]">Preço de venda sugerido</p>
              <div className="mt-1 flex items-end justify-between gap-4">
                <span className="text-[32px] font-bold leading-none text-[#F9FAFB]">{formatPrice(pricing.suggestedSalePrice)}</span>
                <div className="text-right">
                  <p className="text-[11px] font-semibold text-[#64748B]">Sobra bruta estimada</p>
                  <p className="text-[20px] font-bold text-[#15803D]">{formatPrice(pricing.grossRemainder)}</p>
                </div>
              </div>
              <p className="mt-2 text-[12px] leading-5 text-[#64748B]">Estimativa antes das taxas do Mercado Livre, frete e impostos.</p>
              <p className="mt-2 text-[13px] text-[#52525B]">Você paga <strong className="text-[#F9FAFB]">{formatPrice(product.price)}</strong> pelo produto.</p>


              {/*
                O espaço entre o preço e os botões estava vazio. A referência preenche essa
                faixa com o que decide a compra — prazo, estoque, formas de pagamento. Aqui
                o equivalente é o que a Velo sabe do produto: estoque, fornecedor e marca,
                os mesmos campos da seção "Características" logo abaixo. Só campos reais:
                nada de prazo de entrega, que o catálogo não fornece.
              */}
              <div className="mt-5 space-y-1.5 text-[13px] leading-[1.5]">
                {product.stockQuantity !== null && product.stockQuantity > 0 ? (
                  <p className="font-semibold text-[#F9FAFB]">
                    Estoque disponível
                    <span className="font-normal text-[#AAB4C3]"> · {product.stockQuantity} unidades</span>
                  </p>
                ) : null}
                <p className="text-[#AAB4C3]">
                  Fornecedor: <span className="text-[#F9FAFB]">{supplierLabel}</span>
                </p>
                {product.brand ? (
                  <p className="text-[#AAB4C3]">
                    Marca: <span className="text-[#F9FAFB]">{product.brand}</span>
                  </p>
                ) : null}
              </div>
            </div>

            {/*
              Duas ações lado a lado, como na referência: a secundária em azul claro à
              esquerda e a principal em azul cheio à direita, ambas em retângulo com canto
              macio e sem ícone. Antes eram três botões empilhados ocupando a largura toda —
              a tela terminava numa pilha de barras iguais, sem dizer qual era a ação.

              "Ver no fornecedor" desceu para link: é consulta, não ação da tela, e a
              referência também não tem um terceiro botão.
            */}
            <div className="mt-6">
              <button
                type="button"
                onClick={() => openImportFlow("publish_primary")}
                data-dashboard-tour="produto-importar"
                className="inline-flex h-12 w-full items-center justify-center rounded-[10px] bg-[#2563EB] px-4 text-[15px] font-bold text-white transition-colors active:bg-[#1D4ED8]"
              >
                Publicar produto
              </button>
              <p className="mt-2 text-center text-[12px] text-[#64748B]">Para publicar, você precisa ter um plano ativo.</p>
              <button type="button" onClick={() => { trackMobileHomeEvent(user?.id, "product_detail_action", { productId: product.id, detail: "create_page" }); handleCreateSalesPage(); }} data-dashboard-tour="produto-criar-pagina" className="mt-2 inline-flex h-11 w-full items-center justify-center text-[13px] font-semibold text-[#2563EB]">
                Criar uma página de vendas
              </button>
            </div>

            {product.product_url ? (
              <a
                href={product.product_url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackMobileHomeEvent(user?.id, "product_detail_action", { productId: product.id, detail: "supplier_link" })}
                className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#2563EB]"
              >
                Ver no fornecedor
                <ExternalLink size={14} strokeWidth={2} />
              </a>
            ) : null}
          </section>

        </div>

        <div className="hidden lg:block">
          <section className="grid min-h-[440px] grid-cols-[minmax(0,1fr)_340px] gap-8 py-6">
            <div className="flex min-w-0 gap-4">
              {/* MINIATURAS VERTICAIS (estilo Mercado Livre) */}
              <div className="flex w-[48px] shrink-0 flex-col gap-2">
                {gallery.slice(0, 7).map((src, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setActiveImg(i)}
                    onMouseEnter={() => setActiveImg(i)}
                    className={`grid h-[48px] w-[48px] place-items-center overflow-hidden rounded-[8px] border bg-white p-[3px] transition ${
                      activeImg === i ? "border-[#2563EB] ring-1 ring-[#2563EB]" : "border-black/[0.12] hover:border-black/30"
                    }`}
                    aria-label={`Ver imagem ${i + 1}`}
                  >
                    <img src={src} alt="" className="h-full w-full object-contain" referrerPolicy="no-referrer" />
                  </button>
                ))}
                {gallery.length > 7 ? (
                  <button
                    type="button"
                    onClick={() => setActiveImg(7)}
                    className="grid h-[48px] w-[48px] place-items-center rounded-[8px] border border-black/[0.12] bg-white text-[11px] font-semibold text-[#555] hover:border-black/30"
                  >
                    +{gallery.length - 7}
                  </button>
                ) : null}
              </div>

              {/* IMAGEM PRINCIPAL */}
              <div className="relative flex aspect-square min-w-0 flex-1 items-center justify-center rounded-[8px] bg-white">
                <img
                  src={gallery[activeImg] || gallery[0] || FALLBACK_IMG}
                  alt={product.title}
                  className="h-full max-h-[500px] w-full object-contain"
                  referrerPolicy="no-referrer"
                />
              </div>
            </div>

            <aside className="self-start bg-white py-2">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[12px] leading-5 text-[#8A8A86]">Novo</p>
                  <h1 className="mt-2 text-[20px] font-semibold leading-[1.18] tracking-[-0.02em] text-[#F9FAFB]">
                    {product.title}
                  </h1>
                </div>
                <button
                  type="button"
                  aria-label={favorited ? "Remover dos favoritos" : "Salvar para depois"}
                  aria-pressed={favorited}
                  onClick={handleToggleFavorite}
                  className={`mt-1 transition-colors ${favorited ? "text-red-500" : "text-[#2563EB]"}`}
                >
                  <Heart size={20} strokeWidth={1.8} className={favorited ? "fill-red-500" : ""} />
                </button>
              </div>

              {/*
                Um preço só, e é o custo real do fornecedor — nada de preço sugerido
                aqui, para não parecer que a sugestão é o preço de verdade. A sugestão
                de venda e a margem aparecem só no momento de publicar (modal de
                importação, passo de precificação).
              */}
              <div className="mt-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.11em] text-[#8A8A86]">
                  Preço do fornecedor
                </p>
                <div className="mt-1.5 flex items-center justify-between gap-3">
                  <span className="text-[32px] font-semibold leading-none tracking-[-0.04em] text-[#F9FAFB]">
                    {formatPrice(product.price)}
                  </span>
                </div>
                <p className="mt-2 text-[12px] leading-5 text-[#AAB4C3]">
                  Você define o seu preço de venda na hora de publicar.
                </p>

              </div>

              <div className="mt-5 space-y-1.5 border-t border-white/15 pt-5">
                <p className="text-[14px] font-semibold text-[#F9FAFB]">Estoque disponível</p>
                <p className="text-[13px] text-[#D1D5DB]">
                  Quantidade: <span className="font-semibold">{product.stockQuantity ?? "Não informado"}</span>
                </p>
                <p className="text-[12px] text-[#AAB4C3]">Fornecedor: {supplierLabel}</p>
              </div>

              <div className="mt-5 grid gap-2">
                <button
                  type="button"
                  onClick={() => openImportFlow("publish_desktop")}
                  data-dashboard-tour="produto-importar"
                  style={PRODUCT_IMPORT_BUTTON_STYLE}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[9px] px-5 text-[14px] font-semibold text-white transition hover:brightness-105"
                >
                  <PackagePlus size={17} strokeWidth={1.9} />
                  Publicar produto
                </button>
                <button
                  type="button"
                  onClick={handleCreateSalesPage}
                  data-dashboard-tour="produto-criar-pagina"
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[9px] bg-[#EEF4FF] px-5 text-[14px] font-semibold text-[#2563EB] transition hover:bg-[#E2ECFF]"
                >
                  <FilePlus2 size={16} strokeWidth={1.9} />
                  Criar página de vendas
                </button>
                {product.product_url ? (
                  <a
                    href={product.product_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-[9px] text-[13px] font-semibold text-[#2563EB] transition hover:bg-[#F5F9FF]"
                  >
                    Ver no fornecedor
                    <ExternalLink size={15} strokeWidth={1.8} />
                  </a>
                ) : (
                  <button
                  type="button"
                  onClick={() => veloToast.info("O fornecedor não disponibilizou um link para este produto.")}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-[9px] text-[13px] font-semibold text-[#2563EB] transition hover:bg-[#F5F9FF]"
                >
                    Ver no fornecedor
                    <ExternalLink size={15} strokeWidth={1.8} />
                  </button>
                )}
              </div>

              <div className="mt-5 space-y-2.5 border-t border-white/15 pt-4 text-[12px] leading-5 text-[#AAB4C3]">
                <p className="flex gap-2">
                  <ShieldCheck size={16} className="mt-0.5 shrink-0 text-[#00A650]" />
                  Catálogo Velo validado via {supplierLabel}.
                </p>
                <p className="flex gap-2">
                  <PackageCheck size={16} className="mt-0.5 shrink-0 text-[#3483FA]" />
                  Produto pronto para personalização antes da publicação.
                </p>
              </div>
            </aside>
          </section>
        </div>

        {/*
          No celular esta faixa vinha depois de ~104px de nada (o pb do bloco de cima mais
          o mt daqui mais o py da seção), e "Características do produto" caía fora da
          primeira tela. No desktop o respiro continua igual.
        */}
        <div className="mx-auto max-w-[820px] lg:mt-6">
        <section className="py-6 lg:py-10">
          <h2 className="text-[18px] font-normal tracking-[-0.02em] text-[#D1D5DB] lg:text-[24px]">
            Características do produto
          </h2>
          <div className="mt-5 grid gap-x-10 gap-y-4 sm:grid-cols-2 lg:mt-7 lg:gap-y-5">
            {productCharacteristics.map(({ icon: Icon, label, value }) => (
              <div key={label} className="flex items-center gap-4">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#1B2534] text-[#D1D5DB]">
                  <Icon size={18} strokeWidth={1.7} />
                </span>
                <p className="min-w-0 text-[14px] leading-5 text-[#D1D5DB]">
                  {label}: <span className="font-semibold">{value}</span>
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="border-t border-white/15 py-10">
          <h2 className="text-[18px] font-normal tracking-[-0.02em] text-[#D1D5DB] lg:text-[24px]">Descrição</h2>
          {product.description ? (
            <div className="mt-7">
              <div
                className="relative"
                style={!descExpanded && descOverflows ? { maxHeight: DESC_COLLAPSED_MAX, overflow: "hidden" } : undefined}
              >
                <div
                  ref={measureDescNode}
                  className="velo-catalog-description overflow-x-auto text-[14px] font-light leading-[1.7] text-[#D1D5DB] lg:text-[18px] lg:leading-8 prose prose-sm max-w-none [&_*]:max-w-full [&_p]:my-0 [&_p+p]:mt-5 [&_table]:!my-4 [&_table]:!w-full [&_table]:!table-fixed [&_table]:border-collapse [&_th]:border [&_th]:border-black/10 [&_th]:bg-[#1B2534] [&_th]:!w-[38%] [&_th]:px-3 [&_th]:py-2 [&_th]:text-[13px] [&_th]:font-semibold [&_th]:!text-left [&_th]:align-top [&_th]:whitespace-normal [&_th]:break-words [&_td]:border [&_td]:border-black/10 [&_td]:px-3 [&_td]:py-2 [&_td]:text-[13px] [&_td]:!text-left [&_td]:align-top [&_td]:whitespace-normal [&_td]:break-words [&_h3]:text-[16px] [&_h3]:font-semibold [&_h3]:mt-5 [&_h3]:mb-2 [&_img]:hidden"
                  dangerouslySetInnerHTML={{ __html: product.description }}
                />
                {!descExpanded && descOverflows ? (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-white via-white/90 to-transparent" />
                ) : null}
              </div>
              {descOverflows ? (
                <button
                  type="button"
                  onClick={() => setDescExpanded((v) => !v)}
                  className="mt-4 inline-flex items-center gap-1.5 text-[14px] font-medium text-[#3483FA]"
                >
                  {descExpanded ? "Recolher descrição" : "Ver descrição completa"}
                  <ChevronDown size={16} className={`transition-transform duration-200 ${descExpanded ? "rotate-180" : ""}`} />
                </button>
              ) : null}
            </div>
          ) : (
            <p className="mt-5 text-[14px] font-light leading-[1.7] text-[#D1D5DB] lg:mt-7 lg:text-[18px] lg:leading-8">
              O fornecedor ainda não disponibilizou uma descrição detalhada para este produto.
            </p>
          )}
        </section>

        {/* FAQ */}
        <section className="border-t border-white/15 py-10">
          <h2 className="mb-6 text-[19px] font-semibold tracking-[-0.04em] text-[#F9FAFB] lg:text-[26px]">
            Perguntas frequentes
          </h2>
          <div className="space-y-3">
            <FAQItem
              question="Qual o prazo de importação para minha loja?"
              answer="A importação é processada e concluída rapidamente. Assim que confirmada, o produto fica disponível na sua conta para personalização e publicação."
            />
            <FAQItem
              question="Esse produto tem garantia?"
              answer="Sim. A garantia segue a política do fornecedor de origem contra defeitos de fabricação."
            />
            <FAQItem
              question="Como funciona o frete?"
              answer="Varia conforme dimensões e origem. O valor estimado é exibido durante a etapa de publicação do anúncio."
            />
          </div>
        </section>
        </div>

        {/* RELACIONADOS */}
        {related.length > 0 && (
          <section className="mt-6 py-8">
            <div className="mb-6 flex items-center justify-between">
              <h2 className="text-[19px] font-semibold tracking-[-0.04em] text-[#F9FAFB] lg:text-[26px]">
                Produtos relacionados
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setRelatedIndex((c) => (c - 1 + related.length) % related.length)
                  }
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 text-[#F9FAFB] transition-colors hover:bg-[#F1F1F0]"
                  aria-label="Anterior"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setRelatedIndex((c) => (c + 1) % related.length)}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 text-[#F9FAFB] transition-colors hover:bg-[#F1F1F0]"
                  aria-label="Próximo"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {relatedWindow.map((p) => {
                return (
                  <Link
                    key={p.id}
                    to={`/dashboard/catalogo/${p.id}`}
                    className="group min-w-0"
                  >
                    <div className="aspect-square overflow-hidden rounded-[20px] border border-black/[0.05] bg-[#F1F1F0]">
                      <img
                        src={p.images[0]}
                        alt={p.title}
                        className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-[1.035]"
                        referrerPolicy="no-referrer"
                        loading="lazy"
                      />
                    </div>
                    <div className="mt-3">
                      <div className="line-clamp-2 text-[13px] font-semibold leading-5 text-[#F9FAFB]">{p.title}</div>
                      <div className="mt-2 flex items-center gap-2">
                        <span className="text-[15px] font-bold text-[#F9FAFB]">
                          {formatPrice(p.price)}
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

      </div>

      <ImportProductModal
        open={isImportModalOpen}
        product={rawProduct}
        onClose={() => setIsImportModalOpen(false)}
      />

      {showSalesPageSoon ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/35 px-4 backdrop-blur-[6px]">
          <div className="w-full max-w-[420px] rounded-[28px] border border-white/15 bg-white p-6 text-center shadow-[0_28px_80px_rgba(0,0,0,0.22)]">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#F4F4F3] text-[#F9FAFB]">
              <FilePlus2 size={23} strokeWidth={1.7} />
            </div>
            <h2 className="mt-5 text-[22px] font-semibold tracking-[-0.04em] text-[#F9FAFB]">
              Página de vendas individual em breve
            </h2>
            <p className="mx-auto mt-3 max-w-[320px] text-[14px] leading-6 text-[#AAB4C3]">
              Sua loja ativa foi preservada. Em breve você poderá criar uma página de vendas separada para este produto sem refazer o onboarding.
            </p>
            <button
              type="button"
              onClick={() => setShowSalesPageSoon(false)}
              className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-full bg-[#0A0A0A] px-5 text-[13px] font-semibold text-white transition hover:bg-[#202020]"
            >
              Entendi
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default CatalogoProductDetailPage;
