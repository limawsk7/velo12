/* eslint-disable @typescript-eslint/no-explicit-any -- As tabelas de suporte ainda não constam nos tipos gerados do Supabase; os resultados são normalizados nos tipos locais abaixo. */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  Pause,
  Play,
  Archive,
  ArrowLeft,
  Bug,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  CreditCard,
  Hash,
  HandCoins,
  Inbox,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  MonitorSmartphone,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plug,
  RefreshCcw,
  Reply,
  Copy,
  Route,
  Search,
  Send,
  Stethoscope,
  Trash2,
  UserCircle2,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { AdminShell } from "@/components/admin/AdminShell";
import { useAdminPolling } from "@/components/admin/adminLayoutContext";
import { usePageVisible } from "@/hooks/usePageVisible";
import AtlasAvatarIcon from "@/components/dashboard/AtlasAvatarIcon";
import { AdminPageLoading } from "@/components/admin/AdminPageLoading";
import { AdminLayoutContext } from "@/components/admin/adminLayoutContext";
import { veloToast as toast } from "@/components/ui/velo-toast";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { isAdminEmail } from "@/lib/adminAccess";
import { notifyTicketReplyEmail } from "@/lib/supportEmail";
import {
  buildSupportImageMessage,
  buildSupportRedirectMessage,
  buildSupportReplyMessage,
  parseSupportMessage,
  removeSupportImage,
  supportMessagePreview,
  touchSupportTicket,
  type SupportReplyReference,
  uploadSupportImage,
  validateSupportImage,
} from "@/lib/support";
import SupportImagePreview from "@/components/support/SupportImagePreview";
import SupportMessageMedia from "@/components/support/SupportMessageMedia";
import VoiceDictationButton from "@/components/support/VoiceDictationButton";
import { MlConnectedAccount, useMlAccountInfo } from "@/components/dashboard/MlConnectedAccount";

type TicketCategory = "financeiro" | "bug" | "integracao" | "conta" | "reembolso" | "outros";
type TicketView = "all" | "new" | "in_progress" | "human";
type TicketStatusFilter = "all" | "open" | "closed";
type TicketDateFilter = "all" | "today" | "7d" | "30d";
type MobileSupportPanel = "inbox" | "conversation" | "customer";

type AdminTicket = {
  id: string;
  user_id: string;
  status: "open" | "closed";
  category: TicketCategory;
  subject: string | null;
  created_at: string;
  updated_at: string;
  user_name: string | null;
  user_email: string | null;
  user_avatar_url: string | null;
  last_message: string | null;
  last_message_at: string | null;
  last_message_sender: "user" | "admin" | "ai" | null;
  message_count: number;
  has_admin_reply: boolean;
  ai_paused: boolean;
  needs_human: boolean;
  needs_human_reason: string | null;
  admin_last_seen_at: string | null;
  /** Última mensagem (não interna, não da IA) é do cliente e mais nova que a última visita do admin. */
  unread: boolean;
  previous_ticket_count?: number;
};

type SupportMessage = {
  id: string;
  ticket_id: string;
  user_id: string;
  message: string;
  sender: "user" | "admin" | "ai";
  created_at: string;
  internal?: boolean;
};

type CustomerContextData = {
  name: string | null;
  email: string | null;
  avatar_url: string | null;
  plan: string | null;
  subscription_status: string | null;
  subscription_started_at: string | null;
  cancel_at_period_end: boolean;
  current_period_end: string | null;
  customer_since: string | null;
  last_seen_at: string | null;
  payment_method: string | null;
  user_agent: string | null;
};

type DirectRefundTarget = {
  ticket: AdminTicket;
  customer: CustomerContextData;
};

type RedirectDraft = {
  ticket: AdminTicket;
  sourceMessage: SupportMessage;
  label: string;
  url: string;
  note: string;
};

const CATEGORY_META: Record<
  TicketCategory,
  { label: string; icon: LucideIcon; dot: string; badge: string }
> = {
  financeiro: {
    label: "Financeiro",
    icon: CreditCard,
    dot: "bg-[#64748b]",
    badge: "border-[#dfe4ea] bg-[#f4f6f8] text-[#596273]",
  },
  bug: {
    label: "Bug / Erro",
    icon: Bug,
    dot: "bg-[#ef5b67]",
    badge: "border-[#f5d6d9] bg-[#fff2f3] text-[#b8434d]",
  },
  integracao: {
    label: "Integração",
    icon: Plug,
    dot: "bg-[#4f7cff]",
    badge: "border-[#d9e2ff] bg-[#f1f5ff] text-[#4164c7]",
  },
  conta: {
    label: "Conta",
    icon: UserCircle2,
    dot: "bg-[#8b6ee8]",
    badge: "border-[#e4def7] bg-[#f7f4ff] text-[#7158bd]",
  },
  reembolso: {
    label: "Reembolso",
    icon: Archive,
    dot: "bg-[#e49a31]",
    badge: "border-[#f1dfbf] bg-[#fff8e9] text-[#a46a17]",
  },
  outros: {
    label: "Outros",
    icon: AlertTriangle,
    dot: "bg-[#8a8f98]",
    badge: "border-[#e2e3e5] bg-[#f5f5f5] text-[#686d76]",
  },
};

const VIEW_OPTIONS: Array<{ value: TicketView; label: string }> = [
  { value: "all", label: "Todos" },
  { value: "new", label: "Novos" },
  { value: "in_progress", label: "Em andamento" },
  { value: "human", label: "Precisa de humano" },
];

const STATUS_OPTIONS: Array<{ value: TicketStatusFilter; label: string }> = [
  { value: "all", label: "Abertos e fechados" },
  { value: "open", label: "Abertos" },
  { value: "closed", label: "Fechados" },
];

const DATE_OPTIONS: Array<{ value: TicketDateFilter; label: string }> = [
  { value: "all", label: "Todos os dias" },
  { value: "today", label: "Hoje" },
  { value: "7d", label: "7 dias" },
  { value: "30d", label: "30 dias" },
];

const REDIRECT_OPTIONS = [
  { label: "Início", url: "/dashboard" },
  { label: "Catálogo", url: "/dashboard/catalogo" },
  { label: "Pedidos", url: "/dashboard/pedidos" },
  { label: "Publicações", url: "/dashboard/publicacoes" },
  { label: "Afiliados", url: "/dashboard/afiliados" },
  { label: "Imagens com IA", url: "/dashboard/imagens-ia" },
  { label: "Lojas", url: "/dashboard/integracoes" },
  { label: "Configurações", url: "/dashboard/configuracoes" },
  { label: "Config. Perfil", url: "/dashboard/configuracoes?tab=Perfil" },
  { label: "Config. Lojas", url: "/dashboard/configuracoes?tab=Minhas%20Lojas" },
  { label: "Config. Integrações", url: "/dashboard/configuracoes?tab=Integra%C3%A7%C3%B5es" },
  { label: "Config. Plano", url: "/dashboard/configuracoes?tab=Plano" },
  { label: "Config. Notificações", url: "/dashboard/configuracoes?tab=Notifica%C3%A7%C3%B5es" },
  { label: "Config. Segurança", url: "/dashboard/configuracoes?tab=Seguran%C3%A7a" },
  { label: "Config. Suporte", url: "/dashboard/configuracoes?tab=Suporte" },
];

type FilterOption<T extends string> = {
  value: T;
  label: string;
};

const formatDateTime = (value: string | null) => {
  if (!value) return "Sem data";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Sem data";
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(date)
    .replace(".", "");
};

