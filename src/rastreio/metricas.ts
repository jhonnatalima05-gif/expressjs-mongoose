import { GastoModel, PedidoModel, VisitaModel } from "./models";

export type Nivel = "campanha" | "conjunto" | "anuncio";

export type Custos = {
  impostoPct: number; // %
  taxaGatewayPct: number; // % quando a plataforma não informa a taxa
  custoPorVenda: number; // R$
  coproducaoPct: number; // % de comissão de coprodutor/afiliado
  produtos: Record<string, number>; // custo em R$ por produto (nome exato)
};

function num(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && process.env[name] !== "" && process.env[name] !== undefined ? n : fallback;
}

// Fuso de Brasília (sem horário de verão desde 2019).
const OFFSET = process.env.RASTREIO_UTC_OFFSET || "-03:00";

const offsetMin = Number(OFFSET.slice(0, 3)) * 60 + Number(OFFSET[0] + OFFSET.slice(4, 6));

function diaLocal(d: Date) {
  return new Date(d.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);
}

// AAAA-MM-DD que existe no calendário (2026-02-31 e 2026-13-45 não passam).
// Lê número digitado no Brasil: "1.234,56", "1234,56", "1.500" (milhar) ou "1234.56".
export function numeroBR(v: unknown): number {
  if (typeof v === "number") return v;
  const t = String(v ?? "").trim().replace(/[R$\s%]/gi, "");
  if (!t) return NaN;
  if (t.includes(",")) return Number(t.replace(/\./g, "").replace(",", "."));
  return Number(/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t);
}

