import { AlertaModel } from "./registros";
import { PedidoModel, VisitaModel } from "./models";
import { resumo, custosDe } from "./metricas";
import { analisarFadiga } from "./fadiga";
import { recursosDe, type Conta } from "./contas";
import { avisar } from "./notificar";

// Vigia de anomalias: roda a cada 15 minutos para o dono e para cada cliente ativo.
// Cada problema tem uma "chave" estável: enquanto o alerta está aberto ele não se repete,
// e quando o problema some o alerta é fechado sozinho.

export type NovoAlerta = {
  chave: string;
  tipo: string;
  nivel: "info" | "atencao" | "critico";
  titulo: string;
  detalhe: string;
  alvo?: { plataforma?: string; nivel?: string; id?: string; nome?: string };
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function diaLocal(desloc = 0, base = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(base + desloc * 86_400_000));
}
export function horaLocal(base = Date.now()) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }).format(new Date(base)));
}

// Abre o alerta se ainda não houver um aberto (ou silenciado pelo cliente) com a mesma chave. Devolve o alerta novo (ou null).
export async function abrirAlerta(contaId: string | null, a: NovoAlerta) {
  const aberto = await AlertaModel.findOne({ contaId, chave: a.chave, $or: [{ resolvidoEm: null }, { silenciado: true }] }).lean();
  if (aberto) return null;
  return AlertaModel.create({ contaId, ...a });
}

// Tipos que o vigia confere sozinho (e portanto fecha quando o problema some).
const AUTOMATICOS = ["gasto_sem_venda", "webhook_parado", "script_parado", "pix_queda", "cpa_limite", "reembolso_alto", "integracao", "fadiga"];

