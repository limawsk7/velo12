import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { ArrowLeft, BadgeCheck, Bell, CheckCircle2, ChevronDown, CreditCard, FlaskConical, Loader2, Lock, MessageCircle, Plug, Search, Shield, Sparkles, Store, Trash2, User, Zap } from "lucide-react";
import { useProfile } from "@/lib/profileContext";
import { useAuth } from "@/contexts/AuthContext";
import { isAdminEmail } from "@/lib/adminAccess";
import { supabase } from "@/integrations/supabase/client";
import PlatformLogo from "@/components/dashboard/PlatformLogo";
import { usePlan } from "@/hooks/usePlan";
import { PlanBadgeIcon, useUpgradeModal } from "@/components/PlansUpgradeModal";
import { PremiumActionButton } from "@/components/PremiumActionButton";
import SupportTab from "@/components/dashboard/SupportTab";
import UpgradeLimitModal from "@/components/UpgradeLimitModal";
import { usePlanLimits } from "@/hooks/usePlanLimits";
import { fetchUserProjects, type UserProject } from "@/lib/userProjects";
import { veloToast } from "@/components/ui/velo-toast";
import { startMercadoLivreOAuth } from "@/lib/mercadoLivreOAuth";
import { salvarRetornoMl } from "@/lib/mlOauthRetorno";
import { getAdminPanelStyle, setAdminPanelStyle, type AdminPanelStyle } from "@/lib/adminPanelStyle";
import { useSandboxMode } from "@/lib/sandboxMode";
import MercadoPagoIntegrationCard from "@/components/dashboard/MercadoPagoIntegrationCard";
import ShopifyIntegrationCard from "@/components/dashboard/ShopifyIntegrationCard";
import { MlConnectedAccount, useMlAccountInfo } from "@/components/dashboard/MlConnectedAccount";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_PREFERENCE_OPTIONS,
  fetchNotificationPreferences,
  saveNotificationPreferences,
  type NotificationPreferenceKey,
  type NotificationPreferences,
} from "@/lib/notifications";

type TabId =
  | "Perfil"
  | "Minhas Lojas"
  | "Integrações"
  | "Plano"
  | "Notificações"
  | "Segurança"
  | "Suporte";

const NAV: { id: TabId; icon: typeof User }[] = [
  { id: "Perfil", icon: User },
  { id: "Minhas Lojas", icon: Store },
  { id: "Integrações", icon: Plug },
  { id: "Plano", icon: CreditCard },
  { id: "Notificações", icon: Bell },
  { id: "Segurança", icon: Shield },
  { id: "Suporte", icon: MessageCircle },
];

const isTabId = (value: string | null): value is TabId => NAV.some((item) => item.id === value);

const normalizeSearch = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

