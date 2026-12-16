import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowLeft, Check, Link2, Loader2, Plus, StickyNote, Trash2, Unlink, X } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { isSupabaseEnabled, supabase } from "@/integrations/supabase/client";

type Note = {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
  createdAt: string;
};

type Connection = { id: string; from: string; to: string };

const COLORS = [
  { name: "Amarelo", value: "#FDE68A" },
  { name: "Azul", value: "#BFDBFE" },
  { name: "Rosa", value: "#FBCFE8" },
  { name: "Verde", value: "#BBF7D0" },
  { name: "Lilás", value: "#DDD6FE" },
];

const createId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const NotesPage = () => {
  const { user } = useAuth();
  const boardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [connectMode, setConnectMode] = useState(false);
  const [firstConnectionNote, setFirstConnectionNote] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.id || !isSupabaseEnabled) {
      setLoading(false);
      setLoaded(true);
      return;
    }
    let active = true;
    const loadBoard = async () => {
      const { data, error: loadError } = await (supabase as any)
        .from("user_note_boards")
        .select("notes,connections")
        .eq("user_id", user.id)
        .maybeSingle();
      if (!active) return;
      if (loadError) {
        setError("Não foi possível carregar suas notas. Tente atualizar a página.");
      } else if (data) {
        setNotes(Array.isArray(data.notes) ? (data.notes as unknown as Note[]) : []);
        setConnections(Array.isArray(data.connections) ? (data.connections as unknown as Connection[]) : []);
      }
      setLoading(false);
      setLoaded(true);
    };
    void loadBoard();
    return () => { active = false; };
  }, [user?.id]);

  useEffect(() => {
    if (!loaded || !user?.id || !isSupabaseEnabled) return;
    const timer = window.setTimeout(async () => {
      setSaving(true);
      const { error: saveError } = await (supabase as any).from("user_note_boards").upsert({
        user_id: user.id,
        notes: notes as unknown as never,
        connections: connections as unknown as never,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
      setSaving(false);
      if (saveError) setError("Não foi possível salvar. Verifique sua conexão e tente novamente.");
      else setError("");
    }, 450);
    return () => window.clearTimeout(timer);
  }, [notes, connections, loaded, user?.id]);

  const addNote = useCallback(() => {
    const note: Note = {
      id: createId(),
      text: "",
      x: 80 + (notes.length % 5) * 34,
      y: 80 + (notes.length % 5) * 34,
      color: COLORS[notes.length % COLORS.length].value,
      createdAt: new Date().toISOString(),
    };
    setNotes((current) => [...current, note]);
  }, [notes.length]);

  const updateNote = (id: string, changes: Partial<Note>) => {
    setNotes((current) => current.map((note) => note.id === id ? { ...note, ...changes } : note));
  };

  const deleteNote = (id: string) => {
    setNotes((current) => current.filter((note) => note.id !== id));
    setConnections((current) => current.filter((connection) => connection.from !== id && connection.to !== id));
    if (firstConnectionNote === id) setFirstConnectionNote(null);
  };

  const handleNoteClick = (id: string) => {
    if (!connectMode) return;
    if (!firstConnectionNote) {
      setFirstConnectionNote(id);
      return;
    }
    if (firstConnectionNote !== id) {
      const exists = connections.some((connection) =>
        (connection.from === firstConnectionNote && connection.to === id) ||
        (connection.from === id && connection.to === firstConnectionNote),
      );
      if (exists) {
        setConnections((current) => current.filter((connection) =>
          !((connection.from === firstConnectionNote && connection.to === id) ||
            (connection.from === id && connection.to === firstConnectionNote)),
        ));
      } else {
        setConnections((current) => [...current, { id: createId(), from: firstConnectionNote, to: id }]);
      }
    }
    setFirstConnectionNote(null);
    setConnectMode(false);
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>, note: Note) => {
    if ((event.target as HTMLElement).closest("textarea,button")) return;
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { id: note.id, offsetX: event.clientX - rect.left - note.x, offsetY: event.clientY - rect.top - note.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !boardRef.current) return;
    const rect = boardRef.current.getBoundingClientRect();
    const { id, offsetX, offsetY } = dragRef.current;
    updateNote(id, {
      x: Math.max(0, event.clientX - rect.left - offsetX),
      y: Math.max(0, event.clientY - rect.top - offsetY),
    });
  };

  const stopDrag = () => { dragRef.current = null; };

  const notesById = new Map(notes.map((note) => [note.id, note]));

  return (
    <div className="flex min-h-full flex-col gap-5 text-white">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link to="/dashboard" className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/70 transition hover:bg-white/[0.08]" aria-label="Voltar">
            <ArrowLeft size={18} />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <StickyNote size={19} className="text-blue-400" />
              <h1 className="text-2xl font-bold tracking-tight">Notas</h1>
            </div>
            <p className="mt-1 text-sm text-white/50">Seu quadro de ideias, lembretes e conexões</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs text-white/40">{saving ? "Salvando..." : error ? "Atenção ao salvar" : "Salvo automaticamente"}</span>
          <button onClick={() => { setConnectMode((value) => !value); setFirstConnectionNote(null); }} className={`inline-flex h-10 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition ${connectMode ? "border-blue-400 bg-blue-500/20 text-blue-200" : "border-white/10 bg-white/[0.04] text-white/80 hover:bg-white/[0.08]"}`}>
            {connectMode ? <X size={16} /> : <Link2 size={16} />}
            {connectMode ? "Cancelar conexão" : "Conectar notas"}
          </button>
          <button onClick={addNote} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-500">
            <Plus size={17} /> Novo post-it
          </button>
        </div>
      </div>

      {connectMode && (
        <div className="flex items-center gap-2 rounded-xl border border-blue-400/25 bg-blue-500/10 px-4 py-3 text-sm text-blue-100">
          <Link2 size={16} />
          {firstConnectionNote ? "Agora clique no segundo post-it para criar a ligação." : "Clique no primeiro post-it e depois no segundo para ligar os dois."}
        </div>
      )}
      {error && <div className="rounded-xl border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</div>}

      <div className="overflow-auto rounded-2xl border border-white/10 bg-[#111722] shadow-2xl">
        <div
          ref={boardRef}
          className="relative min-h-[850px] min-w-[1100px] overflow-hidden"
          style={{ backgroundImage: "radial-gradient(rgba(148,163,184,0.18) 1px, transparent 1px)", backgroundSize: "24px 24px" }}
        >
          <svg className="pointer-events-none absolute inset-0 h-full w-full" style={{ minHeight: 850 }} aria-hidden="true">
            {connections.map((connection) => {
              const from = notesById.get(connection.from);
              const to = notesById.get(connection.to);
              if (!from || !to) return null;
              const x1 = from.x + 110;
              const y1 = from.y + 82;
              const x2 = to.x + 110;
              const y2 = to.y + 82;
              const middle = (x1 + x2) / 2;
              return <g key={connection.id}><path d={`M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`} fill="none" stroke="#60A5FA" strokeWidth="2.5" strokeDasharray="7 6" /><circle cx={x1} cy={y1} r="4" fill="#60A5FA" /><circle cx={x2} cy={y2} r="4" fill="#60A5FA" /></g>;
            })}
          </svg>

          {loading ? (
            <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white/50"><Loader2 size={18} className="animate-spin" /> Carregando suas notas...</div>
          ) : notes.length === 0 ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center text-white/50">
              <StickyNote size={36} className="mb-3 text-white/25" />
              <p className="font-semibold text-white/75">Seu quadro está vazio</p>
              <p className="mt-1 text-sm">Crie um post-it e comece a organizar suas ideias</p>
              <button onClick={addNote} className="mt-4 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500">Criar primeiro post-it</button>
            </div>
          ) : notes.map((note) => (
            <div
              key={note.id}
              onPointerDown={(event) => startDrag(event, note)}
              onPointerMove={moveDrag}
              onPointerUp={stopDrag}
              onPointerCancel={stopDrag}
              onClick={() => handleNoteClick(note.id)}
              className={`absolute z-10 flex h-[190px] w-[220px] flex-col rounded-md p-3 text-slate-900 shadow-[0_10px_25px_rgba(0,0,0,0.28)] transition-shadow ${connectMode ? "cursor-crosshair ring-2 ring-blue-400" : "cursor-grab active:cursor-grabbing"} ${firstConnectionNote === note.id ? "ring-4 ring-blue-300" : ""}`}
              style={{ left: note.x, top: note.y, backgroundColor: note.color, touchAction: "none" }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-700/60">Post-it</span>
                <div className="flex items-center gap-1">
                  {COLORS.map((color) => (
                    <button key={color.value} title={color.name} aria-label={`Cor ${color.name}`} onClick={(event) => { event.stopPropagation(); updateNote(note.id, { color: color.value }); }} className="h-3 w-3 rounded-full border border-black/15" style={{ backgroundColor: color.value }} />
                  ))}
                  <button title="Excluir post-it" aria-label="Excluir post-it" onClick={(event) => { event.stopPropagation(); deleteNote(note.id); }} className="ml-1 rounded p-1 text-slate-700/70 hover:bg-black/10 hover:text-red-700"><Trash2 size={14} /></button>
                </div>
              </div>
              <textarea
                value={note.text}
                onChange={(event) => updateNote(note.id, { text: event.target.value })}
                onClick={(event) => event.stopPropagation()}
                placeholder="Escreva aqui..."
                className="min-h-0 flex-1 resize-none bg-transparent text-sm font-bold leading-relaxed text-black outline-none placeholder:font-normal placeholder:text-black/45"
              />
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/40">
        <span>{notes.length} post-it{notes.length === 1 ? "" : "s"} · {connections.length} conexão{connections.length === 1 ? "" : "ões"}</span>
        <span>Arraste os post-its para organizar. As alterações ficam salvas na sua conta.</span>
      </div>
    </div>
  );
};

export default NotesPage;
