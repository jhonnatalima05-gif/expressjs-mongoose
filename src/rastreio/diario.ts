import { RelatorioModel } from "./registros";
import { recursosDe, type Conta } from "./contas";
import { dadosDoDia, diagnosticar, iaDisponivel } from "./ia";
import { avisar } from "./notificar";
import { diaLocal, horaLocal } from "./alertas";

// Resumo do dia anterior, entregue de manhã por push, e-mail e WhatsApp.
// Planos com IA recebem também o diagnóstico com sugestões que o cliente aplica com um toque no painel.

const brl = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const x = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(2).replace(".", ",")}x`);
const variacao = (a: number, b: number) => (b ? `${a >= b ? "+" : ""}${Math.round(((a - b) / Math.abs(b)) * 100)}%` : "");

export function textoDoResumo(d: any) {
  const r = d.resumo;
  const m = d.mediaDiaria7d;
  const linhas = [
    `Faturamento ${brl(r.faturamento)} (${variacao(r.faturamento, m.faturamento) || "sem base"} vs. média de 7 dias)`,
    `Lucro ${brl(r.lucro)} · Gasto ${brl(r.gasto)} · ROAS ${x(r.roas)}`,
    `${r.vendas} vendas · CPA ${brl(r.cpa)}${r.pendentes ? ` · ${r.pendentes} pendentes (${brl(r.valorPendente)})` : ""}`,
  ];
  const comLucro = d.anuncios.filter((a: any) => a.vendas > 0).sort((a: any, b: any) => b.lucro - a.lucro);
  if (comLucro[0]) linhas.push(`Melhor anúncio: ${comLucro[0].nome} (${comLucro[0].vendas} vendas, lucro ${brl(comLucro[0].lucro)})`);
  const semVenda = d.anuncios.filter((a: any) => a.vendas === 0 && a.gasto > 0).sort((a: any, b: any) => b.gasto - a.gasto);
  if (semVenda[0]) linhas.push(`Gastou sem vender: ${semVenda[0].nome} (${brl(semVenda[0].gasto)})`);
  if (d.criativosCansados.length) linhas.push(`${d.criativosCansados.length} criativo(s) cansando`);
  if (d.alertasAbertos.length) linhas.push(`${d.alertasAbertos.length} alerta(s) aberto(s)`);
  return linhas.join("\n");
}

export async function gerarResumoDiario(conta: Conta | null, dia = diaLocal(-1), { enviar = true } = {}) {
  const contaId = conta ? String(conta._id) : null;
  const dados = await dadosDoDia(conta, dia);
  const texto = textoDoResumo(dados);
  let ia = null;
  if (recursosDe(conta).ia && iaDisponivel()) {
    ia = await diagnosticar(dados).catch((err) => {
      console.error("❌ Trackcash: diagnóstico da IA falhou:", err.message);
      return null;
    });
  }
  // Gerar de novo pelo painel não apaga o registro do envio da manhã.
  await RelatorioModel.updateOne({ contaId, data: dia }, { $set: { texto, numeros: dados, ia } }, { upsert: true });
  if (!enviar) return { dia, texto, ia, numeros: dados };
  if (conta ? conta.avisos?.resumoDiario !== false : true) {
    const dataBr = `${dia.slice(8)}/${dia.slice(5, 7)}`;
    const corpo = ia ? `${ia.resumo}\n\n${texto}${ia.sugestoes.length ? `\n\n${ia.sugestoes.length} sugestão(ões) no painel.` : ""}` : texto;
    const usados = await avisar(conta, {
      titulo: `Seu resumo de ${dataBr}`,
      texto: corpo,
      tag: `resumo:${dia}`,
      url: "/r/painel#diagnostico",
      assuntoEmail: `Trackcash · resumo de ${dataBr}: ${brl(dados.resumo.lucro)} de lucro`,
    });
    await RelatorioModel.updateOne({ contaId, data: dia }, { $set: { enviadoPor: usados, enviadoEm: new Date() } });
  } else {
    await RelatorioModel.updateOne({ contaId, data: dia }, { $set: { enviadoEm: new Date() } });
  }
  return { dia, texto, ia, numeros: dados };
}

// Chamado a cada ciclo: gera e envia o resumo de ontem uma vez, depois da hora escolhida pelo cliente
// (mesmo que o cliente já tenha gerado o diagnóstico desse dia pelo painel).
export async function resumoSeForHora(conta: Conta | null, agora = Date.now()) {
  const hora = conta ? Number(conta.avisos?.resumoHora ?? 8) : Number(process.env.JARVIS_RELATORIO_HORA || 8);
  if (horaLocal(agora) < hora) return null;
  const dia = diaLocal(-1, agora);
  const contaId = conta ? String(conta._id) : null;
  const feito = { contaId, data: dia, $or: [{ enviadoEm: { $exists: true } }, { "enviadoPor.0": { $exists: true } }] };
  if (await RelatorioModel.exists(feito)) return null;
  return gerarResumoDiario(conta, dia);
}
