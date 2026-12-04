import { resumo, custosDe } from "./metricas";
import { diaLocal } from "./alertas";
import type { Conta } from "./contas";

// Previsão simples e explicável: o ritmo de hoje pelo horário típico das vendas (últimos 14 dias)
// e o fechamento do mês pela média dos últimos 7 dias.

const r2 = (n: number) => Math.round(n * 100) / 100;

function minutosDoDia(agora: number) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(agora));
  const h = Number(p.find((x) => x.type === "hour")?.value || 0);
  const m = Number(p.find((x) => x.type === "minute")?.value || 0);
  return h * 60 + m;
}

export async function previsao(conta: Conta | null, agora = Date.now()) {
  const contaId = conta ? String(conta._id) : null;
  const custos = custosDe(conta);
  const hoje = diaLocal(0, agora);
  const ontem = diaLocal(-1, agora);
  const inicioMes = hoje.slice(0, 8) + "01";
  const [rHoje, r14, r7, rMes] = await Promise.all([
    resumo(hoje, hoje, "campanha", contaId, custos),
    resumo(diaLocal(-14, agora), ontem, "campanha", contaId, custos),
    resumo(diaLocal(-7, agora), ontem, "campanha", contaId, custos),
    inicioMes <= ontem ? resumo(inicioMes, ontem, "campanha", contaId, custos) : Promise.resolve(null),
  ]);

  // Quanto do faturamento de um dia normal costuma entrar até agora.
  const min = minutosDoDia(agora);
  const hora = Math.floor(min / 60);
  const total14 = r14.porHora.reduce((a: number, h: any) => a + h.faturamento, 0);
  let fracao = min / 1440;
  if (total14 > 0) {
    const antes = r14.porHora.filter((h: any) => h.hora < hora).reduce((a: number, h: any) => a + h.faturamento, 0);
    const atual = r14.porHora[hora]?.faturamento || 0;
    fracao = (antes + (atual * (min % 60)) / 60) / total14;
  }
  fracao = Math.min(1, Math.max(0.02, fracao));
  const h = rHoje.resumo;
  const m7 = { fat: r7.resumo.faturamento / 7, liq: r7.resumo.liquido / 7, gasto: r7.resumo.gasto / 7 };

  // No começo do dia o ritmo de hoje engana: mistura com a média da semana até ter dados.
  const peso = Math.min(1, fracao / 0.35);
  const fatHoje = peso * (h.faturamento / fracao) + (1 - peso) * Math.max(m7.fat, h.faturamento);
  const margemLiq = h.faturamento ? h.liquido / h.faturamento : r7.resumo.faturamento ? r7.resumo.liquido / r7.resumo.faturamento : 0;
  const gastoHoje = min > 60 ? h.gasto / (min / 1440) : Math.max(h.gasto, m7.gasto);
  const lucroHoje = fatHoje * margemLiq - gastoHoje;

  const [ano, mes] = hoje.split("-").map(Number);
  const diasNoMes = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const diaAtual = Number(hoje.slice(8));
  const restantes = diasNoMes - diaAtual;
  const ate = rMes?.resumo || { faturamento: 0, lucro: 0, gasto: 0 };
  const fatMes = ate.faturamento + fatHoje + m7.fat * restantes;
  const lucroMes = ate.lucro + lucroHoje + (m7.liq - m7.gasto) * restantes;
  const gastoMes = ate.gasto + gastoHoje + m7.gasto * restantes;

  return {
    hoje: {
      faturamentoAteAgora: h.faturamento,
      lucroAteAgora: h.lucro,
      faturamento: r2(fatHoje),
      gasto: r2(gastoHoje),
      lucro: r2(lucroHoje),
      percentualDoDia: r2(fracao),
    },
    mes: {
      faturamentoAteOntem: r2(ate.faturamento),
      lucroAteOntem: r2(ate.lucro),
      faturamento: r2(fatMes),
      gasto: r2(gastoMes),
      lucro: r2(lucroMes),
      diasRestantes: restantes,
    },
    base: "Hoje: ritmo atual pelo horário típico das vendas dos últimos 14 dias. Mês: realizado + média diária dos últimos 7 dias nos dias que faltam.",
  };
}
