import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Headset,
  HelpCircle,
  Home,
  Inbox,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  Paperclip,
  Search,
  Send,
  Sparkles,
  Ticket,
  X,
} from "lucide-react";

import { veloToast as toast } from "@/components/ui/velo-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useProfile } from "@/lib/profileContext";
import { usePlan } from "@/hooks/usePlan";
import { notifyNewSupportTicketEmail } from "@/lib/supportEmail";
import AtlasSupportIcon from "@/components/dashboard/AtlasSupportIcon";
import { ChatBubbleOvalLeftEllipsisIcon } from "@heroicons/react/24/solid";
import {
  CATEGORY_LABEL,
  ACTIVE_SUPPORT_TICKET_EVENT,
  OPEN_SUPPORT_CHAT_EVENT,
  createSupportTicket,
  parseSupportMessage,
  FAQ_ITEMS,
  formatTicketDate,
  formatTicketTime,
  playSoftSupportNotification,
  protocolo,
  readActiveSupportTicketId,
  setActiveSupportTicketId,
  shouldAnnounceSupportReply,
  buildSupportImageMessage,
  removeSupportImage,
  supportDb as db,
  touchSupportTicket,
  uploadSupportImage,
  validateSupportImage,
  type SupportMessage,
  type SupportTicket,
} from "@/lib/support";
import { supabase } from "@/integrations/supabase/client";
import SupportImagePreview from "@/components/support/SupportImagePreview";
import SupportMessageMedia from "@/components/support/SupportMessageMedia";

type WidgetTab = "home" | "messages" | "help";

const panelWidth = "min(400px, calc(100vw - 24px))";

// Limite diário de respostas da IA por ticket — vale só para o plano gratuito.
// Precisa bater com o limite da função support-assistant.
const FREE_AI_DAILY_LIMIT = 10;

const firstNameFrom = (name: string) => {
  const clean = name.trim();
  if (!clean || clean.toLowerCase() === "usuario") return "tudo bem";
  return clean.split(/\s+/)[0];
};

const announceSupportReply = (message: SupportMessage) => {
  if (!shouldAnnounceSupportReply(message)) return;
  playSoftSupportNotification();
  toast.info("Nova resposta do suporte recebida.");
};

