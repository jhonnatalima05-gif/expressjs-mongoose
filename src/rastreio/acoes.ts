import { config } from "../jarvis/config";
import { AcaoModel } from "./registros";
import type { Conta } from "./contas";

// Ações nas contas de anúncio da Meta (pausar, ativar, mudar orçamento), sempre registradas no histórico.
// O token precisa da permissão ads_management.

export type Acao = "pausar" | "ativar" | "aumentar_orcamento" | "reduzir_orcamento";
export const LIMITE_ORCAMENTO_PCT = 50; // nunca muda mais que isso de uma vez

function tokenDe(conta: Conta | null) {
  return conta ? conta.meta?.accessToken || "" : config.meta.accessToken;
}

async function graph(token: string, caminho: string, metodo: "GET" | "POST", params: Record<string, string> = {}) {
  const qs = new URLSearchParams({ ...params, access_token: token });
  const resp = await fetch(`https://graph.facebook.com/${config.meta.apiVersion}/${caminho}?${qs}`, { method: metodo });
  const json: any = await resp.json().catch(() => ({}));
  if (!resp.ok || json.error) throw new Error(json.error?.error_user_msg || json.error?.message || `Meta API ${resp.status}`);
  return json;
}

export async function executarAcao(
  conta: Conta | null,
  a: { acao: Acao; id: string; nivel?: string; nome?: string; percentual?: number; origem: "regra" | "sugestao" | "painel"; motivo?: string }
) {
  const contaId = conta ? String(conta._id) : null;
  const token = tokenDe(conta);
  let detalhe = a.motivo || "";
  try {
    if (!token) throw new Error("Conecte a Meta (token de acesso) para o Trackcash poder agir nos anúncios.");
    if (!/^\d{5,}$/.test(a.id)) throw new Error("Id de anúncio/conjunto/campanha inválido.");
    if (a.acao === "pausar" || a.acao === "ativar") {
      await graph(token, a.id, "POST", { status: a.acao === "pausar" ? "PAUSED" : "ACTIVE" });
      detalhe = `${a.acao === "pausar" ? "Pausado" : "Ativado"}${a.motivo ? ` — ${a.motivo}` : ""}`;
    } else {
      if (a.nivel === "anuncio") throw new Error("Anúncio não tem orçamento: use o conjunto ou a campanha.");
      const atual = await graph(token, a.id, "GET", { fields: "daily_budget,name" });
      if (!atual.daily_budget) throw new Error("Esse item não tem orçamento diário próprio (o orçamento fica em outro nível).");
      const pct = Math.min(LIMITE_ORCAMENTO_PCT, Math.max(1, Math.abs(Number(a.percentual) || 20)));
      const fator = a.acao === "aumentar_orcamento" ? 1 + pct / 100 : 1 - pct / 100;
      const novo = Math.max(100, Math.round(Number(atual.daily_budget) * fator)); // centavos; mínimo R$ 1
      await graph(token, a.id, "POST", { daily_budget: String(novo) });
      const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      detalhe = `Orçamento diário de ${brl(Number(atual.daily_budget))} para ${brl(novo)}${a.motivo ? ` — ${a.motivo}` : ""}`;
    }
    await AcaoModel.create({ contaId, origem: a.origem, acao: a.acao, alvo: { nivel: a.nivel, id: a.id, nome: a.nome }, detalhe, ok: true });
    return { ok: true, detalhe };
  } catch (err: any) {
    await AcaoModel.create({ contaId, origem: a.origem, acao: a.acao, alvo: { nivel: a.nivel, id: a.id, nome: a.nome }, detalhe, ok: false, erro: String(err.message).slice(0, 300) }).catch(() => undefined);
    return { ok: false, erro: err.message as string };
  }
}