export async function verificarConta(conta: Conta | null, agora = Date.now()) {
  const contaId = conta ? String(conta._id) : null;
  const custos = custosDe(conta);
  const recursos = recursosDe(conta);
  const hoje = diaLocal(0, agora);
  const ontem = diaLocal(-1, agora);
  const semana = diaLocal(-7, agora);
  const ativos: NovoAlerta[] = [];

  const [rHoje, r7] = await Promise.all([resumo(hoje, hoje, "anuncio", contaId, custos), resumo(semana, ontem, "anuncio", contaId, custos)]);
  const h = rHoje.resumo;
  const s = r7.resumo;

  // 1) Gastando sem vender.
  const limiarGasto = Math.max(50, (s.cpa || 0) * 1.5);
  if (h.gasto >= limiarGasto && h.vendas === 0) {
    ativos.push({
      chave: `gasto-sem-venda:${hoje}`,
      tipo: "gasto_sem_venda",
      nivel: "critico",
      titulo: `${brl(h.gasto)} gastos hoje e nenhuma venda`,
      detalhe: `Seu CPA médio dos últimos 7 dias é ${s.cpa ? brl(s.cpa) : "—"}. Confira se a página, o checkout e o webhook estão funcionando antes de gastar mais.`,
    });
  }

  // 2) Webhook parado: as vendas pararam de chegar muito antes do normal.
  const desde7 = new Date(agora - 7 * 86_400_000);
  const pedidos7 = await PedidoModel.countDocuments({ contaId, criadoEm: { $gte: desde7 } }).catch(() => 0);
  if (pedidos7 >= 21) {
    const ultimo: any = await PedidoModel.findOne({ contaId }).sort({ criadoEm: -1 }).select("criadoEm plataforma").lean();
    const horas = ultimo ? (agora - new Date(ultimo.criadoEm).getTime()) / 3_600_000 : 999;
    const esperado = (pedidos7 / (7 * 24)) * horas;
    if (esperado >= 6 && horas >= 3) {
      ativos.push({
        chave: "webhook-parado",
        tipo: "webhook_parado",
        nivel: "critico",
        titulo: `Nenhum pedido recebido há ${Math.floor(horas)} horas`,
        detalhe: `No ritmo normal você teria recebido uns ${Math.round(esperado)} pedidos nesse tempo. Confira se o webhook${ultimo?.plataforma ? ` da ${ultimo.plataforma}` : ""} continua ativo na plataforma de vendas.`,
      });
    }
  }

  // 3) Script parado: a página parou de registrar visitas.
  const visitas7 = await VisitaModel.countDocuments({ contaId, createdAt: { $gte: desde7 } }).catch(() => 0);
  if (visitas7 >= 70) {
    const ultima: any = await VisitaModel.findOne({ contaId }).sort({ updatedAt: -1 }).select("updatedAt").lean();
    const horas = ultima ? (agora - new Date(ultima.updatedAt).getTime()) / 3_600_000 : 999;
    const esperado = (visitas7 / (7 * 24)) * horas;
    if (esperado >= 20 && horas >= 2) {
      ativos.push({
        chave: "script-parado",
        tipo: "script_parado",
        nivel: "critico",
        titulo: `A página não registra visitas há ${Math.floor(horas)} horas`,
        detalhe: "O script do Trackcash pode ter sido removido da página ou a página saiu do ar. Sem ele, as vendas novas ficam sem campanha.",
      });
    }
  }

  // 4) Aprovação do Pix despencou.
  const pixHoje = rHoje.porMetodo.find((m: any) => m.metodo === "pix");
  const pix7 = r7.porMetodo.find((m: any) => m.metodo === "pix");
  if (pixHoje && pix7 && pixHoje.geradas >= 10 && pix7.geradas >= 20 && pix7.conversao && horaLocal(agora) >= 12) {
    if ((pixHoje.conversao || 0) < pix7.conversao * 0.5) {
      ativos.push({
        chave: `pix-queda:${hoje}`,
        tipo: "pix_queda",
        nivel: "atencao",
        titulo: `Pix pago caiu para ${pct(pixHoje.conversao || 0)} hoje`,
        detalhe: `A média dos últimos 7 dias é ${pct(pix7.conversao)}. ${pixHoje.geradas} Pix gerados hoje e ${pixHoje.aprovadas} pagos. Pode ser instabilidade no gateway ou na página de pagamento.`,
      });
    }
  }

  // 5) Anúncio acima do CPA máximo que o cliente definiu.
  const cpaMax = Number(conta?.avisos?.cpaMaximo || process.env.TRACKCASH_CPA_MAXIMO || 0);
  if (cpaMax > 0) {
    for (const l of rHoje.tabela as any[]) {
      if (l.gasto < cpaMax || !l.id) continue;
      if (l.vendas === 0 || (l.cpa || 0) > cpaMax) {
        ativos.push({
          chave: `cpa:${hoje}:${l.id}`,
          tipo: "cpa_limite",
          nivel: "atencao",
          titulo: `${l.nome}: CPA acima de ${brl(cpaMax)}`,
          detalhe: l.vendas ? `${brl(l.gasto)} gastos e ${l.vendas} venda(s) hoje (CPA ${brl(l.cpa)}).` : `${brl(l.gasto)} gastos hoje sem nenhuma venda.`,
          alvo: { plataforma: l.plataforma, nivel: "anuncio", id: l.id, nome: l.nome },
        });
      }
    }
  }

  // 6) Muitos reembolsos na semana.
  const decididos = s.vendas + s.reembolsados + s.chargebacks;
  if (decididos >= 10 && (s.reembolsados + s.chargebacks) / decididos > 0.15) {
    ativos.push({
      chave: `reembolso:${semana}`,
      tipo: "reembolso_alto",
      nivel: "atencao",
      titulo: `${pct((s.reembolsados + s.chargebacks) / decididos)} das vendas da semana foram devolvidas`,
      detalhe: `${s.reembolsados} reembolsos e ${s.chargebacks} chargebacks em 7 dias (${brl(s.valorReembolsado + s.valorChargeback)}). Veja na tabela quais campanhas trazem mais devoluções.`,
    });
  }

  // 7) Integrações com erro (token expirado, permissão retirada).
  if (conta) {
    for (const [nome, erro] of [["Meta", conta.meta?.ultimoErro], ["Google Ads", conta.google?.ultimoErro], ["TikTok Ads", conta.tiktok?.ultimoErro]]) {
      if (erro) {
        ativos.push({
          chave: `integracao:${nome}`,
          tipo: "integracao",
          nivel: "critico",
          titulo: `O gasto do ${nome} parou de ser importado`,
          detalhe: `Erro: ${String(erro).slice(0, 200)}. Reconecte em Minha conta para o lucro voltar a ficar certo.`,
        });
      }
    }
  }

  // 8) Criativos cansados.
  if (recursos.fadiga) {
    for (const f of (await analisarFadiga(contaId, hoje)).filter((x) => x.status === "cansado")) {
      ativos.push({
        chave: `fadiga:${f.anuncioId}`,
        tipo: "fadiga",
        nivel: "atencao",
        titulo: `Criativo cansado: ${f.anuncio}`,
        detalhe: `${f.motivo}. Prepare um criativo novo para esse público antes do CPA subir mais.`,
        alvo: { plataforma: f.plataforma, nivel: "anuncio", id: f.anuncioId, nome: f.anuncio },
      });
    }
  }

  // Abre os novos e avisa; fecha os que não aparecem mais.
  const novos = [];
  for (const a of ativos) {
    const criado = await abrirAlerta(contaId, a);
    if (criado) novos.push(criado);
  }
  const chaves = ativos.map((a) => a.chave);
  await AlertaModel.updateMany({ contaId, tipo: { $in: AUTOMATICOS }, resolvidoEm: null, chave: { $nin: chaves } }, { $set: { resolvidoEm: new Date() } });
  // Problema que o cliente tinha fechado sumiu: se voltar, avisa de novo.
  await AlertaModel.updateMany({ contaId, tipo: { $in: AUTOMATICOS }, silenciado: true, chave: { $nin: chaves } }, { $unset: { silenciado: "" } });
  for (const a of novos as any[]) {
    await avisar(conta, { titulo: a.titulo, texto: a.detalhe, tag: a.chave, url: "/r/painel#alertas" });
  }
  return { ativos: ativos.length, novos: novos.length };
}