const SettingsPage = () => {
  const [searchParams] = useSearchParams();
  const { pathname, hash } = useLocation();
  const returnTo = useOutletContext<string | undefined>();
  const tabParam = searchParams.get("tab");
  const tab = isTabId(tabParam) ? tabParam : "Perfil";
  const mlError = searchParams.get("ml_error");
  const mlErrorCode = searchParams.get("ml_error_code");
  const mlErrorDescription = searchParams.get("ml_error_description");
  const mlErrorMessages: Record<string, string> = {
    access_denied: "A autorização foi cancelada ou recusada na conta do Mercado Livre.",
    invalid_client: "O Mercado Livre não reconheceu o aplicativo conectado.",
    unauthorized_client: "O aplicativo não está autorizado a solicitar esta conexão.",
    unauthorized_application: "O aplicativo não está autorizado para esta conta ou operação.",
    invalid_scope: "As permissões solicitadas pelo aplicativo não foram aceitas.",
    server_error: "O Mercado Livre apresentou uma falha temporária durante a autorização.",
    temporarily_unavailable: "A autorização do Mercado Livre está temporariamente indisponível.",
  };
  const mlErrorText = mlErrorCode
    ? mlErrorMessages[mlErrorCode] ?? `O Mercado Livre retornou o código: ${mlErrorCode}.`
    : mlError === "missing_params"
      ? "O Mercado Livre retornou sem o código de autorização. Nenhuma conta foi conectada."
      : mlError === "invalid_state"
        ? "A tentativa de conexão expirou ou não corresponde à sessão iniciada. Inicie a conexão novamente."
        : mlError === "token_failed"
          ? "O Mercado Livre autorizou o retorno, mas a troca do código pelo token falhou."
          : mlError === "db_failed"
            ? "A autorização ocorreu, mas não foi possível salvar a conexão na conta."
            : mlError === "authorization_denied"
              ? "O Mercado Livre não concluiu a autorização."
              : "";
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const visibleItems = NAV.filter((item) => normalizeSearch(item.id).includes(normalizeSearch(query)));
  const contentRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const anchor = hash && document.getElementById(hash.slice(1));
    if (anchor) {
      anchor.scrollIntoView();
    } else {
      contentRef.current?.scrollTo({ top: 0 });
      window.scrollTo({ top: 0 });
    }
  }, [tab, hash]);

  return (
    <div className="flex min-h-svh flex-col text-[#111113] dark:text-white md:h-svh md:flex-row md:overflow-hidden">
      <aside className="shrink-0 border-b border-[#E5E7EB] bg-[#F6F7F9] px-4 py-4 dark:border-white/10 dark:bg-[#17171A] md:w-60 md:overflow-y-auto md:border-b-0 md:border-r md:px-4 md:py-6 lg:w-72">
        <div className="flex items-center justify-between gap-2 md:block">
          <div className="mb-6 hidden items-center gap-2 px-3 text-lg font-semibold md:flex">
            <img src="/fornece-cloud.svg" alt="Fornece Cloud" className="size-7 object-contain" />
            Fornece Cloud
          </div>
          <Link
            to={returnTo ?? "/dashboard"}
            replace
            className="inline-flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Voltar ao painel
          </Link>
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-controls="settings-navigation"
            onClick={() => setMenuOpen((open) => !open)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E8EFFF] px-3 py-2.5 text-sm font-semibold text-[#1E40AF] dark:bg-blue-500/15 dark:text-blue-300 md:hidden"
          >
            Seções
            <ChevronDown className={`size-4 ${menuOpen ? "rotate-180" : ""}`} aria-hidden="true" />
          </button>
        </div>
        <div id="settings-navigation" className={`mt-4 md:block ${menuOpen ? "block" : "hidden"}`}>
          <label className="flex items-center gap-2 rounded-full border border-transparent bg-[#EDEFF3] px-3 text-[#525866] focus-within:border-[#2563EB] dark:bg-white/10 dark:text-zinc-300">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              type="search"
              aria-label="Buscar seção de configurações"
              placeholder="Buscar"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[#525866] dark:placeholder:text-zinc-300"
            />
          </label>
          <p className="mb-2 mt-6 px-3 text-xs font-semibold text-[#525866] dark:text-zinc-400">Configurações</p>
          <nav aria-label="Seções de configurações" className="space-y-1">
            {visibleItems.map(({ id, icon: Icon }) => (
              <Link
                key={id}
                to={{ pathname, search: new URLSearchParams({ tab: id }).toString() }}
                aria-current={tab === id ? "page" : undefined}
                onClick={() => setMenuOpen(false)}
                className={`flex min-h-10 items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                  tab === id
                    ? "bg-[#E8EFFF] font-semibold text-[#1E40AF] dark:bg-blue-500/15 dark:text-blue-300"
                    : "hover:bg-black/5 dark:hover:bg-white/10"
                }`}
              >
                <Icon className="size-[18px] shrink-0" aria-hidden="true" />
                {id}
              </Link>
            ))}
            {visibleItems.length === 0 && (
              <p role="status" className="px-3 py-2 text-sm text-[#525866] dark:text-zinc-400">Nenhuma seção encontrada.</p>
            )}
          </nav>
        </div>
      </aside>

      <main ref={contentRef} className="min-w-0 flex-1 px-4 py-6 sm:px-8 md:overflow-y-auto md:py-8 lg:px-12">
        <div className="mx-auto w-full max-w-[880px]">
          <h1 className="mb-8 text-[26px] font-semibold leading-tight tracking-tight md:mb-10 md:text-[30px]">{tab}</h1>
          {mlError && (
            <div role="alert" className="mb-6 rounded-xl border border-red-500/25 bg-red-500/[0.07] px-4 py-3.5 text-sm text-red-700 dark:text-red-300">
              <p className="font-semibold">Não foi possível conectar o Mercado Livre</p>
              <p className="mt-1">{mlErrorText || "Ocorreu um erro durante a autorização."}</p>
              {mlErrorDescription && (
                <p className="mt-2 rounded-lg bg-black/[0.04] px-3 py-2 text-xs dark:bg-white/[0.06]">
                  Detalhe informado pelo Mercado Livre: {mlErrorDescription}
                </p>
              )}
              <p className="mt-2 text-xs opacity-80">Nenhuma alteração foi feita na sua conta do Mercado Livre. Você pode tentar conectar novamente.</p>
            </div>
          )}
          {tab === "Perfil" && <ProfileTab />}
          {tab === "Minhas Lojas" && <StoresTab />}
          {tab === "Integrações" && <IntegrationsTab />}
          {tab === "Plano" && <PlanTab />}
          {tab === "Notificações" && <NotificationsTab />}
          {tab === "Segurança" && <SecurityTab />}
          {tab === "Suporte" && <SupportTab />}
        </div>
      </main>
    </div>
  );
};

/* ──── shared field styles ──── */
const secondaryBtn =
  "inline-flex items-center justify-center px-5 py-2.5 rounded-full border border-black text-[14px] font-medium text-black bg-transparent hover:bg-black hover:text-white transition-colors dark:border-white dark:text-white dark:hover:bg-white dark:hover:text-black";
const divider = "my-6 border-t border-[#F0F0F0] dark:border-white/10";

/* ──── mockup profile: underline fields + solid/outline buttons ──── */
const fieldLabel = "block text-[13px] font-bold text-[#111113] mb-2 dark:text-white";
const underlineInput =
  "w-full h-10 bg-transparent border-0 border-b border-[#E2E2E2] px-0 text-[15px] text-[#0A0A0A] placeholder:text-[#B3B3B3] outline-none transition focus:border-[#2563EB] dark:border-white/15 dark:text-white dark:placeholder:text-zinc-500 dark:focus:border-[#60A5FA]";
const saveBtn =
  "inline-flex items-center justify-center rounded-[6px] bg-[#2563EB] px-6 py-2 text-[13px] font-medium text-white transition hover:bg-[#1D4ED8] dark:bg-[#2563EB] dark:text-white dark:hover:bg-[#1D4ED8]";
const cancelBtn =
  "inline-flex items-center justify-center rounded-[6px] border border-[#DFDFDF] bg-white px-6 py-2 text-[13px] font-medium text-[#111113] transition hover:border-[#111113] dark:border-white/20 dark:bg-transparent dark:text-white dark:hover:border-white";

/* ──── enterprise settings: linhas de duas colunas + input com borda ──── */
const rowDivider = "border-t border-[#EDEDED] dark:border-white/10";
const enterpriseInput =
  "w-full h-[38px] rounded-[9px] border border-[#E6E6E6] bg-white px-3 text-[13px] text-[#111113] shadow-[0_1px_2px_rgba(0,0,0,0.03)] placeholder:text-[#B5B5B5] outline-none transition focus:border-[#2563EB] dark:border-white/15 dark:bg-transparent dark:text-white dark:placeholder:text-zinc-500 dark:focus:border-[#60A5FA]";
const inputLabel = "mb-1.5 block text-[12px] font-medium tracking-[-0.005em] text-[#4A4A4A] dark:text-zinc-400";
const photoUploadBtn =
  "inline-flex items-center justify-center rounded-[9px] bg-[#2563EB] px-3.5 py-[7px] text-[12.5px] font-medium text-white transition hover:bg-[#1D4ED8] dark:bg-[#2563EB] dark:text-white dark:hover:bg-[#1D4ED8]";
const photoRemoveBtn =
  "inline-flex items-center justify-center rounded-[9px] border border-[#E6E6E6] bg-white px-3.5 py-[7px] text-[12.5px] font-medium text-[#111113] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-[#111113] dark:border-white/20 dark:bg-transparent dark:text-white dark:hover:border-white";

/* Linha de configuração: rótulo (semibold) + descrição em cinza à esquerda,
   campo com micro-label à direita. Empilha no mobile. */
const FieldRow = ({
  label,
  desc,
  fieldLabel: fieldLabelText,
  children,
}: {
  label: string;
  desc: string;
  fieldLabel?: string;
  children: React.ReactNode;
}) => (
  <div className="flex flex-col gap-2.5 py-5 md:flex-row md:items-center md:justify-between md:gap-10">
    <div className="md:max-w-[330px]">
      <p className="text-[13px] font-semibold tracking-[-0.005em] text-[#111113] dark:text-white">{label}</p>
      <p className="mt-0.5 text-[12px] leading-[1.45] text-[#9A9A9A] dark:text-zinc-400">{desc}</p>
    </div>
    <div className="w-full md:w-[300px] md:shrink-0">
      {fieldLabelText && <label className={inputLabel}>{fieldLabelText}</label>}
      {children}
    </div>
  </div>
);

/* Selo do plano exibido ao lado do nome. Assinantes ganham o selo colorido do
   plano; quem não tem assinatura vê apenas o texto "Gratuito". */
const PLAN_BADGE: Record<string, { label: string; className: string }> = {
  go: {
    label: "Go",
    className:
      "border-white/85 bg-gradient-to-br from-[#fbfbfa] via-[#ececea] to-[#c8c8c4] text-[#383835] shadow-[inset_0_1px_0_rgba(255,255,255,0.95)]",
  },
  base: {
    label: "Base",
    className:
      "border-white/85 bg-gradient-to-br from-[#fbfbfa] via-[#ececea] to-[#c8c8c4] text-[#383835] shadow-[inset_0_1px_0_rgba(255,255,255,0.95)]",
  },
  pro: {
    label: "Pro",
    className:
      "border-white/75 bg-gradient-to-br from-[#9287ff] via-[#6953ef] to-[#4925df] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.38)]",
  },
  business: {
    label: "Business",
    className:
      "border-white/70 bg-gradient-to-br from-[#313131] via-[#181818] to-[#050505] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]",
  },
};

const PlanSeal = () => {
  const { plan, status, loading } = usePlan();
  if (loading) return null;

  const badge = status === "active" ? PLAN_BADGE[plan] : undefined;

  if (!badge) {
    return (
      <span className="text-[12px] font-medium text-[#9A9A9A] dark:text-zinc-400">Gratuito</span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-[3px] text-[11px] font-semibold leading-none ${badge.className}`}
    >
      <BadgeCheck size={11} strokeWidth={2.5} />
      {badge.label}
    </span>
  );
};

const AdminPanelStyleField = () => {
  const [selectedStyle, setSelectedStyle] = useState<AdminPanelStyle>(() => getAdminPanelStyle());
  const options: Array<{ label: "Old" | "Atual"; value: AdminPanelStyle }> = [
    { label: "Old", value: "old" },
    { label: "Atual", value: "current" },
  ];

  const handleStyleChange = (style: AdminPanelStyle) => {
    setSelectedStyle(style);
    setAdminPanelStyle(style);
  };

  return (
    <FieldRow label="Estilo de painel admin" desc="Controle reservado para administradores." fieldLabel="Versão">
      <div className="grid h-[38px] grid-cols-2 gap-1 rounded-[9px] border border-[#E6E6E6] bg-[#F7F7F7] p-1 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-white/15 dark:bg-white/5">
        {options.map((option) => {
          const active = selectedStyle === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => handleStyleChange(option.value)}
              className={`rounded-[6px] text-[12.5px] font-medium transition ${
                active
                  ? "bg-white text-[#111113] shadow-[0_1px_3px_rgba(0,0,0,0.08)] dark:bg-white dark:text-black"
                  : "text-[#8A8A8A] hover:text-[#111113] dark:text-zinc-500 dark:hover:text-white"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </FieldRow>
  );
};

const SandboxField = ({ accountKey }: { accountKey?: string | null }) => {
  const [enabled, setEnabled] = useSandboxMode(accountKey);
  const options = [
    { label: "Desligada", value: false },
    { label: "Ligada", value: true },
  ];

  return (
    <FieldRow
      label="Sandbox"
      desc="Controle reservado para esta conta admin testar assinatura sem pagamento e reembolso fora do prazo."
      fieldLabel="Modo"
    >
      <div className="space-y-2">
        <div className="grid h-[38px] grid-cols-2 gap-1 rounded-[9px] border border-[#E6E6E6] bg-[#F7F7F7] p-1 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-white/15 dark:bg-white/5">
          {options.map((option) => {
            const active = enabled === option.value;
            return (
              <button
                key={option.label}
                type="button"
                aria-pressed={active}
                onClick={() => setEnabled(option.value)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-[6px] text-[12.5px] font-medium transition ${
                  active
                    ? option.value
                      ? "bg-[#2563EB] text-white shadow-[0_2px_8px_rgba(37,99,235,0.25)]"
                      : "bg-white text-[#111113] shadow-[0_1px_3px_rgba(0,0,0,0.08)] dark:bg-white dark:text-black"
                    : "text-[#8A8A8A] hover:text-[#111113] dark:text-zinc-500 dark:hover:text-white"
                }`}
              >
                {option.value && <FlaskConical size={13} />}
                {option.label}
              </button>
            );
          })}
        </div>
        <p className={`text-[11.5px] leading-[1.4] ${enabled ? "text-[#2563EB]" : "text-[#9A9A9A] dark:text-zinc-500"}`}>
          {enabled
            ? "Ligado só para esta conta. O checkout muda para ativação de teste e o reembolso aceita fora dos 7 dias."
            : "Desligado. Pagamentos e reembolsos seguem as regras normais."}
        </p>
      </div>
    </FieldRow>
  );
};

/* ══ Profile ════════════════════════════════════════════ */
const ProfileTab = () => {
  const { nome, foto, setNome, setFoto } = useProfile();
  const { user, role } = useAuth();
  const [nomeEditado, setNomeEditado] = useState(nome);
  const [telefone, setTelefone] = useState("");
  const [telefoneOriginal, setTelefoneOriginal] = useState("");
  const [cpfCnpj, setCpfCnpj] = useState("");
  const [fotoPreview, setFotoPreview] = useState<string | null>(foto);
  const [fotoFile, setFotoFile] = useState<string | null>(null);
  const [fotoRemovida, setFotoRemovida] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 900_000) {
      veloToast.error("Escolha uma imagem menor que 900 KB.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || "");
      setFotoPreview(url);
      setFotoFile(url);
      setFotoRemovida(false);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoverFoto = () => {
    setFotoPreview(null);
    setFotoFile(null);
    setFotoRemovida(true);
    if (inputRef.current) inputRef.current.value = "";
  };

  useEffect(() => {
    if (!user?.id) return;
    supabase
      .from("profiles")
      .select("whatsapp")
      .eq("user_id", user.id)
      .single()
      .then(({ data }) => {
        if (data?.whatsapp) {
          setTelefone(data.whatsapp);
          setTelefoneOriginal(data.whatsapp);
        }
      });
  }, [user?.id]);

  const handleCancelar = () => {
    setNomeEditado(nome);
    setTelefone(telefoneOriginal);
    setFotoPreview(foto);
    setFotoFile(null);
    setFotoRemovida(false);
  };

  const handleSalvar = async () => {
    const toastId = veloToast.loading("Salvando configurações...");
    try {
      if (user?.id) {
        const profilePayload = {
          display_name: nomeEditado,
          whatsapp: telefone,
          ...(fotoRemovida ? { avatar_url: null } : fotoFile ? { avatar_url: fotoFile } : {}),
        };

        const { data: updated, error } = await supabase
          .from("profiles")
          .update(profilePayload)
          .eq("user_id", user.id)
          .select("user_id");

        if (error) throw error;

        if (!updated || updated.length === 0) {
          const { error: insertError } = await supabase.from("profiles").insert({
            user_id: user.id,
            ...profilePayload,
          });

          if (insertError) throw insertError;
        }
      }

      setNome(nomeEditado);
      if (fotoRemovida) setFoto("");
      else if (fotoFile) setFoto(fotoFile);
      setFotoRemovida(false);
      setFotoFile(null);
      veloToast.success("Configurações salvas com sucesso.", { id: toastId });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível salvar as configurações.";
      veloToast.error(message, { id: toastId });
    }
  };

  const avatarSrc = fotoRemovida ? null : (fotoPreview ?? foto);
  // Fallback de iniciais quando não há foto (evita imagem padrão externa quebrada).
  const iniciais = (nome || user?.email || "U")
    .split(/[\s@]/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
  const metadataRole =
    (user?.app_metadata?.role as string | undefined) ??
    (user?.user_metadata?.role as string | undefined) ??
    null;
  const isAdmin = role === "admin" || metadataRole === "admin" || isAdminEmail(user?.email);
  const [sandboxEnabled] = useSandboxMode(user?.id ?? user?.email ?? null);
  const sandboxIdentityEnabled = isAdmin && sandboxEnabled;

  return (
    <div data-dashboard-tour="configuracoes-perfil">
      {/* Identidade: foto + nome com selo do plano ao lado; ações de foto abaixo */}
      <div className="pb-5">
        <div className="flex items-center gap-3.5">
          <div className={`flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full text-[16px] font-semibold ${
            sandboxIdentityEnabled
              ? "bg-blue-50 text-[#2563EB] dark:bg-blue-500/10 dark:text-blue-300"
              : "bg-[#2F2F2F] text-white dark:bg-white dark:text-black"
          }`}>
            {sandboxIdentityEnabled ? <FlaskConical size={21} /> : avatarSrc ? <img src={avatarSrc} alt="Foto de perfil" className="h-full w-full object-cover" /> : iniciais}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[#111113] dark:text-white">
                {sandboxIdentityEnabled ? "Conta Sandbox" : nomeEditado || nome || (user?.email?.split("@")[0] ?? "Sua conta")}
              </p>
              {sandboxIdentityEnabled ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2 py-[3px] text-[11px] font-semibold leading-none text-[#2563EB]">
                  <FlaskConical size={11} strokeWidth={2.5} />
                  Sandbox
                </span>
              ) : (
                <PlanSeal />
              )}
            </div>
            <p className="mt-0.5 truncate text-[12px] text-[#9A9A9A] dark:text-zinc-400">
              {sandboxIdentityEnabled ? "sandbox@velo.test" : user?.email ?? ""}
            </p>
          </div>
        </div>

        {sandboxIdentityEnabled && (
          <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-3 text-[12px] leading-[1.45] text-blue-800 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
            Você está testando na Conta Sandbox. Seu nome, e-mail, plano real e cobranças reais não serão alterados.
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => inputRef.current?.click()} className={photoUploadBtn}>
            Enviar foto
          </button>
          <button type="button" onClick={handleRemoverFoto} className={photoRemoveBtn}>
            Remover
          </button>
        </div>
        <p className="mt-1.5 text-[11.5px] text-[#9A9A9A] dark:text-zinc-400">Formato quadrado (1:1), até 900 KB.</p>

        <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={handleFoto} />
      </div>

      <div className={rowDivider} />

      {/* Linhas de duas colunas */}
      <FieldRow label="Nome" desc="Como você aparece na sua conta e nas suas lojas." fieldLabel="Nome completo">
        <input
          className={enterpriseInput}
          placeholder="Seu nome"
          value={nomeEditado}
          onChange={(e) => setNomeEditado(e.target.value)}
        />
      </FieldRow>

      <div className={rowDivider} />

      <FieldRow label="Telefone" desc="Usado para contato e recuperação da sua conta." fieldLabel="Telefone">
        <input
          className={enterpriseInput}
          placeholder="(00) 00000-0000"
          value={telefone}
          onChange={(e) => setTelefone(e.target.value)}
        />
      </FieldRow>

      <div className={rowDivider} />

      <FieldRow label="CPF/CNPJ" desc="Necessário para emissão de notas fiscais e repasses." fieldLabel="Documento">
        <input
          className={enterpriseInput}
          placeholder="000.000.000-00"
          value={cpfCnpj}
          onChange={(e) => setCpfCnpj(e.target.value)}
        />
      </FieldRow>

      <div className={rowDivider} />

      <FieldRow label="E-mail" desc="Endereço de login da conta. Para trocar, confirme pelo link enviado ao novo e-mail." fieldLabel="E-mail">
        <TrocarEmailField />
      </FieldRow>

      <div className={rowDivider} />

      {isAdmin && (
        <>
          <AdminPanelStyleField />
          <div className={rowDivider} />
          <SandboxField accountKey={user?.id ?? user?.email ?? null} />
          <div className={rowDivider} />
        </>
      )}

      {/* Ações */}
      <div className="mt-6 flex items-center justify-end gap-2.5">
        <button onClick={handleCancelar} className={cancelBtn}>Cancelar</button>
        <button onClick={handleSalvar} className={saveBtn}>Salvar alterações</button>
      </div>

    </div>
  );
};

/* ══ Stores ═════════════════════════════════════════════ */
const LegacyStoresTab = () => (
  <div className="space-y-4">
    <h2 className="text-[18px] font-semibold text-[#0A0A0A] dark:text-white mb-1">Minhas lojas</h2>
    <p className="text-[13px] text-[#737373] dark:text-zinc-400 mb-4">Gerencie as lojas conectadas à sua conta.</p>

    <div className="p-4 rounded-2xl border border-[#E5E5E5] dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2.5">
          <p className="font-normal text-[#0A0A0A] dark:text-white">Fornece Cloud</p>
          <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-black text-white font-semibold dark:bg-white dark:text-black">Ativa</span>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 text-sm sm:gap-4">
        <div><p className="text-[#A3A3A3] dark:text-zinc-500 text-xs uppercase tracking-wider">Template</p><p className="font-medium text-[#0A0A0A] dark:text-white mt-0.5">Moderno</p></div>
        <div><p className="text-[#A3A3A3] dark:text-zinc-500 text-xs uppercase tracking-wider">Produtos</p><p className="font-medium text-[#0A0A0A] dark:text-white mt-0.5">8</p></div>
        <div><p className="text-[#A3A3A3] dark:text-zinc-500 text-xs uppercase tracking-wider">Vendas</p><p className="font-medium text-[#0A0A0A] dark:text-white mt-0.5">23</p></div>
      </div>
    </div>
    <button className={secondaryBtn}>+ Nova loja</button>
  </div>
);

/* ══ Integrations ════════════════════════════════════════ */
const formatProjectDate = (value: string) =>
  new Date(value).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });

/* Os projetos (lojas completas e páginas de venda) moram no Supabase, em
   user_projects. Antes esta aba lia uma lista do localStorage escrita pelo
   onboarding, então quem criava página com IA continuava vendo "nenhuma loja". */
const StoresTab = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [projects, setProjects] = useState<UserProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) {
      setProjects([]);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setErro(null);

    void (async () => {
      try {
        const data = await fetchUserProjects();
        if (!active) return;
        setProjects(
          [...data].sort(
            (a, b) => new Date(b.last_edited_at).getTime() - new Date(a.last_edited_at).getTime(),
          ),
        );
      } catch (error) {
        console.error("Falha ao carregar projetos:", error);
        if (active) setErro("Não foi possível carregar suas lojas agora.");
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [user?.id]);

  return (
    <div>
      <h2 className="text-[18px] font-semibold text-[#0A0A0A] dark:text-white">Minhas lojas</h2>
      <p className="mt-1 text-[13px] text-[#737373] dark:text-zinc-400">
        Lojas completas e páginas de venda criadas pela sua conta.
      </p>

      <div className="mt-5 space-y-2.5">
        {loading ? (
          <div className="flex items-center gap-2 py-10 text-[13px] text-[#9A9A9A]">
            <Loader2 size={14} className="animate-spin" />
            Carregando suas lojas...
          </div>
        ) : erro ? (
          <div className="rounded-2xl border border-[#F0D2D2] bg-[#FEF6F6] p-5 text-[13px] text-[#B42318] dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
            {erro}
          </div>
        ) : projects.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#D8DEE9] bg-[#F8FAFC] p-6 text-center dark:border-zinc-800 dark:bg-zinc-950">
            <p className="text-[13px] font-medium text-[#111113] dark:text-white">Nenhuma loja criada ainda.</p>
            <p className="mt-1 text-[12.5px] text-[#697386] dark:text-zinc-400">
              Crie uma loja completa ou uma página de venda com IA para ela aparecer aqui.
            </p>
            <button
              type="button"
              onClick={() => navigate("/dashboard/minha-loja")}
              className="mt-4 inline-flex h-9 items-center justify-center rounded-[9px] bg-[#2563EB] px-4 text-[12.5px] font-medium text-white transition hover:bg-[#1D4ED8] dark:bg-[#2563EB] dark:text-white dark:hover:bg-[#1D4ED8]"
            >
              Criar projeto
            </button>
          </div>
        ) : (
          projects.map((project) => {
            const isLoja = project.tipo_projeto === "loja_completa";
            const publicado = project.status === "publicado";
            return (
              <button
                key={project.id}
                type="button"
                onClick={() =>
                  navigate(`/minha-loja/editor/${project.id}`, {
                    state: { projectId: project.id, sourceId: project.source_id },
                  })
                }
                className="flex w-full items-center gap-3 rounded-2xl border border-[#E5E5E5] p-4 text-left transition hover:border-[#111113] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-white/40 sm:p-5"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-[#F4F4F5] text-[#6B6B70] dark:bg-white/5 dark:text-zinc-300">
                  {isLoja ? <Store size={17} /> : <Sparkles size={17} />}
                </span>

                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium text-[#0A0A0A] dark:text-white">
                    {project.nome || (isLoja ? "Minha loja" : "Página de venda")}
                  </span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-[#9A9A9A] dark:text-zinc-500">
                    {isLoja ? "Loja completa" : "Página de venda"} · editada em{" "}
                    {formatProjectDate(project.last_edited_at)}
                  </span>
                </span>

                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    publicado
                      ? "bg-[#ECFDF3] text-[#15803D] dark:bg-emerald-500/15 dark:text-emerald-300"
                      : "bg-[#F4F4F5] text-[#6B6B70] dark:bg-white/10 dark:text-zinc-300"
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  {publicado ? "Publicada" : "Rascunho"}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};

type Integration = { platform: string; label: string; connected: boolean; loading?: boolean; comingSoon?: boolean };

const IntegrationsTab = () => {
  const { user, role } = useAuth();
  const isAdmin = role === "admin" || isAdminEmail(user?.email);
  const planLimits = usePlanLimits();
  // Integrações ficam liberadas em todos os planos, inclusive no gratuito.
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [integrations, setIntegrations] = useState<Integration[]>([
    { platform: "mercadolivre", label: "Mercado Livre", connected: false, loading: true },
    { platform: "shopee",       label: "Shopee",        connected: false, comingSoon: true },
    { platform: "amazon",       label: "Amazon",        connected: false, comingSoon: true },
    { platform: "shopify",      label: "Shopify",       connected: false, comingSoon: true },
  ]);

  const mlConnected = integrations.some((item) => item.platform === "mercadolivre" && item.connected);
  const mlAccount = useMlAccountInfo(!!user && mlConnected);

  useEffect(() => {
    if (!user) return;
    supabase
      .from("user_integrations")
      .select("platform")
      .eq("user_id", user.id)
      .then(({ data }) => {
        const connected = new Set((data ?? []).map((r: { platform: string }) => r.platform));
        setIntegrations((prev) =>
          prev.map((i) => ({
            ...i,
            connected: i.platform === "mercadolivre" ? connected.has(i.platform) : false,
            loading: false,
          }))
        );
      });
  }, [user]);

  const handleConnect = async (platform: string) => {
    if (platform === "mercadolivre" && user) {
      const toastId = veloToast.loading("Conectando com o Mercado Livre...");
      try {
        // Nova aba: a pessoa autoriza no Mercado Livre e volta para esta tela.
        salvarRetornoMl({ origem: "config" });
        await startMercadoLivreOAuth({ novaAba: true });
        veloToast.dismiss(toastId);
      } catch (err) {
        veloToast.error("Não foi possível iniciar a conexão com o Mercado Livre", { id: toastId });
        return;
      }
      return;
    }

    if (platform !== "mercadolivre") {
      if (planLimits.loading) return;

      if (!planLimits.canConnectMarketplace) {
        setUpgradeModalOpen(true);
      }
    }
  };

  const handleDisconnect = async (platform: string) => {
    if (platform !== "mercadolivre" || !user) return;

    setIntegrations((prev) =>
      prev.map((item) => (item.platform === platform ? { ...item, loading: true } : item))
    );
    const toastId = veloToast.loading("Desconectando Mercado Livre...");
    const { error } = await supabase
      .from("user_integrations")
      .delete()
      .eq("user_id", user.id)
      .eq("platform", platform);

    if (error) {
      veloToast.error("Não foi possível desconectar o Mercado Livre", { id: toastId });
      setIntegrations((prev) =>
        prev.map((item) => (item.platform === platform ? { ...item, loading: false } : item))
      );
      return;
    }

    veloToast.success("Mercado Livre desconectado", { id: toastId });
    setIntegrations((prev) =>
      prev.map((item) => (item.platform === platform ? { ...item, connected: false, loading: false } : item))
    );
  };
  const marketplaceUpgradeTargetPlan: "pro" | "business" = planLimits.plan === "pro" ? "business" : "pro";
  const marketplaceUpgradeBenefits = marketplaceUpgradeTargetPlan === "business"
    ? ["Marketplaces ilimitados", "Produtos ilimitados", "Analytics premium", "Processamento prioritário"]
    : ["Até 2 marketplaces", "Publicação automática", "Monitoramento básico 24h", "Suporte prioritário"];

  return (
    <div>
      <h2 className="text-[18px] font-semibold text-[#0A0A0A] dark:text-white mb-1">Integrações</h2>
      <p className="text-[13px] text-[#737373] dark:text-zinc-400 mb-5">Conecte suas plataformas de venda e recebimento.</p>

      {isAdmin && (
        <div className="mb-4">
          <h3 className="mb-2 text-[13px] font-semibold text-[#0A0A0A] dark:text-white">Pagamentos</h3>
          <MercadoPagoIntegrationCard />
        </div>
      )}

      {isAdmin && (
        <div className="mb-4">
          <h3 className="mb-2 text-[13px] font-semibold text-[#0A0A0A] dark:text-white">Loja</h3>
          <ShopifyIntegrationCard />
        </div>
      )}

      <h3 className="mb-2 text-[13px] font-semibold text-[#0A0A0A] dark:text-white">Marketplaces</h3>

      <div className="relative">
      <div className="space-y-2.5">
        {integrations.map((i) => (
          <div
            key={i.platform}
            title={i.comingSoon ? "Disponível em breve" : undefined}
            className={`flex flex-col gap-3 rounded-xl border border-[#E5E5E5] p-4 dark:border-zinc-800 dark:bg-zinc-950 sm:flex-row sm:items-center sm:justify-between ${
              i.comingSoon ? "bg-[#F7F7F7] dark:bg-zinc-900" : ""
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#E5E5E5] bg-white p-1 dark:border-white/10 dark:bg-white">
                <PlatformLogo platform={i.label} size={38} />
              </span>
              <div className="min-w-0">
                <span className="block min-w-0 truncate text-[14px] font-normal text-[#0A0A0A] dark:text-white">{i.label}</span>
                {i.platform === "mercadolivre" && i.connected && !i.loading ? (
                  <MlConnectedAccount info={mlAccount.data} loading={mlAccount.isLoading} failed={mlAccount.isError} />
                ) : null}
              </div>
            </div>
            {i.loading ? (
              <Loader2 size={16} className="animate-spin text-[#A3A3A3] dark:text-zinc-400" />
            ) : i.comingSoon ? (
              <span className="flex w-fit items-center gap-1.5 rounded-full bg-[#E5E5E5] px-2.5 py-1 text-[11px] font-normal text-[#737373] dark:bg-zinc-800 dark:text-zinc-400">
                Em breve
              </span>
            ) : i.connected ? (
              <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
                <span className="flex min-w-0 items-center gap-1.5 rounded-full bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white dark:bg-[#2563EB] dark:text-white">
                  <CheckCircle2 size={12} /> Conectado
                </span>
                <button
                  type="button"
                  onClick={() => handleDisconnect(i.platform)}
                  className="shrink-0 rounded-full border border-[#E5E5E5] bg-white px-3 py-1 text-[11px] font-semibold text-[#0A0A0A] transition hover:border-[#0A0A0A] dark:border-white/10 dark:bg-zinc-950 dark:text-white dark:hover:border-white"
                >
                  Desconectar
                </button>
              </div>
            ) : (
              <button
                onClick={() => handleConnect(i.platform)}
                className="w-full rounded-full bg-[#2563EB] px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#1D4ED8] dark:bg-[#2563EB] dark:text-white dark:hover:bg-[#1D4ED8] sm:w-auto"
              >
                Conectar +
              </button>
            )}
          </div>
        ))}
      </div>
      </div>

      <p className="mt-4 text-[11px] text-[#A3A3A3] dark:text-zinc-400">
        Mercado Livre é a única integração disponível agora. Shopee, Amazon e Shopify chegam em breve.
      </p>

      <UpgradeLimitModal
        open={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        title="Limite de marketplaces atingido"
        message="Seu plano atual não permite conectar outro marketplace. Faça upgrade para liberar mais integrações."
        cta={marketplaceUpgradeTargetPlan === "business" ? "Upgrade Business" : "Desbloquear operação completa"}
        targetPlan={marketplaceUpgradeTargetPlan}
        benefits={marketplaceUpgradeBenefits}
      />
    </div>
  );
};

/* ══ Plan ════════════════════════════════════════════════ */
const PLAN_DATA = [
  { id: "gratis", name: "Grátis", price: "R$0", period: "", description: "Para explorar o Fornece Cloud sem compromisso antes de começar a vender.", features: ["Exploração do catálogo", "Dashboard demonstrativo", "IA básica de teste"] },
  {
    id: "base", name: "Base", price: "R$97,00", period: "15 dias de acesso", paymentNote: "ou 12x de R$ 10,10",
    description: "Para começar a organizar e acelerar suas publicações.",
    features: ["Até 50 anúncios ativos no Mercado Livre", "50 publicações durante o período", "1 marketplace conectado", "1 página de vendas", "20 imagens com IA", "3 avatares IA", "40 mensagens Atlas por dia", "Analytics e monitoramento básicos"],
  },
  {
    id: "pro", name: "Pro", price: "R$149,90", period: "30 dias de acesso", paymentNote: "ou 12x de R$ 15,57",
    description: "Mais capacidade, automação e ferramentas para crescer.",
    features: ["Até 300 anúncios ativos no Mercado Livre", "300 publicações durante o período", "Publicação em lote e com variações", "Sincronização automática de preço e estoque", "Até 2 marketplaces conectados", "3 agentes IA e 3 automações", "10 páginas de vendas e 3 lojas", "100 imagens e 10 vídeos IA", "10 avatares IA e 150 mensagens Atlas/dia", "Relatórios avançados e suporte prioritário"],
  },
  {
    id: "business", name: "Business", price: "R$297,00", period: "Acesso vitalício", paymentNote: "ou 12x de R$ 30,76",
    description: "A experiência completa, com acesso sem mensalidade.",
    features: ["Anúncios ilimitados no Mercado Livre", "Publicações sem limite mensal", "Publicação em lote e com variações", "Sincronização automática de preço e estoque", "Marketplaces ilimitados", "Agentes IA e automações ilimitados", "Páginas de vendas e lojas ilimitadas", "300 imagens e 30 vídeos IA por mês", "30 avatares IA e 400 mensagens Atlas/dia", "Analytics premium e monitoramento premium", "Respostas automáticas ilimitadas", "Relatórios avançados, API e suporte dedicado"],
  },
];

const PlanTab = () => {
  const upgradeModal = useUpgradeModal();
  const { plan } = usePlan();
  const { user, role } = useAuth();
  const [sandboxEnabled] = useSandboxMode(user?.id ?? user?.email ?? null);
  const sandboxPlansEnabled = sandboxEnabled && (role === "admin" || isAdminEmail(user?.email));
  const normalizedPlan = plan;
  const paidPlans = PLAN_DATA.filter((p) => p.id === "base" || p.id === "pro" || p.id === "business");

  const openUpgrade = (planId: string) => {
    if (sandboxPlansEnabled) {
      upgradeModal.open({ defaultPlan: planId === "business" ? "business" : planId === "base" ? "base" : "pro" });
      return;
    }

    window.location.assign("https://landing-velo-production.up.railway.app/");
  };

  return (
    <div className="pb-10">
      <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-[#111113] dark:text-white">
            Escolha seu plano
          </h2>
          <p className="mt-1 max-w-[520px] text-[13px] leading-relaxed text-[#737373] dark:text-zinc-400">
            Compare os três planos do Fornece Cloud e escolha o nível ideal para sua operação.
          </p>
        </div>
        <span className="inline-flex w-fit items-center gap-2 rounded-full border border-[#E8E8E8] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#3F3F46] shadow-[0_10px_24px_rgba(15,15,15,0.04)] dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-200">
          <Zap size={12} fill="currentColor" />
          Planos atuais
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {paidPlans.map((p) => {
          const isCurrent = p.id === normalizedPlan;
          const isPro = p.id === "pro";
          return (
            <article
              key={p.id}
              className={`relative flex min-h-[440px] flex-col rounded-[24px] border bg-white p-5 shadow-[0_18px_54px_rgba(15,15,15,0.055)] transition duration-200 dark:bg-zinc-950 ${
                isPro
                  ? "border-[#111113] ring-1 ring-black/10"
                  : isCurrent
                    ? "border-[#111113] dark:border-white"
                    : "border-[#E8E8E8] dark:border-white/10"
              }`}
            >
              {isPro ? (
                <span aria-hidden="true" className="absolute inset-x-5 top-0 h-[3px] rounded-b-full bg-[#111113]" />
              ) : null}

              <div className="flex items-start justify-between gap-3">
                <div>
                  {/* Mesmo selo do modal de planos, importado de lá para os dois
                      não divergirem. */}
                  <PlanBadgeIcon variant={p.id as "base" | "pro" | "business"} />
                  <h3 className="mt-5 text-[19px] font-semibold tracking-[-0.02em] text-[#111113] dark:text-white">
                    {p.name}
                  </h3>
                </div>
                {isCurrent ? (
                  <span className="rounded-full bg-[#111113] px-2.5 py-1 text-[10px] font-semibold text-white dark:bg-white dark:text-black">
                    Atual
                  </span>
                ) : isPro ? (
                  <span className="rounded-full bg-[#F2F2F2] px-2.5 py-1 text-[10px] font-semibold text-[#111113] dark:bg-white/10 dark:text-white">
                    Mais escolhido
                  </span>
                ) : null}
              </div>

              <p className="mt-4 min-h-[54px] text-[13px] leading-relaxed text-[#737373] dark:text-zinc-400">
                {p.description}
              </p>

              <div className="mt-5 flex flex-wrap items-end gap-x-2 gap-y-1 text-[#111113] dark:text-white">
                <span className="text-[34px] font-semibold leading-none tracking-[-0.045em]">{p.price}</span>
                <span className="pb-1 text-[12px] text-[#737373] dark:text-zinc-400">{p.period}</span>
              </div>
              {"paymentNote" in p && p.paymentNote && (
                <p className="mt-2 text-[12px] text-[#737373] dark:text-zinc-400">{p.paymentNote}</p>
              )}

              <PremiumActionButton
                type="button"
                disabled={isCurrent && !sandboxPlansEnabled}
                onClick={() => openUpgrade(p.id)}
                background="linear-gradient(180deg,#1F2633 0%,#111722 52%,#0B101A 100%)"
                className="mt-5 h-10 w-full rounded-[10px] px-4 text-[12.5px] disabled:cursor-default disabled:bg-[#EFEFEF] disabled:text-[#A3A3A3] disabled:shadow-none disabled:hover:translate-y-0 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
              >
                {sandboxPlansEnabled ? "Testar no Sandbox" : isCurrent ? "Plano atual" : "Fazer upgrade"}
              </PremiumActionButton>

              
              <ul className="mt-5 flex-1 space-y-3">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2 text-[12px] leading-snug text-[#27272A] dark:text-zinc-200">
                    <BadgeCheck size={14} className="mt-0.5 shrink-0 text-[#111113] dark:text-white" fill="currentColor" strokeWidth={1.8} />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>

    </div>
  );
};

/* ══ Notifications ═══════════════════════════════════════ */
const NotificationsTab = () => {
  const { user } = useAuth();
  const [preferences, setPreferences] = useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<NotificationPreferenceKey | null>(null);

  useEffect(() => {
    if (!user?.id) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    fetchNotificationPreferences(user.id)
      .then((prefs) => {
        if (!cancelled) setPreferences(prefs);
      })
      .catch((error) => {
        console.warn("[notifications] nao foi possivel carregar preferencias:", error);
        if (!cancelled) veloToast.error("Nao foi possivel carregar suas preferencias.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const togglePreference = async (key: NotificationPreferenceKey) => {
    if (!user?.id || savingKey) return;
    const next = { ...preferences, [key]: !preferences[key] };
    const previous = preferences;
    setPreferences(next);
    setSavingKey(key);
    try {
      await saveNotificationPreferences(user.id, next);
    } catch (error) {
      console.warn("[notifications] nao foi possivel salvar preferencias:", error);
      setPreferences(previous);
      veloToast.error("Nao foi possivel salvar essa preferencia.");
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div>
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[18px] font-semibold text-[#0A0A0A] dark:text-white mb-1">Notificações</h2>
          <p className="text-[13px] text-[#737373] dark:text-zinc-400">Escolha quando quer ser avisado.</p>
        </div>
        {loading && <Loader2 size={17} className="mt-1 animate-spin text-[#9A9A9A]" />}
      </div>

      <div className="space-y-2.5">
        {NOTIFICATION_PREFERENCE_OPTIONS.map((option) => {
          const checked = preferences[option.key];
          const isSaving = savingKey === option.key;
          return (
          <div key={option.key} className="flex items-center justify-between gap-5 rounded-xl border border-[#E5E5E5] p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
            <span className="min-w-0">
              <span className="block text-[14px] font-medium text-[#0A0A0A] dark:text-white">{option.label}</span>
              <span className="mt-0.5 block text-[12px] leading-snug text-[#8A8A8A] dark:text-zinc-500">{option.description}</span>
            </span>
            <button
              type="button"
              disabled={loading || Boolean(savingKey)}
              onClick={() => void togglePreference(option.key)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-wait disabled:opacity-60 ${
                checked ? "bg-[#2563EB] dark:bg-[#2563EB]" : "bg-[#E5E5E5] dark:bg-zinc-700"
              }`}
              aria-pressed={checked}
              aria-label={`Alternar ${option.label}`}
            >
              <span
                className={`absolute top-1 h-4 w-4 rounded-full transition-all ${
                  checked ? "left-6 bg-white dark:bg-white" : "left-1 bg-white dark:bg-zinc-300"
                } ${isSaving ? "scale-90" : ""}`}
              />
            </button>
          </div>
          );
        })}
      </div>
    </div>
  );
};

/* ══ Security ════════════════════════════════════════════ */
const sectionTitle = "text-[16px] font-bold text-[#111113] dark:text-white";

const SecurityTab = () => {
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);

  const handleExcluirConta = async () => {
    if (deleting) return;
    if (!window.confirm("Tem certeza? Essa acao nao pode ser desfeita. Sua conta e todos os dados serao excluidos permanentemente.")) return;
    if (!window.confirm("Confirmacao final: excluir sua conta agora?")) return;
    setDeleting(true);
    try {
      const { error } = await supabase.functions.invoke("delete-account", { body: {} });
      if (error) throw error;
      await supabase.auth.signOut();
      veloToast.success("Sua conta foi excluida.");
      navigate("/", { replace: true });
    } catch (e) {
      console.error("[delete-account] falha", e);
      veloToast.error("Nao foi possivel excluir a conta. Tente novamente.");
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Alterar senha */}
      <div>
        <h2 className={sectionTitle}>Alterar senha</h2>
        <p className="mt-1 text-[13px] text-[#737373] dark:text-zinc-400">Use uma senha forte que voce nao usa em outros lugares.</p>
        <TrocarSenhaForm labelClass={fieldLabel} inputClass={underlineInput} btnClass={saveBtn} />
      </div>

      <div className={divider} />

      {/* 2FA */}
      <div>
        <h3 className={sectionTitle}>Autenticacao de dois fatores</h3>
        <div className="mt-4 flex items-center justify-between border-b border-black/[0.08] pb-4 dark:border-white/10">
          <span className="text-[14px] text-[#171717] dark:text-white">2FA ativado</span>
          <div className="relative h-6 w-11 rounded-full bg-[#E5E5E5] dark:bg-zinc-700">
            <div className="absolute left-1 top-1 h-4 w-4 rounded-full bg-white" />
          </div>
        </div>
      </div>

      <div className={divider} />

      {/* Excluir conta */}
      <div>
        <h3 className={sectionTitle}>Excluir conta</h3>
        <p className="mt-1 max-w-[520px] text-[13px] leading-relaxed text-[#737373] dark:text-zinc-400">
          Ao excluir sua conta, todos os seus dados serao removidos permanentemente. Esta acao nao pode ser desfeita.
        </p>
        <button
          type="button"
          onClick={handleExcluirConta}
          disabled={deleting}
          className="mt-5 inline-flex items-center gap-2 rounded-[10px] border border-[#ef4444]/55 bg-white px-7 py-3 text-[14px] font-semibold text-[#ef4444] transition hover:bg-[#ef4444] hover:text-white disabled:opacity-60 dark:bg-transparent"
        >
          <Trash2 size={16} /> {deleting ? "Excluindo..." : "Excluir conta"}
        </button>
      </div>
    </div>
  );
};

export default SettingsPage;


function TrocarEmailField() {
  const { user } = useAuth();
  const [editando, setEditando] = useState(false);
  const [novo, setNovo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const pendente = (user as { new_email?: string } | null)?.new_email;

  const enviar = async () => {
    const email = novo.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { veloToast.error("Digite um e-mail válido."); return; }
    if (email === user?.email?.toLowerCase()) { veloToast.error("Esse já é o seu e-mail atual."); return; }
    setEnviando(true);
    const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: `${window.location.origin}/dashboard/configuracoes` });
    setEnviando(false);
    if (error) {
      const m = /already|registered|exists/i.test(error.message) ? "Esse e-mail já está em uso em outra conta." : "Não foi possível solicitar a troca. Tente novamente.";
      veloToast.error(m); return;
    }
    veloToast.success("Enviamos um link de confirmação para o novo e-mail (e um aviso para o atual). A troca só vale depois de confirmar.");
    setEditando(false); setNovo("");
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input readOnly value={user?.email ?? ""} className="w-full rounded-md border border-black/10 bg-transparent px-3 py-2 text-[14px] text-[#8A8A8A] dark:border-white/10 dark:text-zinc-400" />
        {!editando && (
          <button type="button" onClick={() => setEditando(true)} className="shrink-0 rounded-md border border-black/10 px-3 text-[13px] font-medium dark:border-white/10">Alterar</button>
        )}
      </div>
      {pendente && <p className="text-[12px] text-[#737373]">Aguardando confirmação de {pendente}.</p>}
      {editando && (
        <div className="flex gap-2">
          <input type="email" autoFocus placeholder="novo@email.com" value={novo} onChange={(e) => setNovo(e.target.value)} className="w-full rounded-md border border-black/10 bg-transparent px-3 py-2 text-[14px] dark:border-white/10" />
          <button type="button" disabled={enviando} onClick={enviar} className="shrink-0 rounded-md bg-[#171717] px-3 text-[13px] font-medium text-white disabled:opacity-60 dark:bg-white dark:text-black">
            {enviando ? <Loader2 size={14} className="animate-spin" /> : "Enviar"}
          </button>
          <button type="button" onClick={() => { setEditando(false); setNovo(""); }} className="shrink-0 px-2 text-[13px] text-[#737373]">Cancelar</button>
        </div>
      )}
    </div>
  );
}

function TrocarSenhaForm({ labelClass, inputClass, btnClass }: { labelClass: string; inputClass: string; btnClass: string }) {
  const { user } = useAuth();
  const [atual, setAtual] = useState("");
  const [nova, setNova] = useState("");
  const [conf, setConf] = useState("");
  const [salvando, setSalvando] = useState(false);
  const soGoogle = !(user?.identities ?? []).some((i) => i.provider === "email");

  const salvar = async () => {
    if (!user?.email) return;
    if (!soGoogle && !atual) { veloToast.error("Digite sua senha atual."); return; }
    if (nova.length < 8) { veloToast.error("A nova senha precisa ter pelo menos 8 caracteres."); return; }
    if (nova !== conf) { veloToast.error("A confirmação não confere com a nova senha."); return; }
    if (!soGoogle && nova === atual) { veloToast.error("A nova senha deve ser diferente da atual."); return; }
    setSalvando(true);
    const t = veloToast.loading("Atualizando senha...");
    try {
      if (!soGoogle) {
        const { error: e1 } = await supabase.auth.signInWithPassword({ email: user.email, password: atual });
        if (e1) { veloToast.error("Senha atual incorreta.", { id: t }); return; }
      }
      const { error } = await supabase.auth.updateUser({ password: nova });
      if (error) {
        const m = /pwned|leak|compromised|weak/i.test(error.message)
          ? "Essa senha é muito comum ou já apareceu em vazamentos. Escolha outra."
          : /reauth|nonce/i.test(error.message)
            ? "Por segurança, use \"Esqueci minha senha\" no login para definir a senha."
            : "Não foi possível atualizar a senha. Tente novamente.";
        veloToast.error(m, { id: t }); return;
      }
      veloToast.success("Senha atualizada com sucesso.", { id: t });
      setAtual(""); setNova(""); setConf("");
    } finally { setSalvando(false); }
  };

  return (
    <>
      <div className="mt-6 space-y-6">
        {soGoogle ? (
          <p className="text-[13px] text-[#737373] dark:text-zinc-400">Você entra com o Google. Crie uma senha abaixo para também poder entrar com e-mail e senha.</p>
        ) : (
          <div><label className={labelClass}>Senha atual</label><input type="password" autoComplete="current-password" value={atual} onChange={(e) => setAtual(e.target.value)} placeholder="••••••••" className={inputClass} /></div>
        )}
        <div><label className={labelClass}>Nova senha</label><input type="password" autoComplete="new-password" value={nova} onChange={(e) => setNova(e.target.value)} placeholder="Mínimo de 8 caracteres" className={inputClass} /></div>
        <div><label className={labelClass}>Confirmar nova senha</label><input type="password" autoComplete="new-password" value={conf} onChange={(e) => setConf(e.target.value)} placeholder="••••••••" className={inputClass} /></div>
      </div>
      <div className="mt-7">
        <button type="button" disabled={salvando} onClick={salvar} className={`${btnClass} disabled:opacity-60`}>{salvando ? "Salvando..." : "Salvar"}</button>
      </div>
    </>
  );
}
