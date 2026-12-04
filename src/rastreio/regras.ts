import { RegraModel } from "./registros";
import { resumo, custosDe } from "./metricas";
import { recursosDe, type Conta } from "./contas";
import { executarAcao, type Acao } from "./acoes";
import { abrirAlerta, diaLocal } from "./alertas";
import { avisar } from "./notificar";

// Regras automáticas: "se o CPA do anúncio passar de R$ 40 hoje (depois de gastar R$ 60), pause".
// Cada regra dispara no máximo uma vez por dia para cada anúncio/conjunto/campanha.

export const METRICAS: Record<string, string> = { cpa: "CPA", roas: "ROAS", gasto: "Gasto", vendas: "Vendas", lucro: "Lucro", ctr: "CTR" };
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function valorDaMetrica(l: any, metrica: string): number | null {
  switch (metrica) {
    case "cpa":
      // Sem venda: o CPA é "infinito" (gastou e não vendeu), o que faz "CPA > X" disparar.
      return l.vendas ? l.cpa : l.gasto > 0 ? Infinity : null;
    case "roas":
      return l.gasto > 0 ? l.roas ?? 0 : null;
    case "ctr":
      return l.ctr;
    default:
      return Number(l[metrica] ?? 0);
  }
}

export function condicaoBate(v: number | null, op: string, alvo: number) {
  if (v === null || v === undefined || Number.isNaN(v)) return false;
  return op === ">" ? v > alvo : op === ">=" ? v >= alvo : op === "<" ? v < alvo : v <= alvo;
}

export function descreverRegra(r: any) {
  const valor = ["cpa", "gasto", "lucro"].includes(r.metrica) ? brl(r.valor) : r.metrica === "ctr" ? `${r.valor}%` : r.valor;
  const janela = { hoje: "hoje", "3d": "nos últimos 3 dias", "7d": "nos últimos 7 dias" }[r.janela as string];
  const acao = { avisar: "avisar", pausar: "pausar", aumentar_orcamento: `aumentar o orçamento em ${r.percentual}%`, reduzir_orcamento: `reduzir o orçamento em ${r.percentual}%` }[r.acao as string];
  return `Se ${METRICAS[r.metrica]} ${r.operador} ${valor} ${janela}${r.gastoMinimo ? ` (depois de gastar ${brl(r.gastoMinimo)})` : ""}, ${acao}.`;
}

export async function avaliarRegras(conta: Conta | null, agora = Date.now()) {
  const contaId = conta ? String(conta._id) : null;
  const recursos = recursosDe(conta);
  if (!recursos.regras) return [];
  const regras: any[] = await RegraModel.find({ contaId, ativa: true }).lean();
  if (!regras.length) return [];
  const hoje = diaLocal(0, agora);
  const custos = custosDe(conta);
  const cache = new Map<string, any>();
  const disparos: any[] = [];

  for (const regra of regras) {
    const de = regra.janela === "7d" ? diaLocal(-6, agora) : regra.janela === "3d" ? diaLocal(-2, agora) : hoje;
    const k = `${regra.nivel}|${de}`;
    if (!cache.has(k)) cache.set(k, await resumo(de, hoje, regra.nivel, contaId, custos));
    const dados = cache.get(k);
    const feitos = { ...(regra.disparos || {}) };
    let mudou = false;

    for (const l of dados.tabela as any[]) {
      if (!l.id || !/^\d+$/.test(String(l.id))) continue;
      if (feitos[l.id] === hoje) continue;
      if (l.gasto < (regra.gastoMinimo || 0)) continue;
      const v = valorDaMetrica(l, regra.metrica);
      const alvo = regra.metrica === "ctr" ? regra.valor / 100 : regra.valor;
      if (!condicaoBate(v, regra.operador, alvo)) continue;

      feitos[l.id] = hoje;
      mudou = true;
      const motivo = `regra "${regra.nome || descreverRegra(regra)}"`;
      let acao: Acao | null = regra.acao === "avisar" ? null : regra.acao;
      // Orçamento só no plano com copiloto; fora da Meta, só avisa.
      if (acao && (acao.includes("orcamento") ? !recursos.copiloto : false)) acao = null;
      if (acao && (l.plataforma || "meta") !== "meta") acao = null;
      const resultado = acao ? await executarAcao(conta, { acao, id: l.id, nivel: regra.nivel, nome: l.nome, percentual: regra.percentual, origem: "regra", motivo }) : null;

      const texto =
        `${METRICAS[regra.metrica]}: ${regra.metrica === "ctr" ? `${((v || 0) * 100).toFixed(2)}%` : ["cpa", "gasto", "lucro"].includes(regra.metrica) ? (v === Infinity ? "sem venda" : brl(v as number)) : (v as number).toFixed?.(2) ?? v} · gasto ${brl(l.gasto)}` +
        (resultado ? (resultado.ok ? ` · ${resultado.detalhe}` : ` · não consegui agir: ${resultado.erro}`) : "");
      const alerta = await abrirAlerta(contaId, {
        chave: `regra:${regra._id}:${l.id}:${hoje}`,
        tipo: "regra",
        nivel: resultado && !resultado.ok ? "critico" : "atencao",
        titulo: `${resultado?.ok ? (acao === "pausar" ? "Pausado" : "Orçamento ajustado") : "Regra disparou"}: ${l.nome}`,
        detalhe: texto,
        alvo: { plataforma: l.plataforma, nivel: regra.nivel, id: l.id, nome: l.nome },
      });
      if (alerta) await avisar(conta, { titulo: alerta.titulo!, texto: texto, tag: alerta.chave!, url: "/r/painel#alertas" });
      disparos.push({ regra: String(regra._id), alvo: l.id, ok: resultado ? resultado.ok : true });
    }
    // Guarda só os disparos de hoje (o mapa não cresce para sempre).
    if (mudou) {
      const limpos = Object.fromEntries(Object.entries(feitos).filter(([, d]) => d === hoje));
      await RegraModel.updateOne({ _id: regra._id }, { $set: { disparos: limpos, ultimaExecucao: new Date() } });
    }
  }
  return disparos;
}
