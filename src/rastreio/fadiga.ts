import { GastoModel, PedidoModel } from "./models";

// Detector de criativo cansado: compara o CTR, a frequência e o CPA dos últimos 3 dias
// com os dias anteriores do mesmo anúncio. Criativo cansado = o público já viu demais e parou de clicar.

export type Fadiga = {
  anuncioId: string;
  anuncio: string;
  campanha?: string;
  plataforma: string;
  status: "ok" | "cansando" | "cansado";
  motivo: string;
  dias: number;
  gasto: number;
  ctrAntes: number | null;
  ctrAgora: number | null;
  quedaCtr: number | null; // 0,35 = caiu 35%
  frequencia: number | null; // média dos últimos 3 dias
  cpaAntes: number | null;
  cpaAgora: number | null;
};

const diaDe = (d: Date, offsetMin = -180) => new Date(d.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);

export async function analisarFadiga(contaId: string | null, hoje: string): Promise<Fadiga[]> {
  const inicio = new Date(new Date(`${hoje}T00:00:00-03:00`).getTime() - 13 * 86_400_000);
  const de = diaDe(inicio);
  const [gastos, pedidos] = await Promise.all([
    GastoModel.find({ contaId, data: { $gte: de, $lte: hoje } }).lean(),
    PedidoModel.find({ contaId, status: "aprovado", pagoEm: { $gte: inicio }, anuncioId: { $exists: true } })
      .select("anuncioId pagoEm")
      .lean(),
  ]);
  const porAnuncio = new Map<string, any[]>();
  for (const g of gastos as any[]) {
    if (!g.anuncioId) continue;
    if (!porAnuncio.has(g.anuncioId)) porAnuncio.set(g.anuncioId, []);
    porAnuncio.get(g.anuncioId)!.push(g);
  }
  const vendasDia = new Map<string, number>(); // "<anuncio>|<dia>" -> vendas
  for (const p of pedidos as any[]) {
    if (!p.anuncioId || !p.pagoEm) continue;
    const k = `${p.anuncioId}|${diaDe(new Date(p.pagoEm))}`;
    vendasDia.set(k, (vendasDia.get(k) || 0) + 1);
  }

  const saida: Fadiga[] = [];
  for (const [id, linhas] of porAnuncio) {
    const dias = linhas.filter((l) => (l.impressoes || 0) > 0).sort((a, b) => a.data.localeCompare(b.data));
    const gasto = dias.reduce((a, l) => a + (l.gasto || 0), 0);
    if (dias.length < 6 || gasto < 30) continue;
    const recentes = dias.slice(-3);
    const antes = dias.slice(0, -3).slice(-7);
    const soma = (arr: any[], k: string) => arr.reduce((a, l) => a + (Number(l[k]) || 0), 0);
    const ctr = (arr: any[]) => {
      const imp = soma(arr, "impressoes");
      return imp ? (soma(arr, "cliquesLink") || soma(arr, "cliques")) / imp : null;
    };
    const cpa = (arr: any[]) => {
      const v = arr.reduce((a, l) => a + (vendasDia.get(`${id}|${l.data}`) || 0), 0);
      return v ? soma(arr, "gasto") / v : null;
    };
    const ctrAntes = ctr(antes);
    const ctrAgora = ctr(recentes);
    const quedaCtr = ctrAntes && ctrAgora !== null ? 1 - ctrAgora / ctrAntes : null;
    const freqs = recentes.map((l) => Number(l.frequencia) || 0).filter(Boolean);
    const frequencia = freqs.length ? freqs.reduce((a, b) => a + b, 0) / freqs.length : null;
    const cpaAntes = cpa(antes);
    const cpaAgora = cpa(recentes);
    const cpaSubiu = cpaAntes !== null && (cpaAgora === null ? soma(recentes, "gasto") > cpaAntes * 1.5 : cpaAgora > cpaAntes * 1.4);

    let status: Fadiga["status"] = "ok";
    const motivos: string[] = [];
    if (quedaCtr !== null && quedaCtr >= 0.2) motivos.push(`CTR caiu ${Math.round(quedaCtr * 100)}%`);
    if (frequencia !== null && frequencia >= 2.5) motivos.push(`frequência ${frequencia.toFixed(1).replace(".", ",")}`);
    if (cpaSubiu) motivos.push("CPA subindo");
    if (quedaCtr !== null && quedaCtr >= 0.35 && ((frequencia ?? 0) >= 2.5 || cpaSubiu)) status = "cansado";
    else if ((quedaCtr !== null && quedaCtr >= 0.2) || (frequencia ?? 0) >= 3.5 || (cpaSubiu && (quedaCtr ?? 0) > 0.1)) status = "cansando";

    const ultimo = dias[dias.length - 1];
    saida.push({
      anuncioId: id,
      anuncio: ultimo.anuncioNome || id,
      campanha: ultimo.campanhaNome,
      plataforma: ultimo.plataforma || "meta",
      status,
      motivo: motivos.join(", ") || "estável",
      dias: dias.length,
      gasto: Math.round(gasto * 100) / 100,
      ctrAntes,
      ctrAgora,
      quedaCtr,
      frequencia,
      cpaAntes,
      cpaAgora,
    });
  }
  const peso = { cansado: 0, cansando: 1, ok: 2 };
  return saida.sort((a, b) => peso[a.status] - peso[b.status] || b.gasto - a.gasto);
}
