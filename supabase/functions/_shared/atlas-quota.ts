/**
 * Cota diária do Atlas, por usuário e por plano.
 *
 * Só conta o que realmente custou: linhas de `atlas_usage_logs` com
 * `origem = 'modelo'`. Resposta resolvida em código (FAQ, guia, recusa) não
 * gasta cota, porque não chamou modelo nenhum.
 *
 * O resumo progressivo de contexto também chama modelo, mas é custo interno da
 * plataforma e não uma resposta pedida pelo usuário — por isso a etapa
 * `resumo_contexto` fica de fora da contagem.
 */
/**
 * Só precisamos do `from()` do client. Tipar estruturalmente evita amarrar este
 * módulo à versão do SDK usada por quem chama.
 */
type Client = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- superfície mínima do client Supabase
  from: (table: string) => any;
} | null;

import { PLAN_LIMITS, normalizePlanKey } from "./plan-limits.ts";

export const ATLAS_ETAPA_RESUMO = "resumo_contexto";

/** Ponto de partida. Vamos calibrar com dados reais de atlas_usage_logs. */
export const ATLAS_QUOTAS: Record<string, number | null> = {
  gratis: PLAN_LIMITS.gratis.atlasMessagesPerDay,
  base: PLAN_LIMITS.base.atlasMessagesPerDay,
  pro: PLAN_LIMITS.pro.atlasMessagesPerDay,
  business: PLAN_LIMITS.business.atlasMessagesPerDay,
};

/** Acima disso um usuário business vira log de alerta para revisarmos. */
const ALERTA_BUSINESS = 300;

export type AtlasQuota = {
  plano: string;
  limite: number | null;
  usadas: number;
  restantes: number | null;
  permitido: boolean;
  indisponivel?: boolean;
};

/** Brasília não tem mais horário de verão: UTC-3 fixo. */
const OFFSET_BRASILIA_MS = 3 * 60 * 60 * 1000;

/**
 * Começo do dia no horário de Brasília, devolvido em UTC.
 *
 * O usuário enxerga o dia dele, não o dia UTC: resetar à meia-noite UTC
 * zerava a cota às 21h de Brasília, no meio da noite de trabalho dele.
 */
const inicioDoDiaBrasilia = () => {
  const agora = Date.now();
  const emBrasilia = new Date(agora - OFFSET_BRASILIA_MS);
  const meiaNoiteBrasilia = Date.UTC(
    emBrasilia.getUTCFullYear(),
    emBrasilia.getUTCMonth(),
    emBrasilia.getUTCDate(),
  );
  return new Date(meiaNoiteBrasilia + OFFSET_BRASILIA_MS).toISOString();
};

const normalizarPlano = (valor: unknown): string => normalizePlanKey(valor);

/**
 * Estado da cota do usuário agora. Se não for possível validar o plano ou uso,
 * bloqueia temporariamente a chamada paga em vez de liberar consumo sem controle.
 */
export const checarQuotaAtlas = async (supabase: Client, userId: string): Promise<AtlasQuota> => {
  const indisponivel = (plano = "gratis"): AtlasQuota => ({
    plano,
    limite: ATLAS_QUOTAS[plano] ?? null,
    usadas: 0,
    restantes: 0,
    permitido: false,
    indisponivel: true,
  });

  if (!supabase) return indisponivel();

  try {
    const { data: perfil, error: perfilError } = await supabase
      .from("profiles")
      .select("plano")
      .eq("user_id", userId)
      .maybeSingle();
    if (perfilError || !perfil) {
      console.error("atlas plano não pôde ser confirmado", perfilError?.message);
      return indisponivel();
    }

    const plano = normalizarPlano((perfil as { plano?: unknown }).plano);
    const limite = ATLAS_QUOTAS[plano] ?? null;

    const { count, error } = await supabase
      .from("atlas_usage_logs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("origem", "modelo")
      .neq("etapa", ATLAS_ETAPA_RESUMO)
      .gte("created_at", inicioDoDiaBrasilia());

    if (error) {
      console.error("atlas quota leitura falhou", error.message);
      return indisponivel(plano);
    }

    const usadas = count ?? 0;

    if (limite === null) {
      if (usadas >= ALERTA_BUSINESS) {
        console.warn("atlas quota alerta business", JSON.stringify({ userId, usadas }));
      }
      return { plano, limite: null, usadas, restantes: null, permitido: true };
    }

    return {
      plano,
      limite,
      usadas,
      restantes: Math.max(0, limite - usadas),
      permitido: usadas < limite,
    };
  } catch (e) {
    console.error("atlas quota falhou", e);
    return indisponivel();
  }
};

export const mensagemDeQuotaEsgotada = (quota: AtlasQuota) =>
  quota.indisponivel
    ? "Não foi possível confirmar seu plano e o limite do Atlas agora. Por segurança, tente novamente em instantes."
    : quota.plano === "gratis"
    ? `Você já usou as ${quota.limite} mensagens de hoje com o Atlas. 😄\n\nElas voltam amanhã. Se quiser conversar sem esse limite apertado, os planos pagos liberam bem mais mensagens por dia.`
    : `Você chegou ao limite de ${quota.limite} mensagens do Atlas por hoje no plano ${quota.plano}. Elas voltam amanhã.\n\nSe precisa conversar mais, o plano superior amplia esse limite — enquanto isso dá para seguir publicando e acompanhando seus anúncios normalmente.`;