const SupportFloatingWidget = () => {
  const location = useLocation();
  const isAvatarPage = location.pathname === "/dashboard/avatares";
  const { user } = useAuth();
  const { nome } = useProfile();
  const { plan } = usePlan();
  const isFreePlan = plan === "gratis";
  const prefersReducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<WidgetTab>("home");
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(() => readActiveSupportTicketId());
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [reply, setReply] = useState("");
  const [replyImage, setReplyImage] = useState<File | null>(null);
  const [sendingReply, setSendingReply] = useState(false);
  const [newConversationText, setNewConversationText] = useState("");
  const [newConversationImage, setNewConversationImage] = useState<File | null>(null);
  const [composingNewConversation, setComposingNewConversation] = useState(false);
  const [creatingTicket, setCreatingTicket] = useState(false);
  const [helpQuery, setHelpQuery] = useState("");
  const [ratingTicketId, setRatingTicketId] = useState<string | null>(null);
  const [ratingStars, setRatingStars] = useState(0);
  const [ratingComment, setRatingComment] = useState("");
  const [savingRating, setSavingRating] = useState(false);
  const handledClosedTickets = useRef(new Set<string>());
  const bottomRef = useRef<HTMLDivElement>(null);

  const openTickets = useMemo(() => tickets.filter((ticket) => ticket.status === "open"), [tickets]);
  const selectedTicket = useMemo(
    () => tickets.find((ticket) => ticket.id === selectedTicketId) ?? null,
    [selectedTicketId, tickets],
  );
  const finishTicketForCustomer = async (ticketId: string) => {
    if (!ticketId) return;

    // Abre o widget para apresentar a avaliação mesmo se o cliente o deixou minimizado.
    setOpen(true);
    // Fecha a conversa na interface imediatamente, sem esperar consulta ou realtime.
    setActiveSupportTicketId(null);
    setSelectedTicketId(null);
    setMessages([]);
    setReply("");
    setReplyImage(null);
    setNewConversationText("");
    setNewConversationImage(null);
    setComposingNewConversation(false);
    setTab("home");

    // Mostra a avaliação primeiro. A consulta ao banco só verifica se ela já foi enviada.
    if (!handledClosedTickets.current.has(ticketId)) {
      handledClosedTickets.current.add(ticketId);
      setRatingStars(0);
      setRatingComment("");
      setRatingTicketId(ticketId);

      try {
        const { data: existingRating, error } = await db
          .from("support_ticket_ratings")
          .select("id")
          .eq("ticket_id", ticketId)
          .maybeSingle();

        if (error) {
          console.error("Não foi possível verificar a avaliação existente:", error);
          return;
        }
        if (existingRating) setRatingTicketId((current) => current === ticketId ? null : current);
      } catch (error) {
        // Mantém a janela visível: falha na consulta não pode impedir a avaliação.
        console.error("Falha ao verificar avaliação do atendimento:", error);
      }
    }
  };

  useEffect(() => {
    if (!selectedTicket || selectedTicket.status !== "closed" || selectedTicketId !== selectedTicket.id) return;
    void finishTicketForCustomer(selectedTicket.id);
  }, [selectedTicket, selectedTicketId]);

  const assistantIsReplying = useMemo(() => {
    if (!selectedTicket || selectedTicket.status !== "open" || messages.length === 0) return false;
    const lastMessage = messages[messages.length - 1];
    return lastMessage.sender === "user";
  }, [messages, selectedTicket]);
  const visibleFaqs = useMemo(() => {
    const query = helpQuery.trim().toLowerCase();
    if (!query) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (item) => item.question.toLowerCase().includes(query) || item.answer.toLowerCase().includes(query),
    );
  }, [helpQuery]);

  useEffect(() => {
    if (!user?.id) return;

    let active = true;

    const loadTickets = async (showLoading = false) => {
      if (showLoading) setTicketsLoading(true);
      try {
        const { data, error } = await db
          .from("support_tickets")
          .select("*")
          .eq("user_id", user.id)
          .order("updated_at", { ascending: false });

        if (!active) return;
        if (error) throw error;
        const nextTickets = (data ?? []) as SupportTicket[];
        setTickets(nextTickets);
        const currentTicketId = selectedTicketId ?? readActiveSupportTicketId();
        const currentTicket = currentTicketId ? nextTickets.find((ticket) => ticket.id === currentTicketId) : null;
        if (currentTicket?.status === "closed") {
          await finishTicketForCustomer(currentTicket.id);
        } else if (currentTicket?.status === "open") {
          setSelectedTicketId(currentTicket.id);
        } else {
          const activeTicketId = readActiveSupportTicketId();
          const activeTicket = nextTickets.find((ticket) => ticket.id === activeTicketId && ticket.status === "open");
          setSelectedTicketId(activeTicket?.id ?? null);
          if (activeTicketId && !activeTicket) setActiveSupportTicketId(null);

          // Recupera encerramentos recentes caso a sessão anterior já tenha limpado o ID local.
          if (!activeTicket) {
            const recentClosed = nextTickets
              .filter((ticket) => ticket.status === "closed" && Date.now() - new Date(ticket.updated_at).getTime() < 30 * 24 * 60 * 60 * 1000)
              .slice(0, 20);
            if (recentClosed.length) {
              const { data: ratings, error: ratingsError } = await db
                .from("support_ticket_ratings")
                .select("ticket_id")
                .in("ticket_id", recentClosed.map((ticket) => ticket.id));
              if (ratingsError) {
                console.error("Não foi possível recuperar avaliações pendentes:", ratingsError);
              } else {
                const ratedTicketIds = new Set((ratings ?? []).map((rating: { ticket_id: string }) => rating.ticket_id));
                const pendingRating = recentClosed.find((ticket) => !ratedTicketIds.has(ticket.id));
                if (pendingRating) await finishTicketForCustomer(pendingRating.id);
              }
            }
          }
        }
      } catch (error) {
        console.error(error);
        if (active) toast.error("Não foi possível carregar seus tickets.");
      } finally {
        if (active && showLoading) setTicketsLoading(false);
      }
    };

    void loadTickets(true);

    const channel = supabase
      .channel(`support-widget:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "support_tickets",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const changed = payload.new as SupportTicket;
          if (changed?.status === "closed" && changed.id === (selectedTicketId ?? readActiveSupportTicketId())) {
            void finishTicketForCustomer(changed.id);
          }
          void loadTickets();
        },
      )
      .subscribe();

    const poll = open ? window.setInterval(() => void loadTickets(), 5000) : null;
    return () => {
      active = false;
      if (poll) window.clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [open, user?.id, selectedTicketId]);

  useEffect(() => {
    const abrir = () => setOpen(true);
    window.addEventListener(OPEN_SUPPORT_CHAT_EVENT, abrir);
    return () => window.removeEventListener(OPEN_SUPPORT_CHAT_EVENT, abrir);
  }, []);

  useEffect(() => {
    const syncActiveTicket = (event: Event) => {
      const ticketId =
        event instanceof CustomEvent && typeof event.detail?.ticketId === "string"
          ? event.detail.ticketId
          : readActiveSupportTicketId();

      if (!ticketId) return;
      setSelectedTicketId(ticketId);
      setComposingNewConversation(false);
      setTab("messages");
    };

    window.addEventListener(ACTIVE_SUPPORT_TICKET_EVENT, syncActiveTicket);
    return () => window.removeEventListener(ACTIVE_SUPPORT_TICKET_EVENT, syncActiveTicket);
  }, []);

  useEffect(() => {
    if (!selectedTicketId || !user?.id) {
      setMessages([]);
      return;
    }

    let active = true;

    const loadMessages = async () => {
      setMessagesLoading(true);
      try {
        const { data, error } = await db
          .from("support_messages")
          .select("*")
          .eq("ticket_id", selectedTicketId)
          .eq("internal", false)
          .order("created_at", { ascending: true });

        if (!active) return;
        if (error) throw error;
        setMessages((data ?? []) as SupportMessage[]);
      } catch (error) {
        console.error(error);
        if (active) toast.error("Não foi possível carregar a conversa.");
      } finally {
        if (active) setMessagesLoading(false);
      }
    };

    void loadMessages();

    const channel = supabase
      .channel(`support-widget-ticket:${selectedTicketId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "support_messages",
          filter: `ticket_id=eq.${selectedTicketId}`,
        },
        (payload) => {
          const message = payload.new as SupportMessage;
          if ((message as { internal?: boolean }).internal) return;
          setMessages((current) => (current.some((item) => item.id === message.id) ? current : [...current, message]));
          announceSupportReply(message);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "support_tickets",
          filter: `id=eq.${selectedTicketId}`,
        },
        (payload) => {
          const updatedTicket = payload.new as SupportTicket;
          setTickets((current) => current.map((ticket) => (ticket.id === updatedTicket.id ? updatedTicket : ticket)));
          if (updatedTicket.status === "closed") {
            void finishTicketForCustomer(updatedTicket.id);
          }
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [selectedTicketId, user?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "end" });
  }, [assistantIsReplying, messages.length, messagesLoading, prefersReducedMotion, sendingReply, selectedTicketId]);

  const subjectFromMessage = (message: string) => {
    const firstLine = message.split("\n").find((line) => line.trim())?.trim() ?? "Nova conversa com suporte";
    return firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
  };

  const handleCreateTicketFromChat = async () => {
    const message = newConversationText.trim();

    if (!user?.id) {
      toast.error("Faça login para falar com o suporte.");
      return;
    }
    if (!message && !newConversationImage) {
      toast.error("Digite uma mensagem ou anexe uma imagem para iniciar a conversa.");
      return;
    }

    setCreatingTicket(true);
    let uploadedPath: string | null = null;
    try {
      const attachment = newConversationImage
        ? await uploadSupportImage({
            file: newConversationImage,
            ticketId: `nova-conversa-${crypto.randomUUID()}`,
            userId: user.id,
          })
        : null;
      uploadedPath = attachment?.path ?? null;
      const { ticket, messageId } = await createSupportTicket({
        userId: user.id,
        category: "outros",
        subject: subjectFromMessage(message || "Imagem enviada"),
        firstMessage: attachment ? buildSupportImageMessage(attachment, message) : message,
      });

      setTickets((current) => [ticket, ...current.filter((item) => item.id !== ticket.id)]);
      setSelectedTicketId(ticket.id);
      setMessages([]);
      setNewConversationText("");
      setNewConversationImage(null);
      setComposingNewConversation(false);
      setTab("messages");
      setActiveSupportTicketId(ticket.id);
      toast.success("Ticket aberto. Nosso time responde por aqui.");

      notifyNewSupportTicketEmail(ticket.id, messageId).catch((error) => {
        console.error(error);
        toast.error("Ticket aberto, mas não foi possível avisar os admins por email.");
      });
    } catch (error) {
      if (uploadedPath) await removeSupportImage(uploadedPath);
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Não foi possível abrir o ticket.");
    } finally {
      setCreatingTicket(false);
    }
  };

  const handleSendReply = async () => {
    const text = reply.trim();
    if ((!text && !replyImage) || !user?.id || !selectedTicket || selectedTicket.status !== "open" || sendingReply) return;

    setReply("");
    setSendingReply(true);
    let uploadedPath: string | null = null;
    try {
      const attachment = replyImage
        ? await uploadSupportImage({ file: replyImage, ticketId: selectedTicket.id, userId: user.id })
        : null;
      uploadedPath = attachment?.path ?? null;
      const { data, error } = await db
        .from("support_messages")
        .insert({
          ticket_id: selectedTicket.id,
          user_id: user.id,
          message: attachment ? buildSupportImageMessage(attachment, text) : text,
          sender: "user",
        })
        .select("*")
        .single();

      if (error) throw error;
      const message = data as SupportMessage;
      await touchSupportTicket(selectedTicket.id);
      setMessages((current) => (current.some((item) => item.id === message.id) ? current : [...current, message]));
      setReplyImage(null);
      setActiveSupportTicketId(selectedTicket.id);

    } catch (error) {
      if (uploadedPath) await removeSupportImage(uploadedPath);
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Não foi possível enviar sua mensagem.");
      setReply(text);
    } finally {
      setSendingReply(false);
    }
  };

  const submitSupportRating = async () => {
    if (!user?.id || !ratingTicketId || ratingStars < 1 || savingRating) return;
    setSavingRating(true);
    try {
      const { error } = await db.from("support_ticket_ratings").insert({
        ticket_id: ratingTicketId,
        user_id: user.id,
        rating: ratingStars,
        comment: ratingComment.trim() || null,
      });
      if (error) throw error;
      setRatingTicketId(null);
      toast.success("Obrigado por avaliar nosso atendimento!");
    } catch (error) {
      console.error(error);
      toast.error("Não foi possível salvar sua avaliação. Tente novamente.");
    } finally {
      setSavingRating(false);
    }
  };

  const openMessagesFor = (ticketId: string) => {
    setSelectedTicketId(ticketId);
    setReplyImage(null);
    const ticket = tickets.find((item) => item.id === ticketId);
    if (ticket?.status === "open") setActiveSupportTicketId(ticketId);
    setComposingNewConversation(false);
    setTab("messages");
  };

  const startNewConversation = () => {
    setSelectedTicketId(null);
    setNewConversationText("");
    setNewConversationImage(null);
    setComposingNewConversation(true);
    setTab("messages");
  };

  return (
    <div className={`fixed right-4 z-[70] md:right-5 ${
      isAvatarPage
        ? "bottom-[calc(112px+env(safe-area-inset-bottom))] md:bottom-24"
        : "bottom-[calc(88px+env(safe-area-inset-bottom))] md:bottom-5"
    }`}>
      <AnimatePresence>
        {open && (
          <motion.section
            key="support-panel"
            initial={prefersReducedMotion ? false : { opacity: 0, y: 18, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.985 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
            style={{ width: panelWidth }}
            className="relative mb-3 flex h-[min(620px,calc(100svh-170px))] max-h-[680px] flex-col overflow-hidden rounded-[24px] border border-white/15 bg-white shadow-[0_24px_70px_rgba(15,23,42,0.22)] md:h-[min(660px,calc(100svh-84px))]"
            aria-label="Central de suporte"
          >
            {tab === "messages" ? (
              <SupportMessagesTopBar
                conversationOpen={Boolean(selectedTicket || composingNewConversation)}
                title={selectedTicket || composingNewConversation ? "Suporte Velo" : "Mensagens"}
                onBack={() => {
                  setSelectedTicketId(null);
                  setComposingNewConversation(false);
                }}
                onClose={() => setOpen(false)}
              />
            ) : (
              <div className="relative shrink-0 overflow-hidden bg-[#111827] px-5 pb-10 pt-5 text-white">
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_80%_6%,rgba(37,99,235,0.50),transparent_36%),linear-gradient(180deg,rgba(255,255,255,0.08),rgba(255,255,255,0)_48%)]" />
                <div className="relative flex items-center justify-between gap-4">
                  <SupportHomeBrand />
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/82 transition hover:bg-white/10 hover:text-white"
                    aria-label="Fechar suporte"
                  >
                    <X size={21} strokeWidth={2} />
                  </button>
                </div>

                <div className="relative mt-12 pb-1">
                  <p className="text-[31px] font-bold leading-[1.06] tracking-normal">
                    Oi, {firstNameFrom(nome)}.
                    <br />
                    Como podemos ajudar?
                  </p>
                  <p className="mt-3 flex items-center gap-2 text-[13px] font-medium leading-5 text-white/80">
                    <Headset size={15} strokeWidth={2.2} className="shrink-0" />
                    Canal oficial de suporte da Velo.
                  </p>
                  <p className="mt-1 pl-[23px] text-[12px] leading-4 text-white/55">{SUPPORT_HOURS_SHORT}</p>
                </div>
              </div>
            )}

            <div
              className={`relative min-h-0 flex-1 overflow-y-auto ${
                tab === "messages"
                  ? "bg-white"
                  : tab === "home"
                    ? "bg-[#F6F7FB] px-3 pb-3 pt-4"
                    : "bg-[#F6F7FB] px-3 py-3"
              }`}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={tab}
                  className="h-full min-h-full"
                  initial={prefersReducedMotion ? false : { opacity: 0, x: 12, filter: "blur(2px)" }}
                  animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, x: 0, filter: "blur(0px)" }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -10, filter: "blur(1px)" }}
                  transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: "easeOut" }}
                >
                  {tab === "home" && (
                    <SupportHome
                      tickets={tickets}
                      openTickets={openTickets}
                      ticketsLoading={ticketsLoading}
                      onNewTicket={startNewConversation}
                      onOpenTicket={openMessagesFor}
                      onHelp={() => setTab("help")}
                    />
                  )}

                  {tab === "messages" && (
                    <SupportMessages
                      tickets={tickets}
                      ticketsLoading={ticketsLoading}
                      selectedTicket={selectedTicket}
                      selectedTicketId={selectedTicketId}
                      messages={messages}
                      messagesLoading={messagesLoading}
                      reply={reply}
                      replyImage={replyImage}
                      sendingReply={sendingReply}
                      assistantIsReplying={assistantIsReplying}
                      newConversationText={newConversationText}
                      newConversationImage={newConversationImage}
                      composingNewConversation={composingNewConversation}
                      creatingTicket={creatingTicket}
                      bottomRef={bottomRef}
                      prefersReducedMotion={Boolean(prefersReducedMotion)}
                      freeDailyLimit={isFreePlan ? FREE_AI_DAILY_LIMIT : null}
                      onSelectTicket={(ticketId) => {
                        setSelectedTicketId(ticketId);
                        if (ticketId) {
                          const ticket = tickets.find((item) => item.id === ticketId);
                          if (ticket?.status === "open") setActiveSupportTicketId(ticketId);
                        }
                        setComposingNewConversation(false);
                      }}
                      onReplyChange={setReply}
                      onReplyImageChange={(file) => {
                        const validationError = validateSupportImage(file);
                        if (validationError) {
                          toast.error(validationError);
                          return;
                        }
                        setReplyImage(file);
                      }}
                      onReplyImageRemove={() => setReplyImage(null)}
                      onSendReply={handleSendReply}
                      onNewConversationChange={setNewConversationText}
                      onNewConversationImageChange={(file) => {
                        const validationError = validateSupportImage(file);
                        if (validationError) {
                          toast.error(validationError);
                          return;
                        }
                        setNewConversationImage(file);
                      }}
                      onNewConversationImageRemove={() => setNewConversationImage(null)}
                      onStartNewConversation={startNewConversation}
                      onCancelNewConversation={() => {
                        setNewConversationImage(null);
                        setComposingNewConversation(false);
                      }}
                      onCreateTicket={handleCreateTicketFromChat}
                    />
                  )}

                  {tab === "help" && (
                    <SupportHelp
                      query={helpQuery}
                      faqs={visibleFaqs}
                      onQueryChange={setHelpQuery}
                      onNewTicket={startNewConversation}
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            {ratingTicketId && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/65 p-5">
                <div className="w-full max-w-[340px] rounded-2xl bg-white p-5 text-center shadow-2xl">
                  <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-blue-50 text-blue-600">
                    <Headset size={22} />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900">Atendimento encerrado</h3>
                  <p className="mt-2 text-sm leading-5 text-slate-600">Como você avalia o atendimento que recebeu?</p>
                  <div className="mt-5 flex justify-center gap-2" role="radiogroup" aria-label="Avaliação de 1 a 5 estrelas">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button key={star} type="button" onClick={() => setRatingStars(star)} aria-label={`${star} estrelas`} aria-pressed={ratingStars === star} className={`rounded-lg p-1 transition ${ratingStars >= star ? "text-amber-400" : "text-slate-300"}`}>
                        <span className="text-[32px] leading-none">★</span>
                      </button>
                    ))}
                  </div>
                  <textarea value={ratingComment} onChange={(event) => setRatingComment(event.target.value)} placeholder="Quer deixar um comentário? (opcional)" rows={3} className="mt-4 w-full resize-none rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 outline-none focus:border-blue-500" />
                  <button type="button" onClick={submitSupportRating} disabled={ratingStars === 0 || savingRating} className="mt-4 h-11 w-full rounded-xl bg-blue-600 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                    {savingRating ? "Enviando..." : "Enviar avaliação"}
                  </button>
                  <button type="button" onClick={() => setRatingTicketId(null)} className="mt-3 text-xs font-semibold text-slate-500 hover:text-slate-800">Agora não</button>
                </div>
              </div>
            )}

            <nav className="grid shrink-0 grid-cols-3 border-t border-black/[0.06] bg-white px-3 py-2">
              <WidgetNavButton tab="home" label="Início" icon={Home} active={tab === "home"} onClick={setTab} />
              <WidgetNavButton
                tab="messages"
                label="Mensagens"
                icon={MessageSquareText}
                active={tab === "messages"}
                onClick={setTab}
                badge={openTickets.length}
              />
              <WidgetNavButton tab="help" label="Ajuda" icon={HelpCircle} active={tab === "help"} onClick={setTab} />
            </nav>

          </motion.section>
        )}
      </AnimatePresence>

      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="ml-auto grid h-14 w-14 place-items-center rounded-full bg-[#2563EB] text-white shadow-[0_8px_20px_rgba(37,99,235,0.35)] transition-colors hover:bg-[#1D4ED8] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#93C5FD]"
        aria-label={open ? "Minimizar suporte" : "Falar com a equipe de suporte"}
        title={open ? undefined : "Falar com a equipe de suporte"}
      >
        {open ? (
          <ChevronRight size={27} strokeWidth={2.4} className="rotate-90" />
        ) : (
          // ícone sólido: traço fino ficava serrilhado nesse tamanho
          <ChatBubbleOvalLeftEllipsisIcon aria-hidden="true" className="h-7 w-7" />
        )}
      </button>
    </div>
  );
};