export function dataValida(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function div(a: number, b: number) {
  return b > 0 ? a / b : null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

type Linha = {
  chave: string;
  id?: string;
  nome: string;
  campanha?: string;
  conjunto?: string;
  gasto: number;
  impressoes: number;
  cliques: number;
  cliquesLink: number;
  visualizacoes: number;
  iniciadas: number;
  checkouts: number;
  vendas: number;
  faturamento: number;
  liquido: number;
  pendentes: number;
  valorPendente: number;
  reembolsos: number;
  valorReembolsado: number;
  plataforma?: string;
};

function linhaVazia(chave: string, nome: string, id?: string): Linha {
  return { chave, id, nome, gasto: 0, impressoes: 0, cliques: 0, cliquesLink: 0, visualizacoes: 0, iniciadas: 0, checkouts: 0, vendas: 0, faturamento: 0, liquido: 0, pendentes: 0, valorPendente: 0, reembolsos: 0, valorReembolsado: 0 };
}

// Custos do cliente (Minha conta) ou, para o dono, das variáveis RASTREIO_*.
export function custosDe(conta?: any): Custos {
  if (conta) {
    const c = conta.custos || {};
    return {
      impostoPct: Number(c.impostoPct) || 0,
      taxaGatewayPct: Number(c.taxaGatewayPct) || 0,
      custoPorVenda: Number(c.custoPorVenda) || 0,
      coproducaoPct: Number(c.coproducaoPct) || 0,
      produtos: c.produtos && typeof c.produtos === "object" ? c.produtos : {},
    };
  }
  let produtos: Record<string, number> = {};
  try {
    produtos = JSON.parse(process.env.RASTREIO_CUSTO_PRODUTOS || "{}");
  } catch {
    /* ignora JSON inválido */
  }
  return {
    impostoPct: num("RASTREIO_IMPOSTO_PCT", 0),
    taxaGatewayPct: num("RASTREIO_TAXA_GATEWAY_PCT", 0),
    custoPorVenda: num("RASTREIO_CUSTO_POR_VENDA", 0),
    coproducaoPct: num("RASTREIO_COPRODUCAO_PCT", 0),
    produtos,
  };
}

// De onde veio a venda, para separar por plataforma de anúncio.
export function plataformaDaFonte(p: any): string {
  if (p.canal === "whatsapp") return "whatsapp";
  const f = String(p.utm_source || "").toLowerCase();
  if (!f) return p.campanhaId || p.campanhaNome ? "meta" : "sem_rastreio";
  if (/^(fb|facebook|ig|instagram|meta|an|msg)/.test(f)) return "meta";
  if (/google|gads|adwords|youtube|yt/.test(f)) return "google";
  if (/tiktok|tt/.test(f)) return "tiktok";
  if (/whats|wa\b|zap/.test(f)) return "whatsapp";
  return "outros";
}

// contaId nulo = dados do dono do servidor; senão, só os dados daquele cliente.
export async function resumo(de: string, ate: string, nivel: Nivel = "campanha", contaId: string | null = null, custos?: Custos) {
  const cu = custos || custosDe();
  const impostoPct = cu.impostoPct / 100;
  const taxaPadraoPct = cu.taxaGatewayPct / 100; // quando o gateway não informa a taxa
  const custoPorVenda = cu.custoPorVenda; // ex.: entrega física, comissão fixa
  const coproducaoPct = cu.coproducaoPct / 100;
  const custoProduto = (nome?: string) => (nome && Number(cu.produtos?.[nome])) || 0;

  const inicio = new Date(`${de}T00:00:00${OFFSET}`);
  const fim = new Date(new Date(`${ate}T00:00:00${OFFSET}`).getTime() + 86_400_000);

  const [pedidosBrutos, gastos, visitas] = await Promise.all([
    PedidoModel.find({ contaId, $or: [{ criadoEm: { $gte: inicio, $lt: fim } }, { pagoEm: { $gte: inicio, $lt: fim } }] })
      .select("-__v")
      .lean(),
    GastoModel.find({ contaId, data: { $gte: de, $lte: ate } }).lean(),
    // Visitas registradas pelo script (usadas no funil quando a Meta não informa).
    VisitaModel.aggregate([
      { $match: { contaId, createdAt: { $gte: inicio, $lt: fim } } },
      { $group: { _id: null, visitas: { $sum: 1 }, checkouts: { $sum: { $cond: [{ $gt: ["$cliquesCheckout", 0] }, 1, 0] } } } },
    ]).catch(() => []),
  ]);
  const script = (visitas as any[])[0] || { visitas: 0, checkouts: 0 };

  // Venda aprovada conta no dia em que foi paga; o resto, no dia em que foi criada.
  const pedidos = pedidosBrutos
    .map((p: any) => ({ ...p, ref: p.status === "aprovado" && p.pagoEm ? new Date(p.pagoEm) : new Date(p.criadoEm) }))
    .filter((p) => p.ref >= inicio && p.ref < fim);

  const campoId = nivel === "campanha" ? "campanhaId" : nivel === "conjunto" ? "conjuntoId" : "anuncioId";
  const campoNome = nivel === "campanha" ? "campanhaNome" : nivel === "conjunto" ? "conjuntoNome" : "anuncioNome";

  // Nome -> id a partir do gasto, para casar vendas com UTM sem o "|id".
  const idPorNome = new Map<string, string>();
  const linhas = new Map<string, Linha>();
  const diario = new Map<string, { data: string; faturamento: number; gasto: number; liquido: number; vendas: number }>();
  const dia = (d: string) => {
    if (!diario.has(d)) diario.set(d, { data: d, faturamento: 0, gasto: 0, liquido: 0, vendas: 0 });
    return diario.get(d)!;
  };
  for (let t = inicio.getTime(); t < fim.getTime(); t += 86_400_000) dia(diaLocal(new Date(t)));

  const gastoPlat = new Map<string, number>();
  let gasto = 0, impressoes = 0, cliques = 0, cliquesLink = 0, checkouts = 0, visualizacoes = 0;
  for (const g of gastos as any[]) {
    gasto += g.gasto || 0;
    impressoes += g.impressoes || 0;
    cliques += g.cliques || 0;
    cliquesLink += g.cliquesLink || 0;
    checkouts += g.checkouts || 0;
    visualizacoes += g.visualizacoes || 0;
    dia(g.data).gasto += g.gasto || 0;
    const id = g[campoId];
    const nome = g[campoNome] || id;
    if (nome) idPorNome.set(String(nome).toLowerCase(), id);
    if (!linhas.has(id)) {
      const l = linhaVazia(id, nome, id);
      if (nivel !== "campanha") l.campanha = g.campanhaNome;
      if (nivel === "anuncio") l.conjunto = g.conjuntoNome;
      linhas.set(id, l);
    }
    const l = linhas.get(id)!;
    l.nome = nome; // nome mais recente
    l.plataforma = g.plataforma || "meta";
    gastoPlat.set(l.plataforma!, (gastoPlat.get(l.plataforma!) || 0) + (g.gasto || 0));
    l.gasto += g.gasto || 0;
    l.impressoes += g.impressoes || 0;
    l.cliques += g.cliques || 0;
    l.cliquesLink += g.cliquesLink || 0;
    l.checkouts += g.checkouts || 0;
    l.visualizacoes += g.visualizacoes || 0;
  }

  const r = {
    faturamento: 0, liquido: 0, taxas: 0, vendas: 0,
    pendentes: 0, valorPendente: 0, recusados: 0, cancelados: 0,
    reembolsados: 0, valorReembolsado: 0, chargebacks: 0, valorChargeback: 0,
  };
  const porMetodo = new Map<string, { metodo: string; geradas: number; aprovadas: number; faturamento: number }>();
  const porFonte = new Map<string, { fonte: string; vendas: number; faturamento: number }>();
  const porLocal = new Map<string, { pais: string; uf?: string; vendas: number; faturamento: number }>();
  const porHora = Array.from({ length: 24 }, (_, h) => ({ hora: h, vendas: 0, faturamento: 0 }));
  const porProduto = new Map<string, { produto: string; vendas: number; faturamento: number }>();
  const porPlataforma = new Map<string, { plataforma: string; vendas: number; faturamento: number; liquido: number }>();
  const semOrigem = { vendas: 0, faturamento: 0 };

  // Pedido -> linha da tabela (pelo id da UTM, ou pelo nome casado com o gasto).
  const linhaDe = (p: any): Linha | undefined => {
    let chave: string | undefined = p[campoId];
    if (!chave && p[campoNome]) chave = idPorNome.get(String(p[campoNome]).toLowerCase()) || `nome:${p[campoNome]}`;
    if (chave && !linhas.has(chave)) linhas.set(chave, linhaVazia(chave, p[campoNome] || chave, p[campoId]));
    return chave ? linhas.get(chave) : undefined;
  };

  // Vendas iniciadas (funil): todo pedido CRIADO no período, qualquer status.
  let iniciadas = 0;
  for (const p of pedidosBrutos as any[]) {
    const criado = new Date(p.criadoEm);
    if (criado < inicio || criado >= fim) continue;
    iniciadas += 1;
    const l = linhaDe(p);
    if (l) l.iniciadas += 1;
  }

  for (const p of pedidos as any[]) {
    const valor = p.valor || 0;
    const metodo = p.metodo || "outro";
    if (!porMetodo.has(metodo)) porMetodo.set(metodo, { metodo, geradas: 0, aprovadas: 0, faturamento: 0 });
    const m = porMetodo.get(metodo)!;
    m.geradas += 1;

    const l = linhaDe(p);

    switch (p.status) {
      case "aprovado": {
        const taxas = p.taxas ?? valor * taxaPadraoPct;
        const liquido = valor - taxas - valor * impostoPct - custoPorVenda - valor * coproducaoPct - custoProduto(p.produto);
        const plat = plataformaDaFonte(p);
        if (!porPlataforma.has(plat)) porPlataforma.set(plat, { plataforma: plat, vendas: 0, faturamento: 0, liquido: 0 });
        porPlataforma.get(plat)!.vendas += 1;
        porPlataforma.get(plat)!.faturamento += valor;
        porPlataforma.get(plat)!.liquido += liquido;
        r.faturamento += valor;
        r.taxas += taxas;
        r.liquido += liquido;
        r.vendas += 1;
        m.aprovadas += 1;
        m.faturamento += valor;
        const d = dia(diaLocal(p.ref));
        d.faturamento += valor;
        d.liquido += liquido;
        d.vendas += 1;
        const fonte = p.utm_source || (p.campanhaId || p.campanhaNome ? "sem utm_source" : "sem rastreio");
        if (!porFonte.has(fonte)) porFonte.set(fonte, { fonte, vendas: 0, faturamento: 0 });
        porFonte.get(fonte)!.vendas += 1;
        porFonte.get(fonte)!.faturamento += valor;
        const chaveLocal = p.pais ? `${p.pais}:${p.estado || ""}` : "";
        if (chaveLocal) {
          if (!porLocal.has(chaveLocal)) porLocal.set(chaveLocal, { pais: p.pais, uf: p.estado || undefined, vendas: 0, faturamento: 0 });
          porLocal.get(chaveLocal)!.vendas += 1;
          porLocal.get(chaveLocal)!.faturamento += valor;
        }
        const hora = new Date(p.ref.getTime() + offsetMin * 60_000).getUTCHours();
        porHora[hora].vendas += 1;
        porHora[hora].faturamento += valor;
        const prod = p.produto || "—";
        if (!porProduto.has(prod)) porProduto.set(prod, { produto: prod, vendas: 0, faturamento: 0 });
        porProduto.get(prod)!.vendas += 1;
        porProduto.get(prod)!.faturamento += valor;
        if (l) {
          l.vendas += 1;
          l.faturamento += valor;
          l.liquido += liquido;
        } else {
          semOrigem.vendas += 1;
          semOrigem.faturamento += valor;
        }
        break;
      }
      case "pendente":
        r.pendentes += 1;
        r.valorPendente += valor;
        if (l) {
          l.pendentes += 1;
          l.valorPendente += valor;
        }
        break;
      case "recusado":
        r.recusados += 1;
        break;
      case "cancelado":
        r.cancelados += 1;
        break;
      case "reembolsado":
        r.reembolsados += 1;
        r.valorReembolsado += valor;
        if (l) {
          l.reembolsos += 1;
          l.valorReembolsado += valor;
        }
        break;
      case "chargeback":
        r.chargebacks += 1;
        r.valorChargeback += valor;
        if (l) {
          l.reembolsos += 1;
          l.valorReembolsado += valor;
        }
        break;
    }
  }

  const imposto = r.faturamento * impostoPct;
  const lucro = r.liquido - gasto;

  const tabela = [...linhas.values()]
    .map((l) => {
      const lucroL = l.liquido - l.gasto;
      return {
        ...l,
        gasto: r2(l.gasto),
        faturamento: r2(l.faturamento),
        liquido: r2(l.liquido),
        valorPendente: r2(l.valorPendente),
        lucro: r2(lucroL),
        roas: div(l.faturamento, l.gasto),
        roi: div(lucroL, l.gasto),
        cpa: div(l.gasto, l.vendas),
        cpc: div(l.gasto, l.cliquesLink || l.cliques),
        ctr: div(l.cliquesLink || l.cliques, l.impressoes),
        custoCheckout: div(l.gasto, l.checkouts),
        valorReembolsado: r2(l.valorReembolsado),
        taxaReembolso: div(l.reembolsos, l.vendas + l.reembolsos),
      };
    })
    .sort((a, b) => b.gasto - a.gasto || b.faturamento - a.faturamento);

  const ultimas = [...pedidos]
    .sort((a: any, b: any) => b.ref.getTime() - a.ref.getTime())
    .slice(0, 25)
    .map((p: any) => ({
      id: String(p._id || p.pedidoId),
      quando: p.ref,
      pais: p.pais,
      uf: p.estado,
      cidade: p.cidade,
      status: p.status,
      valor: p.valor,
      metodo: p.metodo,
      produto: p.produto,
      tipoOferta: p.tipoOferta,
      fonte: p.utm_source,
      campanha: p.campanhaNome || p.campanhaId,
      anuncio: p.anuncioNome || p.anuncioId,
    }));

  const decididos = r.vendas + r.recusados + r.cancelados + r.reembolsados + r.chargebacks;
  return {
    periodo: { de, ate, nivel },
    resumo: {
      faturamento: r2(r.faturamento),
      liquido: r2(r.liquido),
      taxas: r2(r.taxas),
      imposto: r2(imposto),
      gasto: r2(gasto),
      lucro: r2(lucro),
      roas: div(r.faturamento, gasto),
      roi: div(lucro, gasto),
      margem: div(lucro, r.faturamento),
      vendas: r.vendas,
      ticketMedio: div(r.faturamento, r.vendas),
      cpa: div(gasto, r.vendas),
      pendentes: r.pendentes,
      valorPendente: r2(r.valorPendente),
      recusados: r.recusados,
      cancelados: r.cancelados,
      reembolsados: r.reembolsados,
      valorReembolsado: r2(r.valorReembolsado),
      chargebacks: r.chargebacks,
      valorChargeback: r2(r.valorChargeback),
      taxaAprovacao: div(r.vendas + r.reembolsados + r.chargebacks, decididos),
      impressoes,
      cliques: cliquesLink || cliques,
      cpc: div(gasto, cliquesLink || cliques),
      ctr: div(cliquesLink || cliques, impressoes),
      checkouts,
    },
    // Funil: cliques no anúncio → visualizações da página → inícios de checkout → pedidos gerados → aprovados.
    // Quando a Meta não informa uma etapa, usa o que o script de rastreio registrou.
    funil: {
      cliques: cliquesLink || cliques,
      visualizacoes: visualizacoes || script.visitas,
      checkouts: checkouts || script.checkouts,
      iniciadas,
      aprovadas: r.vendas,
      fonteVisualizacoes: visualizacoes ? "meta" : "script",
      fonteCheckouts: checkouts ? "meta" : "script",
    },
    diario: [...diario.values()]
      .sort((a, b) => a.data.localeCompare(b.data))
      .map((d) => ({ ...d, faturamento: r2(d.faturamento), gasto: r2(d.gasto), lucro: r2(d.liquido - d.gasto) })),
    tabela,
    semOrigem: { vendas: semOrigem.vendas, faturamento: r2(semOrigem.faturamento) },
    porMetodo: [...porMetodo.values()].map((m) => ({ ...m, faturamento: r2(m.faturamento), conversao: div(m.aprovadas, m.geradas) })),
    porFonte: [...porFonte.values()].sort((a, b) => b.faturamento - a.faturamento),
    porLocal: [...porLocal.values()].map((l) => ({ ...l, faturamento: r2(l.faturamento) })).sort((a, b) => b.faturamento - a.faturamento),
    porHora: porHora.map((h) => ({ ...h, faturamento: r2(h.faturamento) })),
    porProduto: [...porProduto.values()].sort((a, b) => b.faturamento - a.faturamento),
    // Gasto e vendas por plataforma de anúncio (Meta, Google, TikTok, WhatsApp...).
    porPlataforma: (() => {
      const nomes = new Set([...gastoPlat.keys(), ...porPlataforma.keys()]);
      return [...nomes]
        .map((p) => {
          const v = porPlataforma.get(p) || { vendas: 0, faturamento: 0, liquido: 0 };
          const g = gastoPlat.get(p) || 0;
          return { plataforma: p, gasto: r2(g), vendas: v.vendas, faturamento: r2(v.faturamento), lucro: r2(v.liquido - g), roas: div(v.faturamento, g), cpa: div(g, v.vendas) };
        })
        .sort((a, b) => b.faturamento - a.faturamento || b.gasto - a.gasto);
    })(),
    custos: cu,
    ultimas,
  };
}