const relativeTime = (value: string | null) => {
  if (!value) return "Sem atividade";
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "Sem atividade";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `${minutes} min atrás`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h atrás`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "ontem" : `${days} dias atrás`;
};

const elapsedTime = (value: string | null) => {
  if (!value) return "Não informado";
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "Não informado";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (minutes < 2) return "menos de 2 minutos";
  if (minutes < 60) return `${minutes} minutos`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hora" : `${hours} horas`;
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? "1 dia" : `${days} dias`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? "1 mês" : `${months} meses`;
  const years = Math.floor(months / 12);
  return years === 1 ? "1 ano" : `${years} anos`;
};

const formatPlan = (plan: string | null) => {
  const normalized = (plan ?? "gratuito").toLowerCase();
  if (normalized === "business") return "Business";
  if (normalized === "pro") return "Pro";
  if (["base", "starter"].includes(normalized)) return "Base";
  if (["free", "gratis", "gratuito"].includes(normalized)) return "Gratuito";
  return plan || "Não informado";
};

const formatSubscriptionStatus = (status: string | null) => {
  const normalized = (status ?? "").toLowerCase();
  if (["active", "paid", "approved", "authorized"].includes(normalized)) return "Ativa";
  if (["pending", "in_process", "waiting_payment"].includes(normalized)) return "Pendente";
  if (["cancelled", "canceled", "inactive"].includes(normalized)) return "Cancelada";
  if (["past_due", "overdue"].includes(normalized)) return "Em atraso";
  return status || "Sem assinatura";
};

const formatPaymentMethod = (method: string | null) => {
  const normalized = (method ?? "").toLowerCase();
  if (!normalized) return "Não informado";
  if (normalized.includes("pix")) return "Pix";
  if (normalized.includes("credit") || normalized.includes("credito") || normalized.includes("cartao")) return "Cartão de crédito";
  if (normalized.includes("debit") || normalized.includes("debito")) return "Cartão de débito";
  if (normalized.includes("boleto")) return "Boleto";
  return method ?? "Não informado";
};

const formatDevice = (userAgent: string | null) => {
  if (!userAgent) return "Não identificado";
  if (/mobile|android|iphone|ipad|ipod|windows phone/i.test(userAgent)) return "Celular";
  return "PC";
};

const formatPreviousTickets = (count: number) => {
  if (count <= 0) return "Não";
  if (count === 1) return "Sim, 1 ticket anterior";
  return `Sim, ${count} tickets anteriores`;
};

const getInitials = (name?: string | null, email?: string | null) =>
  (name || email || "Velo")
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

type SupportTicketFilters = { search: string; status: TicketStatusFilter; view: TicketView; date: TicketDateFilter; limit: number };
type SupportTicketPage = {
  rows: AdminTicket[];
  total: number;
  openCount: number;
  counts: Record<TicketView, number>;
};
const DEFAULT_TICKET_FILTERS: SupportTicketFilters = { search: "", status: "open", view: "all", date: "all", limit: 50 };
const ticketsQueryKey = (filters: SupportTicketFilters) => ["admin-support-tickets-crm", filters] as const;

/**
 * Uma única chamada ao banco: abertos + 50 fechados mais recentes (ou todos, se
 * houver busca), já com nome/e-mail do perfil, última mensagem e contadores.
 * O histórico completo só é baixado ao abrir o ticket.
 */
const fetchSupportTickets = async (filters: SupportTicketFilters): Promise<SupportTicketPage> => {
  const { data, error } = await (supabase as any).rpc("admin_support_tickets_page", {
    p_search: filters.search || null,
    p_status: filters.status,
    p_view: filters.view,
    p_date: filters.date,
    p_limit: filters.limit,
    p_offset: 0,
  });
  if (error) throw error;
  const result = (data ?? {}) as any;
  const rows = ((result.rows ?? []) as any[]).map((ticket) => ({
    id: ticket.id,
    user_id: ticket.user_id,
    status: ticket.status,
    category: (ticket.category ?? "outros") as TicketCategory,
    subject: ticket.subject ?? null,
    created_at: ticket.created_at,
    updated_at: ticket.updated_at,
    user_name: ticket.display_name ?? null,
    user_email: ticket.email ?? null,
    user_avatar_url: ticket.avatar_url ?? null,
    last_message: ticket.last_message ? supportMessagePreview(ticket.last_message) : null,
    last_message_at: ticket.last_message_at ?? null,
    last_message_sender: ticket.last_message_sender ?? null,
    message_count: Number(ticket.message_count ?? 0),
    has_admin_reply: ticket.has_admin_reply === true,
    ai_paused: ticket.ai_paused === true,
    needs_human: ticket.needs_human === true,
    needs_human_reason: ticket.needs_human_reason ?? null,
    admin_last_seen_at: ticket.admin_last_seen_at ?? null,
    previous_ticket_count: Number(ticket.previous_ticket_count ?? 0),
    // calculado no banco (support_ticket_is_unread), mesma regra do contador do menu
    unread: ticket.unread === true,
  })) as AdminTicket[];
  const counts = result.counts ?? {};
  return {
    rows,
    total: Number(result.total ?? rows.length),
    openCount: Number(result.open_count ?? 0),
    counts: { all: Number(counts.all ?? 0), new: Number(counts.new ?? 0), in_progress: Number(counts.in_progress ?? 0), human: Number(counts.human ?? 0) },
  };
};

/** Dados pré-buscados valem 30s: passar o mouse de novo na aba não refaz a consulta. */
const PREFETCH_STALE_MS = 30_000;

/** Pré-busca usada pelo AdminLayout para a aba abrir já com os tickets. */
export const prefetchAdminData = (queryClient: QueryClient) =>
  queryClient.prefetchQuery({ queryKey: ticketsQueryKey(DEFAULT_TICKET_FILTERS), queryFn: () => fetchSupportTickets(DEFAULT_TICKET_FILTERS), staleTime: PREFETCH_STALE_MS });

const AdminSupportPage = () => {
  const pageVisible = usePageVisible();
  const polling = useAdminPolling(60_000);
  const pollingWhenVisible = pageVisible ? polling : false;
  const { user, loading } = useAuth();
  const qc = useQueryClient();
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [replyTarget, setReplyTarget] = useState<SupportReplyReference | null>(null);
  const [replyImage, setReplyImage] = useState<File | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<TicketView>("all");
  const [statusFilter, setStatusFilter] = useState<TicketStatusFilter>("open");
  const [dateFilter, setDateFilter] = useState<TicketDateFilter>("all");
  const [mobilePanel, setMobilePanel] = useState<MobileSupportPanel>("inbox");
  const [directRefundTarget, setDirectRefundTarget] = useState<DirectRefundTarget | null>(null);
  const [redirectDraft, setRedirectDraft] = useState<RedirectDraft | null>(null);

  const fallbackAdmin = isAdminEmail(user?.email);
  // dentro da moldura do admin a permissão já foi conferida pelo AdminRoute
  const verifiedAdmin = useContext(AdminLayoutContext);

  const { data: profile, isLoading: loadingProfile } = useQuery({
    queryKey: ["admin-profile", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("profiles")
        .select("role, display_name")
        .or(`id.eq.${user!.id},user_id.eq.${user!.id}`)
        .maybeSingle();
      if (error) throw error;
      return data as { role: string | null; display_name: string | null } | null;
    },
  });

  const isAdmin = verifiedAdmin || profile?.role === "admin" || fallbackAdmin;

  useEffect(() => {
    setReply("");
    setReplyTarget(null);
    setReplyImage(null);
  }, [openTicketId]);

  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [ticketLimit, setTicketLimit] = useState(50);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => setTicketLimit(50), [debouncedSearch, statusFilter, view, dateFilter]);
  const ticketFilters: SupportTicketFilters = { search: debouncedSearch, status: statusFilter, view, date: dateFilter, limit: ticketLimit };

  const { data: ticketPage, isLoading: loadingTickets } = useQuery({
    queryKey: ticketsQueryKey(ticketFilters),
    enabled: !!user?.id && isAdmin,
    queryFn: () => fetchSupportTickets(ticketFilters),
    placeholderData: (previous) => previous,
    // Reserva caso o tempo real caia; pausa com a aba escondida.
    refetchInterval: pollingWhenVisible,
    retry: false,
  });
  const tickets = useMemo(() => ticketPage?.rows ?? [], [ticketPage]);
  const visibleTickets = tickets;

  useEffect(() => {
    if (visibleTickets.length === 0) {
      setOpenTicketId(null);
      return;
    }
    // Nunca abre um ticket sozinho: abrir marca como lido, e isso só pode
    // acontecer quando o admin clica. Se o aberto saiu da lista, fecha.
    if (openTicketId && !visibleTickets.some((ticket) => ticket.id === openTicketId)) {
      setOpenTicketId(null);
    }
  }, [openTicketId, visibleTickets]);

  useEffect(() => {
    if (!openTicketId && mobilePanel !== "inbox") {
      setMobilePanel("inbox");
    }
  }, [mobilePanel, openTicketId]);

  const openTicket = useMemo(
    () => tickets.find((ticket) => ticket.id === openTicketId) ?? null,
    [openTicketId, tickets],
  );
  const previousTicketCount = openTicket?.previous_ticket_count ?? 0;

  /**
   * Marca o ticket como visto no banco (vale para todos os admins). Só é
   * chamado quando o admin clica no ticket ou responde: uma mensagem nova do
   * cliente com o ticket já aberto na tela continua acendendo a bolinha.
   */
  const markTicketSeen = useCallback(
    async (ticketId: string) => {
      const seenAt = new Date().toISOString();
      qc.setQueriesData<SupportTicketPage>({ queryKey: ["admin-support-tickets-crm"] }, (previous) =>
        previous
          ? {
              ...previous,
              rows: previous.rows.map((ticket) =>
                ticket.id === ticketId ? { ...ticket, admin_last_seen_at: seenAt, unread: false } : ticket,
              ),
            }
          : previous,
      );
      const { error } = await (supabase as any).rpc("admin_mark_support_ticket_seen", { p_ticket_id: ticketId });
      if (error) console.warn("Não foi possível marcar o ticket como visto", error);
      void qc.invalidateQueries({ queryKey: ["admin-support-unread-count"] });
    },
    [qc],
  );

  const { data: customerContext, isLoading: loadingCustomerContext } = useQuery({
    queryKey: ["admin-support-customer-context", openTicket?.user_id],
    enabled: !!openTicket?.user_id && isAdmin,
    queryFn: async (): Promise<CustomerContextData> => {
      const userId = openTicket?.user_id;
      if (!userId) throw new Error("Selecione um atendimento.");
      const { data, error } = await (supabase as any).rpc("admin_support_customer_context", {
        p_user_id: userId,
      });
      if (error) throw error;
      const context = (data ?? {}) as Partial<CustomerContextData>;
      return {
        name: context.name ?? openTicket?.user_name ?? null,
        email: context.email ?? openTicket?.user_email ?? null,
        avatar_url: context.avatar_url ?? openTicket?.user_avatar_url ?? null,
        plan: context.plan ?? null,
        subscription_status: context.subscription_status ?? null,
        subscription_started_at: context.subscription_started_at ?? null,
        cancel_at_period_end: context.cancel_at_period_end === true,
        current_period_end: context.current_period_end ?? null,
        customer_since: context.customer_since ?? null,
        last_seen_at: context.last_seen_at ?? openTicket?.last_message_at ?? openTicket?.updated_at ?? null,
        payment_method: context.payment_method ?? null,
        user_agent: context.user_agent ?? null,
      };
    },
    refetchInterval: pollingWhenVisible,
    retry: false,
  });

  const { data: messages = [], isLoading: loadingMessages } = useQuery({
    queryKey: ["admin-support-messages", openTicket?.id],
    enabled: !!openTicket?.id && isAdmin,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("support_messages")
        .select("*")
        .eq("ticket_id", openTicket!.id)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as SupportMessage[];
    },
  });

  useEffect(() => {
    if (loadingMessages) return;
    const scrollToBottom = () => chatEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    scrollToBottom();
    const frame = window.requestAnimationFrame(scrollToBottom);
    const timeout = window.setTimeout(scrollToBottom, 80);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [chatEndRef, loadingMessages, messages.length, openTicketId]);

  useEffect(() => {
    if (!isAdmin) return;
    const channel = supabase
      .channel("admin-support-crm")
      .on("postgres_changes", { event: "*", schema: "public", table: "support_tickets" }, () => {
        void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "support_messages" }, (payload) => {
        const message = payload.new as SupportMessage;
        void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
        if (payload.eventType === "INSERT") {
          qc.setQueryData<SupportMessage[]>(
            ["admin-support-messages", message.ticket_id],
            (previous = []) => (previous.some((item) => item.id === message.id) ? previous : [...previous, message]),
          );
        } else {
          void qc.invalidateQueries({ queryKey: ["admin-support-messages", message.ticket_id] });
        }
      })
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [isAdmin, qc]);

  const sendReply = useMutation({
    mutationFn: async () => {
      const trimmed = reply.trim();
      if ((!trimmed && !replyImage) || !openTicket?.id || !user?.id) return null;

      let uploadedPath: string | null = null;
      try {
        const attachment = replyImage
          ? await uploadSupportImage({ file: replyImage, ticketId: openTicket.id, userId: user.id })
          : null;
        uploadedPath = attachment?.path ?? null;
        const messageValue = replyTarget
          ? buildSupportReplyMessage({ text: trimmed, reply: replyTarget, attachment })
          : attachment
            ? buildSupportImageMessage(attachment, trimmed)
            : trimmed;
        const { data, error } = await (supabase as any)
          .from("support_messages")
          .insert({ ticket_id: openTicket.id, user_id: user.id, message: messageValue, sender: "admin" })
          .select("*")
          .single();
        if (error) throw error;
        await touchSupportTicket(openTicket.id);
        if (openTicket.needs_human) {
          await (supabase as any).from("support_tickets").update({ needs_human: false }).eq("id", openTicket.id);
        }
        return data as SupportMessage;
      } catch (error) {
        if (uploadedPath) await removeSupportImage(uploadedPath);
        throw error;
      }
    },
    onSuccess: (message) => {
      if (!message) return;
      void markTicketSeen(message.ticket_id);
      setReply("");
      setReplyTarget(null);
      setReplyImage(null);
      qc.setQueryData<SupportMessage[]>(
        ["admin-support-messages", message.ticket_id],
        (previous = []) =>
          previous.some((item) => item.id === message.id) ? previous : [...previous, message],
      );
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
      notifyTicketReplyEmail(message.ticket_id, message.id).catch((error) => {
        // A mensagem já foi salva e entregue pelo Realtime. Falha de email não
        // deve parecer falha no envio da resposta ao cliente.
        console.warn("Resposta enviada; notificação por email não concluída:", error);
      });
    },
    onError: (error) => {
      console.error(error);
      toast.error("Não foi possível enviar a resposta.");
    },
  });

  const editMessage = useMutation({
    mutationFn: async ({ message, text }: { message: SupportMessage; text: string }) => {
      const parsed = parseSupportMessage(message.message);
      const trimmed = text.trim();
      if (!trimmed && !parsed.attachment) throw new Error("A mensagem não pode ficar vazia.");
      const nextMessage = parsed.reply
        ? buildSupportReplyMessage({ text: trimmed, reply: parsed.reply, attachment: parsed.attachment })
        : parsed.attachment
          ? buildSupportImageMessage(parsed.attachment, trimmed)
          : trimmed;
      const { data, error } = await (supabase as any)
        .from("support_messages")
        .update({ message: nextMessage })
        .eq("id", message.id)
        .in("sender", ["admin", "ai"])
        .select("*");
      if (error) throw error;
      // Update que não casa nenhuma linha (filtro ou RLS) não gera erro, só volta vazio.
      if (!data?.length) throw new Error("mensagem não encontrada ou sem permissão para editá-la.");
      return data[0] as SupportMessage;
    },
    onSuccess: (updated) => {
      qc.setQueryData<SupportMessage[]>(
        ["admin-support-messages", updated.ticket_id],
        (previous = []) => previous.map((item) => (item.id === updated.id ? updated : item)),
      );
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
      toast.success("Mensagem atualizada.");
    },
    onError: (error) => {
      console.error(error);
      const detail = (error as { message?: string } | null)?.message;
      toast.error(detail ? `Não foi possível editar a mensagem: ${detail}` : "Não foi possível editar a mensagem.");
    },
  });

  const deleteMessage = useMutation({
    mutationFn: async (message: SupportMessage) => {
      const parsed = parseSupportMessage(message.message);
      const { error } = await (supabase as any)
        .from("support_messages")
        .delete()
        .eq("id", message.id)
        .eq("sender", "admin");
      if (error) throw error;
      if (parsed.attachment?.path) await removeSupportImage(parsed.attachment.path);
      return message;
    },
    onSuccess: (removed) => {
      qc.setQueryData<SupportMessage[]>(
        ["admin-support-messages", removed.ticket_id],
        (previous = []) => previous.filter((item) => item.id !== removed.id),
      );
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
      toast.success("Mensagem excluída.");
    },
    onError: () => toast.error("Não foi possível excluir a mensagem."),
  });

  const sendRedirect = useMutation({
    mutationFn: async (draft: RedirectDraft) => {
      if (!user?.id) return null;
      const label = draft.label.trim();
      const url = draft.url.trim();
      if (!label || !url.startsWith("/") || url.startsWith("//")) {
        throw new Error("Escolha uma página interna válida.");
      }

      const messageValue = buildSupportRedirectMessage({
        label,
        url,
        note: draft.note,
      });
      const { data, error } = await (supabase as any)
        .from("support_messages")
        .insert({ ticket_id: draft.ticket.id, user_id: user.id, message: messageValue, sender: "admin" })
        .select("*")
        .single();
      if (error) throw error;
      await touchSupportTicket(draft.ticket.id);
      return data as SupportMessage;
    },
    onSuccess: (message) => {
      if (!message) return;
      setRedirectDraft(null);
      qc.setQueryData<SupportMessage[]>(
        ["admin-support-messages", message.ticket_id],
        (previous = []) =>
          previous.some((item) => item.id === message.id) ? previous : [...previous, message],
      );
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
      notifyTicketReplyEmail(message.ticket_id, message.id).catch((error) => {
        console.error(error);
        toast.error(error instanceof Error ? error.message : "Atalho enviado, mas o email não foi notificado.");
      });
      toast.success("Atalho enviado.");
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Não foi possível enviar o atalho.");
    },
  });

  const closeTicket = useMutation({
    mutationFn: async () => {
      if (!openTicket?.id) return;
      const { error } = await (supabase as any)
        .from("support_tickets")
        .update({ status: "closed" })
        .eq("id", openTicket.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Ticket marcado como resolvido.");
      setOpenTicketId(null);
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
    },
    onError: () => toast.error("Não foi possível resolver o ticket."),
  });

  const toggleAi = useMutation({
    mutationFn: async () => {
      if (!openTicket?.id) return;
      const { error } = await (supabase as any)
        .from("support_tickets")
        .update({ ai_paused: !openTicket.ai_paused })
        .eq("id", openTicket.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(openTicket?.ai_paused ? "IA retomada nesta conversa." : "IA pausada nesta conversa.");
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
    },
    onError: () => toast.error("Não foi possível alterar a IA desta conversa."),
  });

  const reopenTicket = useMutation({
    mutationFn: async () => {
      if (!openTicket?.id) return;
      const { error } = await (supabase as any)
        .from("support_tickets")
        .update({ status: "open" })
        .eq("id", openTicket.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Ticket reaberto.");
      void qc.invalidateQueries({ queryKey: ["admin-support-tickets-crm"] });
    },
    onError: () => toast.error("Não foi possível reabrir o ticket."),
  });

  const directRefund = useMutation({
    mutationFn: async (target: DirectRefundTarget) => {
      const { data, error } = await supabase.functions.invoke("admin-refund-action", {
        body: {
          action: "approve",
          user_id: target.ticket.user_id,
          reason: "Reembolso direto pelo suporte",
          reason_details: `Reembolso direto confirmado no suporte pelo admin no ticket #${target.ticket.id.slice(0, 8)} para ${target.customer.email || "cliente sem e-mail"}.`,
        },
      });
      if (error || (data && data.error)) {
        // supabase-js esconde o corpo do erro atrás de "non-2xx status code";
        // aqui lemos a resposta real para mostrar o motivo ao admin.
        let detail = (data && data.error) || "";
        const response = (error as { context?: Response } | null)?.context;
        if (!detail && response && typeof response.json === "function") {
          try {
            const body = await response.clone().json();
            detail = body?.error || body?.message || "";
          } catch {
            /* corpo não é JSON */
          }
        }
        throw new Error(detail || error?.message || "Não foi possível processar o reembolso.");
      }
      return data;
    },

    onSuccess: () => {
      toast.success("Reembolso enviado para processamento.");
      void qc.invalidateQueries({ queryKey: ["admin-refunds-all"] });
      void qc.invalidateQueries({ queryKey: ["admin-subs-eligible"] });
      void qc.invalidateQueries({ queryKey: ["admin-pending-counts"] });
      void qc.invalidateQueries({ queryKey: ["admin-support-customer-context", directRefundTarget?.ticket.user_id] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Não foi possível processar o reembolso.");
    },
    onSettled: () => setDirectRefundTarget(null),
  });

  if (loading) return <AdminPageLoading message="Carregando suporte..." />;
  if (!user) return <Navigate to="/login" replace />;
  if (loadingProfile && !verifiedAdmin) return <AdminPageLoading message="Carregando suporte..." />;

  if (!isAdmin) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white p-6 text-[#181817]">
        <div className="w-full max-w-md rounded-3xl border border-[#e6e6e2] bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f2f2ef]">
            <Lock size={21} />
          </div>
          <h1 className="mt-5 text-[20px] font-bold">Acesso restrito</h1>
          <p className="mt-2 text-[14px] leading-6 text-[#777772]">Esta página é exclusiva para administradores.</p>
        </div>
      </div>
    );
  }

  return (
    <AdminShell active="support" userId={user.id} fullBleed>
      <>
        <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[#f7f7f5] lg:grid lg:grid-cols-[300px_minmax(0,1fr)_300px]">
          <MobileSupportTabs
            active={mobilePanel}
            hasTicket={!!openTicket}
            openTickets={ticketPage?.openCount ?? 0}
            onChange={setMobilePanel}
          />
          <TicketInbox
            tickets={visibleTickets}
            openCount={ticketPage?.openCount ?? 0}
            counts={ticketPage?.counts}
            hasMore={(ticketPage?.total ?? 0) > tickets.length}
            onLoadMore={() => setTicketLimit((limit) => limit + 50)}
            loading={loadingTickets}
            selectedId={openTicketId}
            onSelect={(id) => {
              setOpenTicketId(id);
              setMobilePanel("conversation");
              void markTicketSeen(id);
            }}
            search={search}
            onSearch={setSearch}
            view={view}
            onView={setView}
            statusFilter={statusFilter}
            onStatusFilter={setStatusFilter}
            dateFilter={dateFilter}
            onDateFilter={setDateFilter}
            className={mobilePanel === "inbox" ? "flex" : "hidden lg:flex"}
          />

          <ConversationPanel
            ticket={openTicket}
            messages={messages}
            loadingMessages={loadingMessages}
            reply={reply}
            setReply={setReply}
            replyTarget={replyTarget}
            onClearReplyTarget={() => setReplyTarget(null)}
            replyImage={replyImage}
            onReplyImage={(file) => {
              const validationError = validateSupportImage(file);
              if (validationError) {
                toast.error(validationError);
                return;
              }
              setReplyImage(file);
            }}
            onRemoveReplyImage={() => setReplyImage(null)}
            onSend={() => sendReply.mutate()}
            sending={sendReply.isPending}
            onResolve={() => closeTicket.mutate()}
            resolving={closeTicket.isPending}
            onReopen={() => reopenTicket.mutate()}
            reopening={reopenTicket.isPending}
            onToggleAi={() => toggleAi.mutate()}
            togglingAi={toggleAi.isPending}
            onEditMessage={(message, text) => editMessage.mutateAsync({ message, text })}
            onDeleteMessage={(message) => deleteMessage.mutateAsync(message)}
            onReplyMessage={(message) => {
              const preview = supportMessagePreview(message.message).replace(/\s+/g, " ").trim();
              const author =
                message.sender === "admin"
                  ? "Suporte"
                  : message.sender === "ai"
                    ? "Atendimento automático"
                    : openTicket?.user_name || "cliente";
              setReplyTarget({
                author,
                text: preview,
                sender: message.sender,
              });
            }}
            onRedirectMessage={(message) => {
              if (!openTicket) return;
              setRedirectDraft({
                ticket: openTicket,
                sourceMessage: message,
                label: REDIRECT_OPTIONS[0].label,
                url: REDIRECT_OPTIONS[0].url,
                note: "",
              });
            }}
            messageActionPending={editMessage.isPending || deleteMessage.isPending || sendRedirect.isPending}
            chatEndRef={chatEndRef}
            onShowCustomerMobile={() => setMobilePanel("customer")}
            className={mobilePanel === "conversation" ? "flex" : "hidden lg:flex"}
          />

          <CustomerContextPanel
            ticket={openTicket}
            customer={customerContext ?? null}
            loading={loadingCustomerContext}
            refunding={directRefund.isPending}
            previousTicketCount={previousTicketCount}
            onDirectRefund={(ticket, customer) => setDirectRefundTarget({ ticket, customer })}
            onBackMobile={() => setMobilePanel("conversation")}
            className={mobilePanel === "customer" ? "flex" : "hidden lg:flex"}
          />
        </div>

        {directRefundTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111827]/35 p-4 backdrop-blur-[2px]">
            <div className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_24px_80px_rgba(15,23,42,0.22)]">
              <div className="flex items-start gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EFF6FF] text-[#2563EB]">
                  <HandCoins size={19} strokeWidth={2} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[#171715]">Dar reembolso agora?</h2>
                  <p className="mt-1 text-[12.5px] leading-5 text-[#667085]">
                    Isso vai processar automaticamente o reembolso da assinatura ativa deste cliente.
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-4 py-3 text-[12px] text-[#475569]">
                <p className="font-semibold text-[#171715]">{directRefundTarget.customer.name || "Cliente sem nome"}</p>
                <p className="mt-0.5">{directRefundTarget.customer.email || "E-mail não informado"}</p>
                <p className="mt-2 text-[11px] text-[#64748B]">Ticket #{directRefundTarget.ticket.id.slice(0, 8)}</p>
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDirectRefundTarget(null)}
                  disabled={directRefund.isPending}
                  className="inline-flex h-10 items-center justify-center rounded-xl border border-[#E5E7EB] bg-white px-4 text-[12px] font-semibold text-[#475569] transition hover:border-[#CBD5E1] hover:bg-[#F8FAFC] disabled:opacity-60"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => directRefund.mutate(directRefundTarget)}
                  disabled={directRefund.isPending}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 text-[12px] font-semibold text-white shadow-[0_10px_24px_rgba(37,99,235,0.22)] transition hover:bg-[#1D4ED8] disabled:opacity-70"
                >
                  {directRefund.isPending ? <Loader2 size={14} className="animate-spin" /> : <HandCoins size={14} />}
                  Confirmar reembolso
                </button>
              </div>
            </div>
          </div>
        )}

        <RedirectShortcutModal
          draft={redirectDraft}
          sending={sendRedirect.isPending}
          onChange={setRedirectDraft}
          onClose={() => setRedirectDraft(null)}
          onSend={() => {
            if (redirectDraft) sendRedirect.mutate(redirectDraft);
          }}
        />
      </>
    </AdminShell>
  );
};