const SupportMessagesTopBar = ({
  conversationOpen,
  title,
  onBack,
  onClose,
}: {
  conversationOpen: boolean;
  title: string;
  onBack: () => void;
  onClose: () => void;
}) => {
  if (!conversationOpen) {
    return (
      <div className="relative flex h-[58px] shrink-0 items-center justify-center border-b border-black/[0.07] bg-white px-4">
        <h2 className="text-[18px] font-bold tracking-[-0.03em] text-[#111113]">Mensagens</h2>
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full text-[#6B7280] transition hover:bg-[#F5F5F5] hover:text-[#111113]"
          aria-label="Fechar suporte"
        >
          <X size={20} strokeWidth={2.1} />
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-[58px] shrink-0 items-center gap-2 border-b border-black/[0.07] bg-white px-3">
      <button
        type="button"
        onClick={onBack}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#6B7280] transition hover:bg-[#F5F5F5] hover:text-[#111113]"
        aria-label="Voltar para mensagens"
      >
        <ChevronLeft size={21} strokeWidth={2.1} />
      </button>
      <SupportAvatarGroup />
      <h2 className="min-w-0 flex-1 truncate text-[14.5px] font-bold tracking-[-0.025em] text-[#111113]">{title}</h2>
      <button
        type="button"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#6B7280] transition hover:bg-[#F5F5F5] hover:text-[#111113]"
        aria-label="Opções da conversa"
      >
        <MoreHorizontal size={20} strokeWidth={2.1} />
      </button>
      <button
        type="button"
        onClick={onClose}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#6B7280] transition hover:bg-[#F5F5F5] hover:text-[#111113]"
        aria-label="Fechar suporte"
      >
        <X size={20} strokeWidth={2.1} />
      </button>
    </div>
  );
};

/*
  Identidade do canal de suporte: o Atlas de headset (atendente), nunca o Atlas
  puro, que é o assistente de produtos. Vale para todas as respostas do canal,
  da equipe ou do assistente de suporte (support-assistant).
*/
const SUPPORT_HOURS = ["Seg a sex, 13h às 21h", "Sáb e dom, 13h às 19h"];
const SUPPORT_HOURS_SHORT = SUPPORT_HOURS.join(" · ");

const SupportTeamIcon = ({ size = 32 }: { size?: number }) => <AtlasSupportIcon size={size} />;

const SupportAvatarGroup = () => <SupportTeamIcon size={40} />;

const SupportHomeBrand = () => (
  <div className="flex min-w-0 items-center gap-2.5">
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-white shadow-[0_10px_24px_rgba(37,99,235,0.22)] ring-1 ring-white/70">
      <img src="/logo.png" alt="" className="h-6 w-6 object-contain" />
    </span>
    <span className="flex items-baseline gap-1 text-[13px] font-bold tracking-normal text-white">
      <span>VELO</span>
      <span className="font-medium text-white/70">SUPORTE</span>
    </span>
  </div>
);

const WidgetNavButton = ({
  tab,
  label,
  icon: Icon,
  active,
  badge,
  onClick,
}: {
  tab: WidgetTab;
  label: string;
  icon: typeof Home;
  active: boolean;
  badge?: number;
  onClick: (tab: WidgetTab) => void;
}) => (
  <button
    type="button"
    onClick={() => onClick(tab)}
    className={`relative flex h-[52px] min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-2xl text-[11px] font-semibold transition ${
      active ? "text-[#2563EB]" : "text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
    }`}
  >
    <Icon size={20} strokeWidth={active ? 2.4 : 1.9} />
    <span>{label}</span>
    {typeof badge === "number" && badge > 0 && (
      <span className="absolute right-[calc(50%-22px)] top-1 min-w-4 rounded-full bg-[#2563EB] px-1 text-[9px] leading-4 text-white">
        {badge}
      </span>
    )}
  </button>
);

const SupportHome = ({
  tickets,
  openTickets,
  ticketsLoading,
  onNewTicket,
  onOpenTicket,
  onHelp,
}: {
  tickets: SupportTicket[];
  openTickets: SupportTicket[];
  ticketsLoading: boolean;
  onNewTicket: () => void;
  onOpenTicket: (ticketId: string) => void;
  onHelp: () => void;
}) => (
  <div className="space-y-3.5">
    <button
      type="button"
      onClick={onNewTicket}
      className="flex min-h-[72px] w-full items-center justify-between gap-4 rounded-[18px] border border-black/[0.08] bg-white px-5 text-left shadow-[0_12px_26px_rgba(15,23,42,0.13)] transition hover:-translate-y-0.5 hover:border-[#2563EB]/30"
    >
      <span>
        <span className="block text-[16px] font-bold tracking-normal text-[#111827]">Falar com a equipe</span>
        <span className="mt-1 block text-[12px] font-medium text-[#6B7280]">A resposta chega aqui mesmo, nesta conversa.</span>
      </span>
      <Send size={24} className="shrink-0 text-[#2563EB]" strokeWidth={2.5} />
    </button>

    <div className="rounded-[18px] border border-black/[0.06] bg-white p-4 shadow-[0_10px_22px_rgba(15,23,42,0.08)]">
      <p className="text-center text-[14px] leading-5 text-[#111827]">Tem um feedback ou pedido de melhoria?</p>
      <button
        type="button"
        onClick={onNewTicket}
        className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[12px] bg-[#2563EB] text-[13px] font-bold text-white transition hover:bg-[#1D4ED8]"
      >
        <Sparkles size={16} />
        Sugerir algo
      </button>
    </div>

    <div className="rounded-[18px] border border-black/[0.06] bg-white p-3 shadow-[0_12px_26px_rgba(15,23,42,0.08)]">
      <button
        type="button"
        onClick={onHelp}
        className="flex h-12 w-full items-center gap-3 rounded-[14px] bg-[#F5F5F5] px-3.5 text-left transition hover:bg-[#EFEFEF]"
      >
        <span className="min-w-0 flex-1 text-[15px] font-bold tracking-normal text-[#111827]">Buscar ajuda</span>
        <Search size={20} className="shrink-0 text-[#2563EB]" strokeWidth={2.3} />
      </button>

      <div className="mt-2 divide-y divide-[#ECEEF6]">
        {ticketsLoading ? (
          <div className="py-2">
            <LoadingLine label="Carregando conversas..." />
          </div>
        ) : openTickets.length > 0 ? (
          openTickets.slice(0, 2).map((ticket) => (
            <TicketQuestionRow key={ticket.id} label={ticket.subject || CATEGORY_LABEL[ticket.category]} onClick={() => onOpenTicket(ticket.id)} />
          ))
        ) : (
          <>
            <TicketQuestionRow label="Como acompanhar meus tickets abertos?" onClick={onHelp} />
            <TicketQuestionRow label="Como resolver problemas de assinatura?" onClick={onHelp} />
            <TicketQuestionRow label="Como conectar uma integração?" onClick={onHelp} />
          </>
        )}
      </div>
    </div>

    {tickets.length > openTickets.length && (
      <p className="px-1 text-center text-[11px] font-medium text-[#8A94A6]">
        Tickets resolvidos ficam em Mensagens.
      </p>
    )}
  </div>
);

const TicketQuestionRow = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex w-full items-center justify-between gap-3 px-1 py-3 text-left transition hover:bg-[#FAFBFF]"
  >
    <span className="min-w-0 truncate text-[13px] leading-5 text-[#6B7280]">{label}</span>
    <ChevronRight className="shrink-0 text-[#2563EB]" size={18} />
  </button>
);

const SupportMessages = ({
  tickets,
  ticketsLoading,
  selectedTicket,
  selectedTicketId,
  messages,
  messagesLoading,
  reply,
  replyImage,
  sendingReply,
  assistantIsReplying,
  newConversationText,
  newConversationImage,
  composingNewConversation,
  creatingTicket,
  bottomRef,
  prefersReducedMotion,
  freeDailyLimit,
  onSelectTicket,
  onReplyChange,
  onReplyImageChange,
  onReplyImageRemove,
  onSendReply,
  onNewConversationChange,
  onNewConversationImageChange,
  onNewConversationImageRemove,
  onStartNewConversation,
  onCancelNewConversation,
  onCreateTicket,
}: {
  tickets: SupportTicket[];
  ticketsLoading: boolean;
  selectedTicket: SupportTicket | null;
  selectedTicketId: string | null;
  messages: SupportMessage[];
  messagesLoading: boolean;
  reply: string;
  replyImage: File | null;
  sendingReply: boolean;
  assistantIsReplying: boolean;
  newConversationText: string;
  newConversationImage: File | null;
  composingNewConversation: boolean;
  creatingTicket: boolean;
  bottomRef: RefObject<HTMLDivElement>;
  prefersReducedMotion: boolean;
  /** Limite diário de perguntas à IA; null = sem limite (plano pago). */
  freeDailyLimit: number | null;
  onSelectTicket: (ticketId: string | null) => void;
  onReplyChange: (value: string) => void;
  onReplyImageChange: (file: File) => void;
  onReplyImageRemove: () => void;
  onSendReply: () => void;
  onNewConversationChange: (value: string) => void;
  onNewConversationImageChange: (file: File) => void;
  onNewConversationImageRemove: () => void;
  onStartNewConversation: () => void;
  onCancelNewConversation: () => void;
  onCreateTicket: () => void;
}) => {
  const replyFileInputRef = useRef<HTMLInputElement>(null);

  if (selectedTicket) {
    const closed = selectedTicket.status === "closed";

    return (
      <motion.div
        key={`conversation-${selectedTicket.id}`}
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
        transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: "easeOut" }}
        className="flex h-full min-h-[390px] flex-col overflow-hidden bg-white"
      >
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-white px-4 py-4">
          {messagesLoading && <LoadingLine label="Carregando conversa..." />}
          {!messagesLoading && messages.length === 0 && <EmptyLine label="A conversa deste ticket ainda está vazia." />}
          {messages.map((message) => (
            <SupportBubble key={message.id} message={message} />
          ))}
          {(sendingReply || assistantIsReplying) && <TypingBubble />}
          {closed && (
            <div className="rounded-full bg-emerald-50 px-3 py-2 text-center text-[11px] font-bold text-emerald-700">
              Este ticket foi marcado como resolvido.
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="mt-auto shrink-0 bg-white px-4 pb-4 pt-2">
           {freeDailyLimit && reply.trim() ? <FreePlanLimitHint limit={freeDailyLimit} /> : null}
           {replyImage ? <SupportImagePreview file={replyImage} onRemove={onReplyImageRemove} /> : null}
          <div className="flex min-h-[54px] items-end gap-2 rounded-[20px] border-2 border-[#2563EB] bg-white px-3 py-2 transition focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12">
            <input
              ref={replyFileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onReplyImageChange(file);
                event.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => replyFileInputRef.current?.click()}
              disabled={closed || sendingReply}
              className={`grid h-8 w-8 shrink-0 place-items-center rounded-full transition ${replyImage ? "bg-[#e9efff] text-[#2563EB]" : "text-[#7b8798] hover:bg-[#f1f4f8] hover:text-[#2563EB]"}`}
              aria-label="Anexar imagem"
              title="Anexar imagem (até 8 MB)"
            >
              <Paperclip size={16} />
            </button>
            <AutoGrowTextarea
              value={reply}
              onChange={onReplyChange}
              onEnter={onSendReply}
              disabled={closed || sendingReply}
              placeholder={closed ? "Ticket resolvido" : "Responder ao suporte..."}
            />
            <button
              type="button"
              onClick={onSendReply}
              disabled={closed || sendingReply || (!reply.trim() && !replyImage)}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#2563EB] text-white transition hover:bg-[#1D4ED8] disabled:bg-[#E5E7EB] disabled:text-[#9CA3AF]"
              aria-label="Enviar resposta"
            >
              {sendingReply ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={16} />}
            </button>
          </div>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      key={composingNewConversation ? "compose" : "conversation-list"}
      initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
      transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: "easeOut" }}
      className="flex h-full min-h-[390px] flex-col"
    >
      {composingNewConversation ? (
        <NewConversationComposer
          value={newConversationText}
          image={newConversationImage}
          creating={creatingTicket}
          freeDailyLimit={freeDailyLimit}
          onChange={onNewConversationChange}
          onImageChange={onNewConversationImageChange}
          onImageRemove={onNewConversationImageRemove}
          onCancel={onCancelNewConversation}
          onSend={onCreateTicket}
        />
      ) : (
        <>
          <div className="shrink-0 bg-white">
            {ticketsLoading ? (
              <div className="px-5 py-4">
                <LoadingLine label="Carregando conversas..." />
              </div>
            ) : tickets.length === 0 ? (
              <div className="flex min-h-[285px] flex-col items-center justify-center px-8 text-center">
                <span className="mb-5 grid h-11 w-11 place-items-center rounded-[12px] bg-[#111827] text-white">
                  <MessageSquareText size={24} strokeWidth={2.1} />
                </span>
                <h3 className="text-[19px] font-bold tracking-[-0.03em] text-[#111113]">Sem mensagens</h3>
                <p className="mt-3 max-w-[250px] text-[14px] leading-6 text-[#6B7280]">
                  As respostas do time vão aparecer aqui.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF6] px-3">
                {tickets.map((ticket) => (
                  <ConversationRow
                    key={ticket.id}
                    ticket={ticket}
                    active={ticket.id === selectedTicketId}
                    onClick={() => onSelectTicket(ticket.id)}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1" />

          <div className="mt-auto flex justify-center px-4 pb-5 pt-4">
            <button
              type="button"
              onClick={onStartNewConversation}
              className="inline-flex h-12 min-w-[230px] items-center justify-center gap-3 rounded-[14px] bg-[#2563EB] px-6 text-[13.5px] font-bold text-white shadow-none transition hover:bg-[#1D4ED8]"
            >
              Iniciar conversa
              <Send size={18} strokeWidth={2.4} />
            </button>
          </div>
        </>
      )}
    </motion.div>
  );
};

const NewConversationComposer = ({
  value,
  image,
  creating,
  freeDailyLimit,
  onChange,
  onImageChange,
  onImageRemove,
  onCancel,
  onSend,
}: {
  value: string;
  image: File | null;
  creating: boolean;
  freeDailyLimit: number | null;
  onChange: (value: string) => void;
  onImageChange: (file: File) => void;
  onImageRemove: () => void;
  onCancel: () => void;
  onSend: () => void;
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
  <div className="flex h-full min-h-[390px] flex-col bg-white">
    <div className="flex min-h-0 flex-1 flex-col items-center px-6 pt-10 text-center">
      <SupportTeamIcon size={44} />
      <p className="mt-3 text-[14.5px] font-semibold leading-6 text-[#111827]">Conte sua dúvida ou deixe seu feedback.</p>
      <p className="mt-1 max-w-[300px] text-[12.5px] leading-5 text-[#6B7280]">
        A resposta do suporte Velo chega aqui mesmo, nesta conversa.
      </p>
      <p className="mt-2 text-[12px] leading-5 text-[#9CA3AF]">
        {SUPPORT_HOURS[0]}
        <br />
        {SUPPORT_HOURS[1]}
      </p>
    </div>

    <div className="mt-auto shrink-0 bg-white px-4 pb-4">
      {freeDailyLimit && value.trim() ? <FreePlanLimitHint limit={freeDailyLimit} /> : null}
      {image ? <SupportImagePreview file={image} onRemove={onImageRemove} /> : null}
      {/* Mesma caixa de uma linha da resposta: cresce enquanto a pessoa digita.
          Para desistir, a seta de voltar no topo faz o mesmo que "Cancelar". */}
      <div className="flex min-h-[54px] items-end gap-2 rounded-[20px] border-2 border-[#2563EB] bg-white px-3 py-2 transition focus-within:ring-2 focus-within:ring-[#2563EB]/12">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onImageChange(file);
            event.currentTarget.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={creating}
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-full transition ${image ? "bg-[#e9efff] text-[#2563EB]" : "text-[#7b8798] hover:bg-[#f1f4f8] hover:text-[#2563EB]"}`}
          aria-label="Anexar imagem"
          title="Anexar imagem (até 8 MB)"
        >
          <Paperclip size={16} />
        </button>
        <AutoGrowTextarea
          value={value}
          onChange={onChange}
          onEnter={onSend}
          placeholder="Digite sua mensagem..."
          disabled={creating}
          autoFocus
        />
        <button
          type="button"
          onClick={onSend}
          disabled={creating || (!value.trim() && !image)}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#2563EB] text-white transition hover:bg-[#1D4ED8] disabled:bg-[#E5E7EB] disabled:text-[#9CA3AF]"
          aria-label="Iniciar conversa"
        >
          {creating ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={16} />}
        </button>
      </div>
    </div>
  </div>
  );
};

/** Aviso do limite diário da assistente para quem tem plano gratuito. */
const FreePlanLimitHint = ({ limit }: { limit: number }) => (
  <p className="mb-2 rounded-[12px] bg-[#FFF7E6] px-3 py-2 text-[11.5px] font-medium leading-4 text-[#92400E]">
    Você pode fazer até {limit} perguntas por dia para a assistente virtual. Assinantes não têm esse limite.
  </p>
);

/** Caixa de texto de uma linha que cresce com o conteúdo, até ~5 linhas. */
const AutoGrowTextarea = ({
  value,
  onChange,
  onEnter,
  placeholder,
  disabled,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
}) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      autoFocus={autoFocus}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          onEnter();
        }
      }}
      disabled={disabled}
      placeholder={placeholder}
      className="min-w-0 flex-1 resize-none self-center border-0 bg-transparent py-1.5 text-[14px] leading-5 text-[#111827] outline-none placeholder:text-[#9CA3AF] disabled:opacity-60"
    />
  );
};

const SupportHelp = ({
  query,
  faqs,
  onQueryChange,
  onNewTicket,
}: {
  query: string;
  faqs: typeof FAQ_ITEMS;
  onQueryChange: (value: string) => void;
  onNewTicket: () => void;
}) => (
  <div className="space-y-3">
    <div className="flex h-11 items-center gap-2 rounded-[18px] bg-white px-3.5 shadow-[0_10px_26px_rgba(15,23,42,0.07)]">
      <Search size={18} className="shrink-0 text-[#2563EB]" />
      <input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Buscar por ajuda"
        className="min-w-0 flex-1 border-0 bg-transparent text-[13px] font-semibold text-[#111827] outline-none placeholder:text-[#6B7280]"
      />
    </div>

    <div className="rounded-[18px] bg-white p-2 shadow-[0_12px_28px_rgba(15,23,42,0.08)]">
      {faqs.length === 0 ? (
        <EmptyLine label="Nenhuma resposta encontrada." />
      ) : (
        faqs.map((item) => (
          <details key={item.question} className="group rounded-[18px] px-3 py-2 open:bg-[#F8FAFC]">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[13px] font-bold leading-5 text-[#111827]">
              <span>{item.question}</span>
              <ChevronRight size={18} className="shrink-0 text-[#2563EB] transition group-open:rotate-90" />
            </summary>
            <p className="mt-2 text-[12px] leading-5 text-[#6B7280]">{item.answer}</p>
          </details>
        ))
      )}
    </div>

    <button
      type="button"
      onClick={onNewTicket}
      className="flex h-11 w-full items-center justify-center gap-2 rounded-[18px] bg-[#111827] text-[12.5px] font-bold text-white transition hover:bg-black"
    >
      <MessageSquareText size={17} />
      Falar com suporte
    </button>
  </div>
);

const TicketRow = ({
  ticket,
  active = false,
  onClick,
}: {
  ticket: SupportTicket;
  active?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex w-full items-center gap-2.5 rounded-2xl px-2.5 py-2.5 text-left transition ${
      active ? "bg-[#EFF6FF]" : "bg-[#F8FAFC] hover:bg-[#F1F5F9]"
    }`}
  >
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-[#2563EB] shadow-sm">
      <Ticket size={15} />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[12px] font-bold text-[#111827]">
        {ticket.subject || CATEGORY_LABEL[ticket.category]}
      </span>
      <span className="mt-0.5 block truncate text-[10px] font-semibold text-[#8A94A6]">
        {protocolo(ticket.id)} · {formatTicketDate(ticket.created_at)}
      </span>
    </span>
    <StatusBadge status={ticket.status} compact />
  </button>
);

const ConversationRow = ({
  ticket,
  active = false,
  onClick,
}: {
  ticket: SupportTicket;
  active?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex w-full items-center gap-3 px-4 py-3.5 text-left transition ${
      active ? "bg-[#F2F5FF]" : "bg-white hover:bg-[#F8FAFF]"
    }`}
  >
    <SupportTeamIcon size={44} />
    <span className="min-w-0 flex-1">
      <span className="flex items-center justify-between gap-3">
        <span className="truncate text-[13.5px] font-bold tracking-[-0.015em] text-[#111827]">
          {ticket.subject || CATEGORY_LABEL[ticket.category]}
        </span>
        <span className="shrink-0 text-[11.5px] font-medium text-[#6B7280]">{formatTicketDate(ticket.updated_at)}</span>
      </span>
      <span className="mt-1 flex items-center gap-2">
        <span className="truncate text-[12px] leading-4 text-[#6B7280]">
          {CATEGORY_LABEL[ticket.category]} · {protocolo(ticket.id)}
        </span>
        {ticket.status === "open" && <span className="h-2 w-2 shrink-0 rounded-full bg-[#EF4444]" />}
      </span>
    </span>
  </button>
);

const StatusBadge = ({ status, compact = false }: { status: SupportTicket["status"]; compact?: boolean }) => (
  <span
    className={`shrink-0 rounded-full font-bold ${
      compact ? "px-2 py-1 text-[9.5px]" : "px-2.5 py-1 text-[10px]"
    } ${
      status === "open"
        ? "bg-[#DBEAFE] text-[#1D4ED8]"
        : "bg-[#DCFCE7] text-[#15803D]"
    }`}
  >
    {status === "open" ? "Aberto" : "Resolvido"}
  </span>
);

const SupportBubble = ({ message }: { message: SupportMessage }) => {
  const isUser = message.sender === "user";
  // Toda resposta do canal aparece como "Suporte Velo". A distinção entre
  // assistente e equipe continua no painel admin.
  const senderLabel = "Suporte Velo";

  // Conversas antigas guardam o cartão de reembolso que existia no chat. Hoje o
  // cartão só diz para pedir aqui o link de cancelamento ou de reembolso.
  if (!isUser && parseSupportMessage(message.message).refundPrompt) {
    return (
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5">
          <SupportTeamIcon />
        </span>
        <div className="w-full max-w-[82%] rounded-[6px_18px_18px_18px] bg-white px-3.5 py-3 shadow-sm ring-1 ring-black/[0.04]">
          <p className="mb-1 text-[11px] font-semibold text-[#6B7280]">{senderLabel}</p>
          <p className="text-[13px] leading-5 text-[#111827]">
            Para cancelar a renovação ou pedir reembolso (até 7 dias da contratação), escreva aqui o que você quer e enviamos o link certo.
          </p>
          <p className="mt-1.5 text-[10px] font-medium text-[#9CA3AF]">{formatTicketTime(message.created_at)}</p>
        </div>
      </div>
    );
  }

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[82%] rounded-[18px_6px_18px_18px] bg-[#2563EB] px-3.5 py-2.5 text-[13px] leading-5 text-white">
          <SupportMessageMedia value={message.message} textClassName="whitespace-pre-wrap" imageClassName="max-h-[260px] max-w-[300px] w-full" />
          <p className="mt-1 text-right text-[10px] font-medium text-white/70">{formatTicketTime(message.created_at)}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5">
        <SupportTeamIcon />
      </span>
      <div className="max-w-[82%] rounded-[6px_18px_18px_18px] bg-white px-3.5 py-2.5 text-[13px] leading-5 text-[#111827] shadow-sm ring-1 ring-black/[0.04]">
        <p className="mb-1 text-[11px] font-semibold text-[#6B7280]">{senderLabel}</p>
        <SupportMessageMedia value={message.message} textClassName="whitespace-pre-wrap" imageClassName="max-h-[260px] max-w-[300px] w-full" />
        <p className="mt-1 text-[10px] font-medium text-[#9CA3AF]">
          {formatTicketTime(message.created_at)}
        </p>
      </div>
    </div>
  );
};

const LoadingLine = ({ label }: { label: string }) => (
  <div className="flex items-center gap-2 rounded-2xl bg-[#F8FAFC] px-3 py-2.5 text-[11.5px] font-semibold text-[#6B7280]">
    <Loader2 size={14} className="animate-spin" />
    {label}
  </div>
);

const EmptyLine = ({ label }: { label: string }) => (
  <div className="flex items-center gap-2 rounded-2xl bg-[#F8FAFC] px-3 py-2.5 text-[11.5px] font-semibold text-[#6B7280]">
    <Inbox size={15} className="text-[#9CA3AF]" />
    {label}
  </div>
);

const TypingBubble = () => (
  <div className="flex items-start gap-2.5">
    <span className="mt-0.5">
      <SupportTeamIcon />
    </span>
    <div className="flex items-center gap-1.5 rounded-[6px_18px_18px_18px] bg-white px-4 py-3 shadow-sm">
      {[0, 130, 260].map((delay) => (
        <span
          key={delay}
          className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#6B7280]"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  </div>
);

export default SupportFloatingWidget;
