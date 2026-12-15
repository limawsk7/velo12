import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { LifeBuoy, Loader2, RotateCcw, Send, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

type Msg = { id: string; role: "user" | "assistant" | "admin"; content: string };

const BOAS_VINDAS =
  "Oi! Sou o assistente da Fornece Cloud. Posso verificar sua conta do Mercado Livre e tirar dúvidas sobre a plataforma. Como posso ajudar?";

export default function SupportAssistantWidget() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [ratingTicketId, setRatingTicketId] = useState<string | null>(null);
  const [ratingStars, setRatingStars] = useState(0);
  const [ratingComment, setRatingComment] = useState("");
  const [savingRating, setSavingRating] = useState(false);
  const handledClosedTickets = useRef(new Set<string>());
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const carregar = async () => {
    if (!user) return;
    const { data, error } = await supabase
      .from("support_ai_messages")
      .select("id, role, content")
      .eq("user_id", user.id)
      .eq("archived", false)
      .order("created_at", { ascending: true })
      .limit(200);
    if (error) {
      console.error("Não foi possível carregar o Cloud Suporte:", error);
      return;
    }

    const mensagens = (data ?? []) as Msg[];
    setMsgs(mensagens);
    if (!mensagens.length) return;

    // O Admin resolve support_tickets; esta consulta identifica se o chat da IA
    // está ligado a um ticket encerrado, sem depender do estado local do navegador.
    const { data: closedTicketId, error: closeError } = await supabase.rpc("get_my_closed_support_ticket_for_rating");
    if (closeError) {
      console.error("Não foi possível verificar o encerramento do atendimento:", closeError);
      return;
    }
    if (!closedTicketId || handledClosedTickets.current.has(closedTicketId)) return;

    handledClosedTickets.current.add(closedTicketId);
    setRatingStars(0);
    setRatingComment("");
    setRatingTicketId(closedTicketId);

    // Some imediatamente do chat do cliente. O histórico do Admin permanece em support_messages.
    const { error: archiveError } = await supabase
      .from("support_ai_messages")
      .update({ archived: true })
      .eq("user_id", user.id)
      .eq("archived", false);
    if (archiveError) {
      console.error("Não foi possível arquivar a conversa encerrada:", archiveError);
    }
    setMsgs([]);

    const { data: existingRating, error: ratingError } = await supabase
      .from("support_ticket_ratings")
      .select("id")
      .eq("ticket_id", closedTicketId)
      .maybeSingle();
    if (ratingError) {
      console.error("Não foi possível verificar a avaliação existente:", ratingError);
    } else if (existingRating) {
      setRatingTicketId(null);
    }
  };

  useEffect(() => {
    if (open) void carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user?.id]);

  // Respostas da equipe chegam em tempo real enquanto o chat está aberto.
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => void carregar(), 20000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user?.id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, sending]);

  useEffect(() => {
    if (open && !sending) inputRef.current?.focus();
  }, [open, sending]);

  // O Admin atualiza support_tickets; escuta essa tabela para encerrar o chat da IA na hora.
  useEffect(() => {
    if (!user?.id || !open) return;
    const channel = supabase
      .channel(`cloud-support-resolution:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "support_tickets",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const ticket = payload.new as { status?: string };
          if (ticket.status === "closed") void carregar();
        },
      )
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user?.id]);

  const enviar = async () => {
    const m = text.trim();
    if (!m || sending) return;
    setText("");
    setMsgs((p) => [...p, { id: `tmp-${Date.now()}`, role: "user", content: m }]);
    setSending(true);
    const { data, error } = await supabase.functions.invoke("support-assistant", {
      body: { action: "send", message: m },
    });
    setSending(false);
    if (error || data?.error) {
      let msg = data?.error as string | undefined;
      if (!msg && error && "context" in error) {
        try { msg = (await (error as { context: Response }).context.json())?.error; } catch { /* sem corpo */ }
      }
      setMsgs((p) => [...p, { id: `err-${Date.now()}`, role: "assistant", content: msg ?? "Não consegui responder agora. Tente de novo em instantes." }]);
      return;
    }
    await carregar();
  };

  const enviarAvaliacao = async () => {
    if (!user || !ratingTicketId || ratingStars < 1 || savingRating) return;
    setSavingRating(true);
    const { error } = await supabase.from("support_ticket_ratings").insert({
      ticket_id: ratingTicketId,
      user_id: user.id,
      rating: ratingStars,
      comment: ratingComment.trim() || null,
    });
    setSavingRating(false);
    if (error) {
      console.error("Não foi possível salvar a avaliação:", error);
      return;
    }
    setRatingTicketId(null);
    setRatingComment("");
  };

  const novaConversa = async () => {
    if (!user) return;
    await supabase.from("support_ai_messages").update({ archived: true }).eq("user_id", user.id).eq("archived", false);
    setMsgs([]);
    setRatingTicketId(null);
  };

  if (!user) return null;

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-full bg-[#2563EB] px-4 py-3 text-sm font-semibold text-white shadow-lg transition hover:bg-[#2563EB]"
          aria-label="Abrir ajuda"
        >
          <LifeBuoy size={18} /> Cloud Suporte
        </button>
      )}
      {open && (
        <div className="fixed inset-x-2 bottom-2 z-50 flex h-[75vh] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#101318] text-zinc-100 shadow-2xl sm:inset-x-auto sm:right-5 sm:bottom-5 sm:h-[560px] sm:w-[380px] dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-3 bg-[#2563EB] px-4 py-3 text-white">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15"><LifeBuoy size={18} /></div>
            <div className="flex-1">
              <p className="text-sm font-semibold">Cloud Suporte</p>
              <p className="text-[11px] text-white/70">Respostas na hora sobre sua conta e o Mercado Livre</p>
            </div>
            <button onClick={novaConversa} title="Nova conversa" className="rounded-full p-1.5 hover:bg-white/15"><RotateCcw size={16} /></button>
            <button onClick={() => setOpen(false)} aria-label="Fechar" className="rounded-full p-1.5 hover:bg-white/15"><X size={18} /></button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-sm">
            <Bolha role="assistant" content={BOAS_VINDAS} />
            {msgs.map((m) => <Bolha key={m.id} role={m.role} content={m.content} />)}
            {sending && (
              <div className="flex items-center gap-2 text-zinc-400"><Loader2 size={14} className="animate-spin" /> Verificando…</div>
            )}
            <div ref={endRef} />
          </div>

          {ratingTicketId && (
            <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
              <div className="w-full max-w-[330px] rounded-2xl border border-zinc-700 bg-[#151a23] p-5 text-center shadow-2xl">
                <div className="text-3xl">★</div>
                <h3 className="mt-2 text-base font-bold text-white">Atendimento encerrado</h3>
                <p className="mt-2 text-sm text-zinc-300">Como você avalia o atendimento?</p>
                <div className="mt-4 flex justify-center gap-2" role="radiogroup" aria-label="Avaliação de 1 a 5 estrelas">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button key={star} type="button" onClick={() => setRatingStars(star)} aria-label={`${star} estrelas`} aria-pressed={ratingStars === star} className={`p-1 text-3xl ${ratingStars >= star ? "text-amber-400" : "text-zinc-600"}`}>★</button>
                  ))}
                </div>
                <textarea value={ratingComment} onChange={(event) => setRatingComment(event.target.value)} rows={3} placeholder="Comentário opcional" className="mt-4 w-full resize-none rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white outline-none focus:border-blue-500" />
                <button type="button" onClick={() => void enviarAvaliacao()} disabled={ratingStars === 0 || savingRating} className="mt-4 h-10 w-full rounded-xl bg-blue-600 text-sm font-semibold text-white disabled:opacity-40">{savingRating ? "Enviando..." : "Enviar avaliação"}</button>
                <button type="button" onClick={() => setRatingTicketId(null)} className="mt-3 text-xs text-zinc-400 hover:text-white">Agora não</button>
              </div>
            </div>
          )}

          <div className="flex items-end gap-2 border-t border-zinc-800 p-3">
            <textarea
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void enviar(); } }}
              rows={1}
              placeholder="Escreva sua dúvida…"
              className="max-h-28 min-h-[40px] flex-1 resize-none rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-[#2563EB] dark:border-zinc-700 dark:bg-zinc-800 dark:text-white"
            />
            <button
              onClick={() => void enviar()}
              disabled={!text.trim() || sending}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#2563EB] text-white disabled:opacity-40"
              aria-label="Enviar"
            >
              <Send size={16} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function Bolha({ role, content }: { role: Msg["role"]; content: string }) {
  if (role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-[#2563EB] px-3 py-2 text-white">{content}</div>
      </div>
    );
  }
  return (
    <div className="max-w-[92%]">
      {role === "admin" && <p className="mb-1 text-[11px] font-semibold text-[#1E3A8A] dark:text-blue-300">Cloud Suporte</p>}
      <div className={`prose prose-sm max-w-none text-zinc-100 prose-invert [&_a]:text-[#2563EB] ${role === "admin" ? "rounded-2xl border border-blue-900/60 bg-blue-950/30 px-3 py-2" : ""}`}>
        <ReactMarkdown components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>{content}</ReactMarkdown>
      </div>
    </div>
  );
}