const RedirectShortcutModal = ({
  draft,
  sending,
  onChange,
  onClose,
  onSend,
}: {
  draft: RedirectDraft | null;
  sending: boolean;
  onChange: (draft: RedirectDraft | null) => void;
  onClose: () => void;
  onSend: () => void;
}) => {
  if (!draft) return null;

  const selectedPreset = REDIRECT_OPTIONS.find((option) => option.url === draft.url);
  const preview = supportMessagePreview(draft.sourceMessage.message).replace(/\s+/g, " ").trim();
  const canSend = draft.label.trim().length > 0 && draft.url.trim().startsWith("/") && !draft.url.trim().startsWith("//");

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[#111827]/38 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-[560px] overflow-hidden rounded-[18px] border border-[#E5E7EB] bg-white shadow-[0_24px_80px_rgba(15,23,42,0.22)]">
        <div className="flex items-start justify-between gap-4 border-b border-[#EEF2F7] px-5 py-4">
          <div className="min-w-0">
            <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[#2563EB]">Redirecionar usuário</p>
            <h2 className="mt-1 text-[16px] font-semibold tracking-[-0.02em] text-[#111827]">Enviar atalho na conversa</h2>
            <p className="mt-1 max-w-sm truncate text-[11px] text-[#64748B]">
              Referência: {preview || "mensagem sem texto"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-[#E5E7EB] text-[#64748B] transition hover:bg-[#F8FAFC] hover:text-[#111827] disabled:opacity-60"
            aria-label="Fechar"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <section>
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-[10px] font-black uppercase tracking-[0.14em] text-[#8A93A3]">Destino</span>
              {selectedPreset ? (
                <span className="truncate rounded-full bg-[#EEF4FF] px-2.5 py-1 text-[10px] font-bold text-[#2563EB]">
                  {selectedPreset.label}
                </span>
              ) : null}
            </div>
            <div className="grid max-h-[230px] grid-cols-2 gap-1.5 overflow-y-auto rounded-[14px] border border-[#E5EAF3] bg-[#F8FAFC] p-1.5 sm:grid-cols-3">
              {REDIRECT_OPTIONS.map((option) => {
                const selected = option.url === draft.url;
                return (
                  <button
                    key={option.url}
                    type="button"
                    onClick={() => onChange({ ...draft, label: option.label, url: option.url })}
                    className={`min-h-10 rounded-[10px] px-3 py-2 text-left text-[12px] font-semibold transition ${
                      selected
                        ? "bg-[#2563EB] text-white shadow-[0_8px_18px_rgba(37,99,235,0.22)]"
                        : "bg-white text-[#334155] hover:bg-[#EFF6FF] hover:text-[#1D4ED8]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </section>

          <div className="grid gap-3 sm:grid-cols-[0.85fr_1.15fr]">
            <label className="block">
              <span className="text-[10px] font-black uppercase tracking-[0.14em] text-[#8A93A3]">Texto do botão</span>
              <input
                value={draft.label}
                onChange={(event) => onChange({ ...draft, label: event.target.value })}
                placeholder="Abrir pedidos"
                className="mt-1.5 h-10 w-full rounded-[11px] border border-[#DDE4EF] bg-white px-3 text-[12.5px] font-semibold text-[#111827] outline-none transition placeholder:text-[#A7B0BE] focus:border-[#93B4FF] focus:ring-2 focus:ring-[#DBEAFE]"
              />
            </label>
            <label className="block">
              <span className="text-[10px] font-black uppercase tracking-[0.14em] text-[#8A93A3]">Link interno</span>
              <input
                value={draft.url}
                onChange={(event) => onChange({ ...draft, url: event.target.value })}
                placeholder="/dashboard/pedidos"
                className="mt-1.5 h-10 w-full rounded-[11px] border border-[#DDE4EF] bg-white px-3 text-[12.5px] font-semibold text-[#111827] outline-none transition placeholder:text-[#A7B0BE] focus:border-[#93B4FF] focus:ring-2 focus:ring-[#DBEAFE]"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-[10px] font-black uppercase tracking-[0.14em] text-[#8A93A3]">Mensagem curta</span>
            <input
              value={draft.note}
              onChange={(event) => onChange({ ...draft, note: event.target.value })}
              placeholder="Use este atalho para ir direto para a página certa."
              className="mt-1.5 h-10 w-full rounded-[11px] border border-[#DDE4EF] bg-white px-3 text-[12.5px] text-[#111827] outline-none transition placeholder:text-[#A7B0BE] focus:border-[#93B4FF] focus:ring-2 focus:ring-[#DBEAFE]"
            />
          </label>
        </div>

        <div className="flex justify-end gap-2 border-t border-[#EEF2F7] px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-[#E5E7EB] bg-white px-4 text-[12px] font-semibold text-[#475569] transition hover:border-[#CBD5E1] hover:bg-[#F8FAFC] disabled:opacity-60"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onSend}
            disabled={sending || !canSend}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 text-[12px] font-semibold text-white shadow-[0_10px_24px_rgba(37,99,235,0.22)] transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {sending ? <Loader2 size={14} className="animate-spin" /> : <Route size={14} />}
            Enviar atalho
          </button>
        </div>
      </div>
    </div>
  );
};

const MobileSupportTabs = ({
  active,
  hasTicket,
  openTickets,
  onChange,
}: {
  active: MobileSupportPanel;
  hasTicket: boolean;
  openTickets: number;
  onChange: (panel: MobileSupportPanel) => void;
}) => {
  const items: Array<{ value: MobileSupportPanel; label: string; count?: number; disabled?: boolean }> = [
    { value: "inbox", label: "Fila", count: openTickets },
    { value: "conversation", label: "Conversa", disabled: !hasTicket },
    { value: "customer", label: "Cliente", disabled: !hasTicket },
  ];

  return (
    <div className="shrink-0 border-b border-[#e1e1dd] bg-[#f7f7f5] px-3 py-2 lg:hidden">
      <div className="grid grid-cols-3 gap-1 rounded-[12px] border border-[#deded9] bg-white p-1 shadow-[0_1px_2px_rgba(20,20,16,0.035)]">
        {items.map((item) => {
          const selected = active === item.value;
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => onChange(item.value)}
              disabled={item.disabled}
              className={`flex h-9 min-w-0 items-center justify-center gap-1 rounded-[9px] px-2 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                selected ? "bg-[#20201e] text-white" : "text-[#686862] hover:bg-[#f1f1ee] hover:text-[#20201e]"
              }`}
            >
              <span className="truncate">{item.label}</span>
              {item.count && item.count > 0 ? (
                <span className={`rounded-full px-1.5 text-[9px] ${selected ? "bg-white/18 text-white" : "bg-[#ecece8] text-[#5d5d57]"}`}>
                  {item.count > 99 ? "99+" : item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
};

const TicketInbox = ({
  tickets,
  openCount,
  counts,
  hasMore,
  onLoadMore,
  loading,
  selectedId,
  onSelect,
  search,
  onSearch,
  view,
  onView,
  statusFilter,
  onStatusFilter,
  dateFilter,
  onDateFilter,
  className = "flex",
}: {
  tickets: AdminTicket[];
  openCount: number;
  counts?: Record<TicketView, number>;
  hasMore: boolean;
  onLoadMore: () => void;
  loading: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (value: string) => void;
  view: TicketView;
  onView: (value: TicketView) => void;
  statusFilter: TicketStatusFilter;
  onStatusFilter: (value: TicketStatusFilter) => void;
  dateFilter: TicketDateFilter;
  onDateFilter: (value: TicketDateFilter) => void;
  className?: string;
}) => (
  <aside className={`${className} min-h-0 flex-1 flex-col border-r border-[#e4e4e0] bg-[#fafaf9] lg:flex-none`}>
    <div className="border-b border-[#e7e7e3] px-3 pb-3 pt-3 sm:px-4 sm:pt-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-[#deded9] bg-white text-[#333330] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <Inbox size={16} strokeWidth={1.8} />
          </div>
          <div>
            <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-[#1d1d1b]">Caixa de entrada</h1>
            <p className="text-[10.5px] text-[#969690]">
              {openCount} tickets abertos
            </p>
          </div>
        </div>
      </div>

      <label className="mt-3 flex h-9 items-center gap-2 rounded-[9px] border border-[#deded9] bg-white px-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)] focus-within:border-[#aeb9d6] focus-within:ring-2 focus-within:ring-[#dfe6f8]">
        <Search size={14} className="text-[#9a9a94]" />
        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="Buscar cliente ou motivo"
          className="min-w-0 flex-1 bg-transparent text-[12px] text-[#252522] outline-none placeholder:text-[#a0a09a]"
        />
      </label>

      <div className="mt-3 flex gap-1 overflow-x-auto">
        {VIEW_OPTIONS.map((option) => {
          const count = counts?.[option.value] ?? 0;
          return (
            <button
              key={option.value}
              onClick={() => onView(option.value)}
              className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[10.5px] font-medium transition ${
                view === option.value
                  ? "bg-[#e9eefc] text-[#315cc4]"
                  : "text-[#777772] hover:bg-[#f0f0ed] hover:text-[#252522]"
              }`}
            >
              {option.label} <span className="ml-0.5 opacity-65">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <FilterDropdown
          label="Filtrar por período"
          value={dateFilter}
          options={DATE_OPTIONS}
          onChange={onDateFilter}
        />
        <FilterDropdown
          label="Filtrar por status"
          value={statusFilter}
          options={STATUS_OPTIONS}
          onChange={onStatusFilter}
        />
      </div>
    </div>

    <div className="flex items-center justify-between border-b border-[#e8e8e4] px-3 py-2.5 sm:px-4">
      <span className="text-[9.5px] font-semibold uppercase tracking-[0.09em] text-[#999993]">Conversas</span>
      <span className="flex items-center gap-1 text-[10px] text-[#8b8b85]">
        Recentes <ChevronDown size={11} />
      </span>
    </div>

    <div className="velo-scroll-oculto min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {loading ? (
        <TicketListSkeleton />
      ) : tickets.length === 0 ? (
        <div className="flex h-full min-h-[320px] flex-col items-center justify-center px-8 text-center">
          <MessageCircle size={23} strokeWidth={1.5} className="text-[#b0b0aa]" />
          <p className="mt-3 text-[12px] font-medium text-[#53534f]">Nenhuma conversa encontrada</p>
          <p className="mt-1 text-[10.5px] leading-4 text-[#999993]">Ajuste a busca ou aguarde um novo chamado.</p>
        </div>
      ) : (
        <>
          {tickets.map((ticket) => (
            <TicketListItem
              key={ticket.id}
              ticket={ticket}
              selected={ticket.id === selectedId}
              onClick={() => onSelect(ticket.id)}
            />
          ))}
          {hasMore && (
            <button
              onClick={onLoadMore}
              className="w-full py-3 text-[11px] font-medium text-[#315cc4] hover:bg-[#f0f0ed]"
            >
              Carregar mais conversas
            </button>
          )}
        </>
      )}
    </div>
  </aside>
);

/** Qual conta do ML está ligada à Velo para este cliente (apelido + ID). */
const SupportMlAccount = ({ userId }: { userId: string }) => {
  const account = useMlAccountInfo(true, userId);
  return (
    <div className="px-1 py-1">
      <MlConnectedAccount info={account.data} loading={account.isLoading} failed={account.isError} compact />
    </div>
  );
};

const CustomerContextPanel = ({
  ticket,
  customer,
  loading,
  refunding,
  previousTicketCount,
  onDirectRefund,
  onBackMobile,
  className = "flex",
}: {
  ticket: AdminTicket | null;
  customer: CustomerContextData | null;
  loading: boolean;
  refunding: boolean;
  previousTicketCount: number;
  onDirectRefund: (ticket: AdminTicket, customer: CustomerContextData) => void;
  onBackMobile: () => void;
  className?: string;
}) => {
  if (!ticket) {
    return (
      <aside className={`${className} min-h-0 flex-1 items-center justify-center border-l border-[#e4e4e0] bg-[#fafaf9] px-8 text-center lg:flex-none`}>
        <div>
          <UserCircle2 size={24} strokeWidth={1.4} className="mx-auto text-[#afafa9]" />
          <p className="mt-3 text-[11px] leading-5 text-[#8d8d87]">Selecione um atendimento para visualizar os dados do cliente.</p>
        </div>
      </aside>
    );
  }

  const data: CustomerContextData = customer ?? {
    name: ticket.user_name,
    email: ticket.user_email,
    avatar_url: ticket.user_avatar_url,
    plan: null,
    subscription_status: null,
    subscription_started_at: null,
    cancel_at_period_end: false,
    current_period_end: null,
    customer_since: null,
    last_seen_at: ticket.last_message_at ?? ticket.updated_at,
    payment_method: null,
    user_agent: null,
  };
  const subscriptionActive = ["active", "paid", "approved", "authorized"].includes(
    (data.subscription_status ?? "").toLowerCase(),
  );

  return (
    <aside className={`${className} min-h-0 flex-1 flex-col overflow-y-auto border-l border-[#e4e4e0] bg-[#fafaf9] lg:flex-none`}>
      <div className="border-b border-[#e6e6e2] bg-white px-4 py-4 sm:px-5 sm:py-5">
        <button
          type="button"
          onClick={onBackMobile}
          className="mb-3 inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#deded9] bg-white px-2.5 text-[10.5px] font-semibold text-[#5f5f59] shadow-[0_1px_2px_rgba(0,0,0,0.03)] lg:hidden"
        >
          <ArrowLeft size={13} />
          Conversa
        </button>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Avatar name={data.name} email={data.email} image={data.avatar_url} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[#252522]">
              {data.name || "Usuário sem nome"}
            </p>
            <p className="mt-0.5 truncate text-[9.5px] text-[#969690]">Cliente Velo</p>
          </div>
          <button
            type="button"
            onClick={() => onDirectRefund(ticket, data)}
            disabled={refunding || loading}
            className="inline-flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[#d8e5ff] bg-[#eef5ff] px-2.5 text-[10.5px] font-semibold text-[#2563EB] transition hover:border-[#2563EB] hover:bg-[#dbeafe] sm:h-8 sm:w-auto"
            title="Abrir reembolsos deste cliente"
          >
            {refunding ? <Loader2 size={13} className="animate-spin" /> : <HandCoins size={13} strokeWidth={2.1} />}
            Dar reembolso
          </button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="inline-flex rounded-[6px] border border-[#dce3f5] bg-[#f2f5fd] px-2 py-1 text-[9px] font-semibold text-[#52699f]">
            Plano {formatPlan(data.plan)}
          </span>
          <span className={`inline-flex rounded-[6px] border px-2 py-1 text-[9px] font-semibold ${subscriptionActive ? "border-[#d9ead4] bg-[#f1f8ee] text-[#4f8247]" : "border-[#e4e4df] bg-[#f5f5f3] text-[#767670]"}`}>
            {formatSubscriptionStatus(data.subscription_status)}
          </span>
          {data.cancel_at_period_end && (
            <span className="inline-flex items-center gap-1 rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-[9px] font-semibold text-foreground">
              <CheckCircle2 size={11} className="shrink-0 text-warning" />
              Renovação cancelada
            </span>
          )}
        </div>
        {data.cancel_at_period_end && subscriptionActive && data.current_period_end && (
          <p className="mt-2 text-[10px] text-muted-foreground">
            Acesso até {new Date(data.current_period_end).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}
          </p>
        )}
      </div>

      <div className="space-y-3 p-3 sm:p-4">
        <ContextCard title="Informações do cliente">
          <ContextRow icon={Mail} label="E-mail" value={data.email || "Não informado"} breakValue />
          <ContextRow icon={CalendarDays} label="Cliente há" value={elapsedTime(data.customer_since)} />
          <ContextRow icon={Activity} label="Última atividade" value={relativeTime(data.last_seen_at)} />
          <ContextRow icon={MonitorSmartphone} label="Dispositivo" value={formatDevice(data.user_agent)} />
        </ContextCard>

        <ContextCard title="Assinatura">
          <ContextRow icon={CreditCard} label="Plano atual" value={formatPlan(data.plan)} />
          <ContextRow icon={CheckCircle2} label="Status" value={formatSubscriptionStatus(data.subscription_status)} />
          <ContextRow icon={Clock3} label="Assinante há" value={elapsedTime(data.subscription_started_at)} />
          <ContextRow icon={CreditCard} label="Provedor de pagamento" value={formatPaymentMethod(data.payment_method)} />
        </ContextCard>

        <ContextCard title="Conta do Mercado Livre">
          <SupportMlAccount userId={ticket.user_id} />
        </ContextCard>

        <ContextCard title="Atendimento">
          <ContextRow icon={MessageCircle} label="Motivo" value={CATEGORY_META[ticket.category].label} />
          <ContextRow icon={Hash} label="Ticket" value={`#${ticket.id.slice(0, 8)}`} />
          <ContextRow icon={Clock3} label="Aberto há" value={elapsedTime(ticket.created_at)} />
          <ContextRow icon={MessageCircle} label="Mensagens" value={String(ticket.message_count)} />
          <ContextRow icon={MessageCircle} label="Já abriu ticket antes" value={formatPreviousTickets(previousTicketCount)} />
        </ContextCard>

        <TicketDiagnostics ticketId={ticket.id} userEmail={data.email} />

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-2 text-[9.5px] text-[#999993]">
            <Loader2 size={12} className="animate-spin" /> Atualizando informações
          </div>
        ) : null}
      </div>
    </aside>
  );
};

type DiagnosticCheck = { key: string; label: string; status: "ok" | "warn" | "fail"; detail: string };

const TicketDiagnostics = ({ ticketId, userEmail }: { ticketId: string; userEmail: string | null }) => {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ overall?: string; summary?: string; checks?: DiagnosticCheck[]; found?: boolean } | null>(null);

  const run = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("admin-user-diagnostics", {
        body: { query: userEmail || ticketId },
      });
      if (error) throw error;
      setResult(data as { overall?: string; summary?: string; checks?: DiagnosticCheck[]; found?: boolean });
      if (data && (data as { found?: boolean }).found === false) {
        toast.error("Não encontramos a conta deste usuário.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível consultar a conta.");
    } finally {
      setLoading(false);
    }
  };

  const tone = (status: string) =>
    status === "ok"
      ? "border-[#d9ead4] bg-[#f1f8ee] text-[#4f8247]"
      : status === "warn"
        ? "border-[#f2e3c2] bg-[#fdf8ee] text-[#8a6a25]"
        : "border-[#f3d5d5] bg-[#fdf1f1] text-[#a34141]";

  return (
    <ContextCard title="Consulta da conta">
      <div className="py-3">
        <button
          type="button"
          onClick={run}
          disabled={loading}
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[#d8e5ff] bg-[#eef5ff] px-2.5 text-[10.5px] font-semibold text-[#2563EB] transition hover:border-[#2563EB] hover:bg-[#dbeafe] disabled:opacity-60"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <Stethoscope size={13} strokeWidth={2.1} />}
          {loading ? "Consultando..." : "Consultar conta do cliente"}
        </button>

        {result?.found ? (
          <div className="mt-3 space-y-1.5">
            <p className={`rounded-[8px] border px-2.5 py-2 text-[10px] font-medium leading-4 ${tone(String(result.overall))}`}>
              {result.summary}
            </p>
            {(result.checks ?? []).map((check) => (
              <div key={check.key} className={`rounded-[8px] border px-2.5 py-2 ${tone(check.status)}`}>
                <p className="text-[10px] font-semibold">{check.label}</p>
                <p className="mt-0.5 text-[9.5px] leading-4 opacity-90">{check.detail}</p>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </ContextCard>
  );
};

const ContextCard = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="overflow-hidden rounded-[12px] border border-[#e3e3df] bg-white shadow-[0_1px_2px_rgba(28,28,26,0.025)]">
    <div className="border-b border-[#ecece8] bg-[#fafaf8] px-3.5 py-2.5">
      <h3 className="text-[9px] font-semibold uppercase tracking-[0.09em] text-[#85857f]">{title}</h3>
    </div>
    <div className="divide-y divide-[#efefec] px-3.5">{children}</div>
  </section>
);

const ContextRow = ({
  icon: Icon,
  label,
  value,
  breakValue = false,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  breakValue?: boolean;
}) => (
  <div className="flex items-start gap-2.5 py-3">
    <Icon size={13} strokeWidth={1.65} className="mt-0.5 shrink-0 text-[#8d8d87]" />
    <div className="min-w-0 flex-1">
      <p className="text-[9px] text-[#999993]">{label}</p>
      <p className={`mt-0.5 text-[10.5px] font-medium leading-4 text-[#3d3d39] ${breakValue ? "break-all" : "truncate"}`}>{value}</p>
    </div>
  </div>
);

const FilterDropdown = <T extends string,>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<FilterOption<T>>;
  onChange: (value: T) => void;
}) => {
  const [open, setOpen] = useState(false);
  const selectedOption = options.find((option) => option.value === value) ?? options[0];

  return (
    <div
      className="relative min-w-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex h-8 w-full items-center justify-between gap-2 rounded-[8px] border border-[#deded9] bg-white px-2.5 text-left text-[10.5px] font-semibold text-[#4a4a46] outline-none transition hover:border-[#c9d5f5] focus:border-[#4f72df] focus:ring-2 focus:ring-[#dfe6f8]"
      >
        <span className="truncate">{selectedOption.label}</span>
        <ChevronDown size={12} className={`shrink-0 text-[#778092] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label={label}
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 overflow-hidden rounded-[10px] border border-[#dce7fa] bg-white p-1 shadow-[0_14px_30px_rgba(15,23,42,0.14)]"
        >
          {options.map((option) => {
            const selected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`flex h-8 w-full items-center justify-between rounded-[7px] px-2 text-left text-[10.5px] font-semibold transition ${
                  selected
                    ? "bg-[#2563EB] text-white"
                    : "text-[#4f5664] hover:bg-[#eef4ff] hover:text-[#2563EB]"
                }`}
              >
                <span className="truncate">{option.label}</span>
                {selected ? <CheckCircle2 size={12} className="shrink-0" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

const TicketListItem = ({
  ticket,
  selected,
  onClick,
}: {
  ticket: AdminTicket;
  selected: boolean;
  onClick: () => void;
}) => {
  const meta = CATEGORY_META[ticket.category];
  const hasCustomerUpdate = ticket.unread;
  return (
    <button
      onClick={onClick}
      className={`relative flex w-full gap-3 border-b border-[#ecece8] px-4 py-3.5 text-left transition ${
        selected ? "bg-[#edf2ff]" : "bg-transparent hover:bg-[#f3f3f0]"
      }`}
    >
      {selected ? <span className="absolute inset-y-0 left-0 w-[3px] bg-[#4f72df]" /> : null}
      <Avatar name={ticket.user_name} email={ticket.user_email} image={ticket.user_avatar_url} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-[#252522]">{ticket.user_name || "Usuário sem nome"}</p>
          {hasCustomerUpdate ? <span className="h-2 w-2 shrink-0 rounded-full bg-[#ff725c]" title="Nova mensagem do cliente" /> : null}
        </div>
        {ticket.needs_human || ticket.ai_paused ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {ticket.needs_human ? (
              <span className="rounded-[5px] border border-[#f5c77e] bg-[#fff6e6] px-1.5 py-0.5 text-[9px] font-semibold text-[#9a5b00]">Humano solicitado pela IA</span>
            ) : null}
            {ticket.ai_paused ? (
              <span className="rounded-[5px] border border-[#e2e3e5] bg-[#f5f5f5] px-1.5 py-0.5 text-[9px] font-semibold text-[#686d76]">IA pausada</span>
            ) : null}
          </div>
        ) : null}
        <p className="mt-1 line-clamp-1 text-[10.5px] font-medium leading-4 text-[#686863]">{ticket.subject || ticket.last_message || meta.label}</p>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[9.5px] text-[#8e8e88]">
            <CalendarDays size={11} className="shrink-0" />
            <span className="truncate">{formatDateTime(ticket.last_message_at ?? ticket.updated_at)}</span>
          </span>
          <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-[9.5px] font-semibold shadow-[0_1px_1px_rgba(0,0,0,0.03)] ${meta.badge}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
            {meta.label}
          </span>
        </div>
      </div>
    </button>
  );
};

const ConversationPanel = ({
  ticket,
  messages,
  loadingMessages,
  reply,
  setReply,
  replyTarget,
  onClearReplyTarget,
  replyImage,
  onReplyImage,
  onRemoveReplyImage,
  onSend,
  sending,
  onResolve,
  onToggleAi,
  togglingAi,
  resolving,
  onReopen,
  reopening,
  onEditMessage,
  onDeleteMessage,
  onReplyMessage,
  onRedirectMessage,
  messageActionPending,
  chatEndRef,
  onShowCustomerMobile,
  className = "flex",
}: {
  ticket: AdminTicket | null;
  messages: SupportMessage[];
  loadingMessages: boolean;
  reply: string;
  setReply: (value: string) => void;
  replyTarget: SupportReplyReference | null;
  onClearReplyTarget: () => void;
  replyImage: File | null;
  onReplyImage: (file: File) => void;
  onRemoveReplyImage: () => void;
  onSend: () => void;
  sending: boolean;
  onResolve: () => void;
  resolving: boolean;
  onReopen: () => void;
  reopening: boolean;
  onToggleAi: () => void;
  togglingAi: boolean;
  onEditMessage: (message: SupportMessage, text: string) => Promise<SupportMessage>;
  onDeleteMessage: (message: SupportMessage) => Promise<SupportMessage>;
  onReplyMessage: (message: SupportMessage) => void;
  onRedirectMessage: (message: SupportMessage) => void;
  messageActionPending: boolean;
  chatEndRef: React.RefObject<HTMLDivElement>;
  onShowCustomerMobile: () => void;
  className?: string;
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageScrollRef = useRef<HTMLDivElement>(null);

  const { data: customerRating, isLoading: loadingRating } = useQuery({
    queryKey: ["admin-support-ticket-rating", ticket?.id],
    enabled: !!ticket?.id,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("support_ticket_ratings")
        .select("rating, comment, created_at")
        .eq("ticket_id", ticket!.id)
        .maybeSingle();
      if (error) throw error;
      return data as { rating: number; comment: string | null; created_at: string } | null;
    },
    refetchInterval: 15000,
    retry: false,
  });

  useEffect(() => {
    if (!ticket || loadingMessages) return;

    const scrollToBottom = () => {
      if (messageScrollRef.current) {
        messageScrollRef.current.scrollTop = messageScrollRef.current.scrollHeight;
      }
      chatEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    };

    scrollToBottom();
    const frame = window.requestAnimationFrame(scrollToBottom);
    const timeout = window.setTimeout(scrollToBottom, 90);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [chatEndRef, loadingMessages, messages.length, ticket?.id]);

  if (!ticket) {
    return (
      <section className={`${className} min-h-0 flex-1 items-center justify-center bg-white lg:flex-none`}>
        <div className="max-w-sm text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[#e3e3df] bg-[#fafaf8] text-[#797973]">
            <MessageCircle size={21} strokeWidth={1.5} />
          </div>
          <h2 className="mt-4 text-[15px] font-semibold text-[#2b2b28]">Selecione uma conversa</h2>
          <p className="mt-1.5 text-[11.5px] leading-5 text-[#8b8b85]">Escolha um cliente na fila para ler e responder ao atendimento.</p>
        </div>
      </section>
    );
  }

  const meta = CATEGORY_META[ticket.category];
  const closed = ticket.status === "closed";

  return (
    <section className={`${className} min-h-0 min-w-0 flex-1 flex-col bg-white lg:flex-none`}>
      <header className="border-b border-[#e5e5e1] bg-white px-3 py-2 sm:px-5 sm:py-3.5">
        <div className="mb-1 flex justify-end lg:hidden">
          <button
            type="button"
            onClick={onShowCustomerMobile}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#d8e5ff] bg-[#eef5ff] px-2.5 text-[10px] font-semibold text-[#2563EB]"
          >
            <UserCircle2 size={13} />
            Cliente
          </button>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dot}`} />
              <h2 className="truncate text-[13px] font-semibold tracking-[-0.02em] text-[#20201e] sm:text-[14px]">
                {ticket.subject || meta.label}
              </h2>
              <span className={`hidden shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-semibold lg:inline-flex ${meta.badge}`}>
                {meta.label}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] text-[#8f8f89] sm:mt-1.5 sm:gap-x-2.5 sm:text-[10px]">
              <span className="flex items-center gap-1"><Hash size={10} /> {ticket.id.slice(0, 8)}</span>
              <span className="h-1 w-1 rounded-full bg-[#c2c2bd]" />
              <span>{ticket.message_count} {ticket.message_count === 1 ? "mensagem" : "mensagens"}</span>
              <span className="hidden h-1 w-1 rounded-full bg-[#c2c2bd] sm:inline-flex" />
              <span>aberto {relativeTime(ticket.created_at)}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={onToggleAi}
              disabled={togglingAi}
              title={ticket.ai_paused ? "A IA não responde esta conversa" : "A IA responde esta conversa até alguém da equipe responder"}
              className={`inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-full border px-3 text-[10px] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition disabled:opacity-50 sm:h-8 sm:flex-none sm:rounded-lg sm:text-[10.5px] ${
                ticket.ai_paused
                  ? "border-[#dce6ff] bg-[#eef3ff] text-[#2563EB] hover:bg-[#e2ebff]"
                  : "border-[#dcdcd7] bg-white text-[#555550] hover:bg-[#f4f4f1]"
              }`}
            >
              {togglingAi ? <Loader2 size={12} className="animate-spin" /> : ticket.ai_paused ? <Play size={12} /> : <Pause size={12} />}
              {ticket.ai_paused ? "Retomar IA" : "Pausar IA"}
            </button>
            {closed ? (
              <button
                onClick={onReopen}
                disabled={reopening}
                className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#dcdcd7] bg-white px-3 text-[10px] font-semibold text-[#555550] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-[#bfc7bb] hover:bg-[#f5f8f3] hover:text-[#3b6f39] disabled:opacity-50 sm:h-8 sm:flex-none sm:rounded-lg sm:text-[10.5px]"
              >
                {reopening ? <Loader2 size={12} className="animate-spin" /> : <RefreshCcw size={12} />}
                Reabrir ticket
              </button>
            ) : (
              <button
                onClick={onResolve}
                disabled={resolving}
                className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#dcdcd7] bg-white px-3 text-[10px] font-semibold text-[#555550] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-[#bfc7bb] hover:bg-[#f5f8f3] hover:text-[#3b6f39] disabled:opacity-50 sm:h-8 sm:flex-none sm:rounded-lg sm:text-[10.5px]"
              >
                {resolving ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                Resolvido
              </button>
            )}
            <button className="flex h-7 w-7 items-center justify-center rounded-full border border-[#e2e2de] text-[#777772] transition hover:bg-[#f4f4f1] sm:h-8 sm:w-8 sm:rounded-lg" aria-label="Mais ações">
              <MoreHorizontal size={15} />
            </button>
          </div>
        </div>
      </header>

      <div ref={messageScrollRef} className="velo-scroll-oculto min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#f8f9fb] px-3 py-4 sm:px-5 sm:py-5">
        {loadingMessages ? (
          <MessageSkeleton />
        ) : messages.length === 0 ? (
          <div className="flex h-full min-h-[320px] items-center justify-center text-center">
            <div>
              <MessageCircle size={22} className="mx-auto text-[#b1b1ab]" strokeWidth={1.5} />
              <p className="mt-3 text-[12px] font-medium text-[#60605b]">O usuário ainda não enviou mensagens.</p>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-[820px] space-y-4">
            {messages.map((message, index) => message.internal ? (
              <div key={message.id} className="mx-auto flex max-w-[640px] items-start gap-2 rounded-lg border border-[#f5c77e] bg-[#fff6e6] px-3 py-2 text-[11px] leading-5 text-[#7a4a00]">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <div>
                  <p className="font-semibold">Aviso interno · visível só para a equipe</p>
                  <p>{message.message}</p>
                  <p className="mt-0.5 text-[9.5px] text-[#a0772f]">{formatDateTime(message.created_at)}</p>
                </div>
              </div>
            ) : (
              <ThreadMessage
                key={message.id}
                message={message}
                index={index}
                customerName={ticket.user_name}
                customerEmail={ticket.user_email}
                customerAvatar={ticket.user_avatar_url}
                onEditMessage={onEditMessage}
                onDeleteMessage={onDeleteMessage}
                onReplyMessage={onReplyMessage}
                onRedirectMessage={onRedirectMessage}
                actionPending={messageActionPending}
              />
            ))}
            {customerRating && (
              <div className="mx-auto mt-5 max-w-[640px] rounded-xl border border-[#f0dca8] bg-[#fffbeb] px-4 py-3 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold text-[#7c5815]">Avaliação do atendimento</p>
                  <span className="text-[10px] text-[#9a7a3c]">{formatDateTime(customerRating.created_at)}</span>
                </div>
                <div className="mt-2 flex items-center gap-1" aria-label={`Avaliação de ${customerRating.rating} de 5 estrelas`}>
                  {Array.from({ length: 5 }, (_, index) => (
                    <span key={index} className={index < customerRating.rating ? "text-[#e5a000]" : "text-[#d6d3c8]"}>★</span>
                  ))}
                  <span className="ml-1 text-[11px] font-bold text-[#76530e]">{customerRating.rating}/5</span>
                </div>
                {customerRating.comment?.trim() ? (
                  <p className="mt-2 whitespace-pre-wrap text-[12px] leading-5 text-[#594b2c]">{customerRating.comment}</p>
                ) : null}
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
        )}
      </div>

      <div className="border-t border-[#e4e6eb] bg-white p-2.5 sm:p-3.5">
        <div className="mx-auto max-w-[860px] overflow-hidden rounded-[16px] border border-[#dfe3ec] bg-white shadow-[0_10px_30px_rgba(34,44,68,0.07)] transition focus-within:border-[#7b9cf2] focus-within:ring-2 focus-within:ring-[#dfe8ff]">
          <div className="flex items-center justify-between gap-2 border-b border-[#eef0f4] bg-[#fbfcfe] px-3 py-2.5 sm:px-3.5">
            <div className="flex items-center gap-2 text-[10px] text-[#777772]">
              <span className="grid h-6 w-6 place-items-center rounded-full border border-[#dce6ff] bg-white shadow-[0_1px_3px_rgba(46,102,235,0.1)]">
                <AtlasAvatarIcon size={18} animated />
              </span>
              <span className="truncate">Respondendo como <strong className="font-semibold text-[#334155]">Suporte Velo</strong></span>
              <ChevronDown size={11} />
            </div>
            <span className="hidden shrink-0 text-[9.5px] text-[#a0a09a] sm:inline">Enter para enviar</span>
          </div>
          {replyTarget ? (
            <div className="mx-3 mt-3 flex items-start gap-2 rounded-[10px] border border-[#dce6f7] border-l-[3px] border-l-[#2563EB] bg-[#f6f8fc] px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[11px] font-bold leading-4 text-[#2563EB]">{replyTarget.author}</p>
                <p className="line-clamp-2 text-[11.5px] leading-4 text-[#5f6978]">{replyTarget.text}</p>
              </div>
              <button
                type="button"
                onClick={onClearReplyTarget}
                className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[#8a94a5] transition hover:bg-white hover:text-[#1f2937]"
                aria-label="Remover resposta"
              >
                <X size={13} />
              </button>
            </div>
          ) : null}
          <textarea
            aria-label="Responder ticket"
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            onPaste={(event) => {
              if (closed || sending) return;
              const item = Array.from(event.clipboardData?.items ?? []).find((i) => i.kind === "file" && i.type.startsWith("image/"));
              const file = item?.getAsFile();
              if (file) {
                event.preventDefault();
                onReplyImage(file);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if ((reply.trim() || replyImage) && !sending && !closed) onSend();
              }
            }}
            disabled={closed}
            placeholder={closed ? "Ticket resolvido" : `Responder para ${ticket.user_name || "o cliente"}...`}
            className="min-h-[80px] w-full resize-none bg-white px-4 py-3 text-[12.5px] leading-5 text-[#252522] outline-none placeholder:text-[#a6aab3] disabled:bg-[#fafafa] disabled:text-[#9ca3af]"
          />
          {replyImage ? <SupportImagePreview file={replyImage} onRemove={onRemoveReplyImage} /> : null}
          <div className="flex items-center justify-between gap-2 px-3 pb-3">
            <div className="flex items-center gap-1">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) onReplyImage(file);
                  event.currentTarget.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={sending || closed}
                className={`flex h-7 w-7 items-center justify-center rounded-md transition ${replyImage ? "bg-[#eaf0ff] text-[#2f66eb]" : "text-[#8c8c86] hover:bg-[#f0f0ed] hover:text-[#343431]"}`}
                aria-label="Anexar imagem"
                title="Anexar imagem (até 8 MB)"
              >
                <Paperclip size={14} />
              </button>
              <VoiceDictationButton value={reply} onChange={setReply} disabled={sending || closed} />
            </div>
            <button
              onClick={onSend}
              disabled={closed || sending || (!reply.trim() && !replyImage)}
              className="inline-flex h-9 min-w-[118px] items-center justify-center gap-2 rounded-full bg-[#2f66eb] px-4 text-[10.5px] font-semibold text-white shadow-[0_5px_14px_rgba(47,102,235,0.22)] transition hover:-translate-y-0.5 hover:bg-[#2459d8] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:translate-y-0"
            >
              {sending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              Enviar resposta
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};

const ThreadMessage = ({
  message,
  index,
  customerName,
  customerEmail,
  customerAvatar,
  onEditMessage,
  onDeleteMessage,
  onReplyMessage,
  onRedirectMessage,
  actionPending,
}: {
  message: SupportMessage;
  index: number;
  customerName: string | null;
  customerEmail: string | null;
  customerAvatar: string | null;
  onEditMessage: (message: SupportMessage, text: string) => Promise<SupportMessage>;
  onDeleteMessage: (message: SupportMessage) => Promise<SupportMessage>;
  onReplyMessage: (message: SupportMessage) => void;
  onRedirectMessage: (message: SupportMessage) => void;
  actionPending: boolean;
}) => {
  const admin = message.sender === "admin";
  const automatic = message.sender === "ai";
  const supportSide = admin || automatic;
  const parsed = parseSupportMessage(message.message);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(parsed.text);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextMenuPlacement, setContextMenuPlacement] = useState<"above" | "below">("above");
  const [editWidth, setEditWidth] = useState<number | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current === null) return;
    window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
    longPressStartRef.current = null;
  };

  const openContextMenu = () => {
    const rect = bubbleRef.current?.getBoundingClientRect();
    const estimatedMenuHeight = admin ? 160 : 82;
    const scrollContainer = bubbleRef.current?.closest(".velo-scroll-oculto");
    const boundaryTop = scrollContainer?.getBoundingClientRect().top ?? 0;
    const availableAbove = rect ? rect.top - boundaryTop : Number.POSITIVE_INFINITY;
    setContextMenuPlacement(availableAbove < estimatedMenuHeight + 14 ? "below" : "above");
    setContextMenuOpen(true);
  };

  useEffect(() => {
    setDraft(parsed.text);
    setEditWidth(null);
  }, [parsed.text]);

  useEffect(() => {
    if (!editing || !textareaRef.current) return;
    textareaRef.current.style.height = "auto";
    textareaRef.current.style.height = `${Math.max(34, textareaRef.current.scrollHeight)}px`;
  }, [draft, editing]);

  useEffect(() => {
    if (!contextMenuOpen) return;

    const close = () => setContextMenuOpen(false);
    document.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [contextMenuOpen]);

  useEffect(() => clearLongPressTimer, []);

  const saveEdit = async () => {
    await onEditMessage(message, draft);
    setEditing(false);
    setEditWidth(null);
  };

  const deleteCurrentMessage = async () => {
    if (!window.confirm("Excluir esta mensagem do suporte?")) return;
    await onDeleteMessage(message);
  };

  return (
    <motion.article
      initial={{ opacity: 0, y: 8, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.28, delay: Math.min(index * 0.025, 0.18), ease: [0.22, 1, 0.36, 1] }}
      className={`group/message flex items-end gap-2 sm:gap-2.5 ${supportSide ? "justify-end" : "justify-start"}`}
      onContextMenu={(event) => {
        if (editing) return;
        event.preventDefault();
        openContextMenu();
      }}
      onClick={(event) => {
        if (!suppressNextClickRef.current) return;
        event.stopPropagation();
        suppressNextClickRef.current = false;
      }}
    >
      {!supportSide ? <Avatar name={customerName} email={customerEmail} image={customerAvatar} size="sm" /> : null}
      <div className={`relative min-w-0 max-w-[86%] sm:max-w-[82%] ${supportSide ? "items-end" : "items-start"}`}>
        <div className={`mb-1.5 flex items-center gap-2 px-1 ${supportSide ? "justify-end" : "justify-start"}`}>
          <span className="truncate text-[9.5px] font-semibold text-[#626977]">
            {automatic ? "Atendimento automático" : admin ? "Suporte Velo" : customerName || "Usuário"}
          </span>
          <span className="shrink-0 text-[8.5px] text-[#a0a5af]">{formatDateTime(message.created_at)}</span>
        </div>
        <div
          ref={bubbleRef}
          style={editing && editWidth ? { width: `${editWidth}px` } : undefined}
          onPointerDown={(event) => {
            if (editing || event.pointerType === "mouse") return;
            clearLongPressTimer();
            longPressStartRef.current = { x: event.clientX, y: event.clientY };
            longPressTimerRef.current = window.setTimeout(() => {
              openContextMenu();
              suppressNextClickRef.current = true;
              longPressTimerRef.current = null;
            }, 520);
          }}
          onPointerUp={clearLongPressTimer}
          onPointerCancel={clearLongPressTimer}
          onPointerLeave={clearLongPressTimer}
          onPointerMove={(event) => {
            if (!longPressStartRef.current) return;
            const distance = Math.hypot(event.clientX - longPressStartRef.current.x, event.clientY - longPressStartRef.current.y);
            if (distance > 8) clearLongPressTimer();
          }}
          className={`px-3.5 py-2.5 shadow-[0_3px_12px_rgba(25,35,55,0.055)] sm:px-4 sm:py-3 ${
            admin
              ? "select-text rounded-[18px_18px_5px_18px] bg-[#2f66eb] pr-8 text-white sm:pr-9"
              : automatic
                ? "select-text rounded-[18px_18px_5px_18px] bg-[#eaf1ff] text-[#1f3c76]"
              : "rounded-[18px_18px_18px_5px] border border-[#e3e6eb] bg-white text-[#34363b]"
          }`}
        >
          {editing ? (
            <div className="space-y-3">
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={1}
                className="block min-h-[34px] w-full resize-none overflow-hidden rounded-[12px] border border-white/35 bg-white px-3 py-2 text-[13px] leading-5 text-[#172033] outline-none focus:ring-2 focus:ring-white/70"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDraft(parsed.text);
                    setEditing(false);
                    setEditWidth(null);
                  }}
                  className="rounded-full bg-white/15 px-3 py-1.5 text-[10px] font-semibold text-white transition hover:bg-white/25"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void saveEdit()}
                  disabled={actionPending}
                  className="rounded-full bg-white px-3 py-1.5 text-[10px] font-semibold text-[#2563EB] transition hover:bg-[#EFF6FF] disabled:opacity-50"
                >
                  Salvar
                </button>
              </div>
            </div>
          ) : (
            <SupportMessageMedia
              value={message.message}
              textClassName={`whitespace-pre-wrap text-[12.5px] leading-[1.62] ${admin ? "text-white" : automatic ? "text-[#1f3c76]" : "text-[#34363b]"}`}
              imageClassName="max-h-[300px] max-w-full w-full sm:max-h-[340px] sm:max-w-[460px]"
              tone="admin"
            />
          )}
        </div>
        {!editing ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              if (contextMenuOpen) {
                setContextMenuOpen(false);
              } else {
                openContextMenu();
              }
            }}
            className={`absolute right-2 top-7 z-[65] grid h-4 w-4 place-items-center rounded-sm transition ${
              contextMenuOpen ? "scale-100 opacity-100" : "scale-95 opacity-0 group-hover/message:scale-100 group-hover/message:opacity-100"
            } ${
              admin
                ? "text-white/75 hover:text-white"
                : automatic
                  ? "text-[#6681b6] hover:text-[#315cc4]"
                : "text-[#94A3B8] hover:text-[#64748B]"
            }`}
            aria-label="Abrir opções da mensagem"
          >
            <ChevronDown size={13} strokeWidth={2.4} />
          </button>
        ) : null}
        {contextMenuOpen ? (
          <div
            className={`absolute z-[70] w-44 overflow-hidden rounded-[12px] border border-[#e1e5ef] bg-white py-1.5 shadow-[0_16px_38px_rgba(15,23,42,0.18)] ${
              contextMenuPlacement === "above" ? "bottom-[calc(100%+6px)] translate-y-10" : "top-[calc(100%+6px)]"
            } ${supportSide ? "right-0" : "left-0"}`}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <button
              type="button"
              onClick={() => {
                setContextMenuOpen(false);
                const text = (parsed.text || message.message || "").trim();
                navigator.clipboard
                  .writeText(text)
                  .then(() => toast.success("Mensagem copiada"))
                  .catch(() => toast.error("Não foi possível copiar"));
              }}
              className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12px] font-semibold text-[#334155] transition hover:bg-[#f4f7ff] hover:text-[#2563EB]"
            >
              <Copy size={13} />
              Copiar
            </button>
            <button
              type="button"
              onClick={() => {
                setContextMenuOpen(false);
                onReplyMessage(message);
              }}
              className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12px] font-semibold text-[#334155] transition hover:bg-[#f4f7ff] hover:text-[#2563EB] disabled:opacity-50"
            >
              <Reply size={13} />
              Responder
            </button>
            <button
              type="button"
              onClick={() => {
                setContextMenuOpen(false);
                onRedirectMessage(message);
              }}
              disabled={actionPending}
              className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12px] font-semibold text-[#334155] transition hover:bg-[#f4f7ff] hover:text-[#2563EB] disabled:opacity-50"
            >
              <Route size={13} />
              Redirecionar
            </button>
            {admin ? (
              <>
                <div className="my-1 h-px bg-[#eef1f6]" />
                <button
                  type="button"
                  onClick={() => {
                    setContextMenuOpen(false);
                    setEditWidth(bubbleRef.current?.offsetWidth ?? null);
                    setEditing(true);
                  }}
                  disabled={actionPending}
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12px] font-semibold text-[#334155] transition hover:bg-[#f4f7ff] hover:text-[#2563EB] disabled:opacity-50"
                >
                  <Pencil size={13} />
                  Editar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setContextMenuOpen(false);
                    void deleteCurrentMessage();
                  }}
                  disabled={actionPending}
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12px] font-semibold text-[#B91C1C] transition hover:bg-[#FEF2F2] disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  Excluir
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {!supportSide && customerEmail ? (
          <p className="mt-1 px-1 text-[8.5px] text-[#a3a7b0]">{customerEmail}</p>
        ) : null}
      </div>
      {supportSide ? (
        <span className="hidden h-8 w-8 shrink-0 place-items-center rounded-full border border-[#dce6ff] bg-white shadow-[0_2px_8px_rgba(46,102,235,0.12)] sm:grid">
          <AtlasAvatarIcon size={21} animated />
        </span>
      ) : null}
    </motion.article>
  );
};

const Avatar = ({
  name,
  email,
  image,
  size,
}: {
  name?: string | null;
  email?: string | null;
  image?: string | null;
  size: "xs" | "sm" | "md" | "lg";
}) => {
  const sizeClass =
    size === "lg"
      ? "h-12 w-12 text-[12px]"
      : size === "md"
        ? "h-10 w-10 text-[11px]"
        : size === "sm"
          ? "h-8 w-8 text-[9.5px]"
          : "h-5 w-5 text-[7px]";
  return (
    <div className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#e9edf4] font-semibold text-[#4d5f7b] ring-1 ring-inset ring-[#dce2ea] ${sizeClass}`}>
      <span>{getInitials(name, email)}</span>
      {image ? (
        <img
          src={image}
          alt={`Foto de ${name || "cliente"}`}
          className="absolute inset-0 h-full w-full object-cover"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      ) : null}
    </div>
  );
};

const TicketListSkeleton = () => (
  <div className="divide-y divide-[#ecece8]">
    {Array.from({ length: 7 }, (_, index) => (
      <div key={index} className="flex gap-3 px-4 py-4">
        <div className="h-8 w-8 animate-pulse rounded-full bg-[#e9e9e5]" />
        <div className="flex-1">
          <div className="h-2.5 w-2/3 animate-pulse rounded bg-[#e5e5e1]" />
          <div className="mt-2 h-2 w-4/5 animate-pulse rounded bg-[#eeeeeb]" />
          <div className="mt-3 h-4 w-20 animate-pulse rounded-full bg-[#e9e9e5]" />
        </div>
      </div>
    ))}
  </div>
);

const MessageSkeleton = () => (
  <div className="mx-auto max-w-[760px] space-y-4">
    {Array.from({ length: 3 }, (_, index) => (
      <div key={index} className="rounded-[13px] border border-[#e6e6e2] bg-white p-4">
        <div className="flex gap-3">
          <div className="h-8 w-8 animate-pulse rounded-full bg-[#e9e9e5]" />
          <div className="flex-1">
            <div className="h-2.5 w-28 animate-pulse rounded bg-[#e5e5e1]" />
            <div className="mt-4 h-2.5 w-full animate-pulse rounded bg-[#eeeeeb]" />
            <div className="mt-2 h-2.5 w-4/5 animate-pulse rounded bg-[#eeeeeb]" />
          </div>
        </div>
      </div>
    ))}
  </div>
);

export default AdminSupportPage;
