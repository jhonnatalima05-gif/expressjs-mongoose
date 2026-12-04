import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat, betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { config } from "../jarvis/config";
import { resumo, custosDe, dataValida, type Nivel } from "./metricas";
import { analisarFadiga } from "./fadiga";
import { previsao } from "./previsao";
import { AlertaModel, RegraModel, UsoIAModel } from "./registros";
import { descreverRegra } from "./regras";
import { diaLocal } from "./alertas";
import type { Conta } from "./contas";

// IA do Trackcash (Claude): diagnóstico do dia, assistente do painel e análise de criativos.
// O cliente nunca vê a chave: tudo roda no servidor com ANTHROPIC_API_KEY, e cada ferramenta
// só lê os dados da própria conta.

const MODELO = () => process.env.TRACKCASH_IA_MODELO || "claude-opus-5-5";
export const LIMITE_MENSAGENS_DIA = Number(process.env.TRACKCASH_IA_LIMITE_DIA || 60);
export const iaDisponivel = () => Boolean(process.env.ANTHROPIC_API_KEY);

let cliente: Anthropic | null = null;
const claude = () => (cliente ??= new Anthropic());

const r2 = (n: any) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) / 100 : n ?? null);

const CONTEXTO = `Você é o analista de tráfego pago do Trackcash, um painel brasileiro que liga cada venda (Hotmart, Kiwify, Cakto, Eduzz e outras) à campanha, ao conjunto e ao anúncio que vendeu, e cruza com o gasto da Meta, do Google e do TikTok.
Os números do Trackcash vêm do webhook da plataforma de vendas (vendas reais), não da estimativa do Gerenciador de Anúncios.
Glossário: faturamento = valor bruto aprovado; lucro = líquido (já sem taxas, imposto, custo do produto e comissões) menos o gasto com anúncios; ROAS = faturamento ÷ gasto; CPA = gasto ÷ vendas; taxaReembolso = devoluções ÷ (vendas + devoluções).
Escreva em português do Brasil, direto, como um gestor de tráfego experiente falando com o dono do negócio. Valores em reais no formato R$ 1.234,56. Não invente números: use só os dados recebidos. Quando a amostra for pequena (poucas vendas ou pouco gasto), diga isso em vez de tirar conclusões fortes.`;

// Linhas da tabela resumidas para a IA (menos tokens, mesmos números).
function enxuto(l: any) {
  return {
    id: l.id, nome: l.nome, campanha: l.campanha, plataforma: l.plataforma, gasto: r2(l.gasto), vendas: l.vendas, faturamento: r2(l.faturamento),
    lucro: r2(l.lucro), roas: r2(l.roas), cpa: r2(l.cpa), ctr: r2(l.ctr), pendentes: l.pendentes, taxaReembolso: r2(l.taxaReembolso),
  };
}

// ---------- Diagnóstico do dia ----------

const Diagnostico = z.object({
  resumo: z.string().describe("2 a 4 frases: como foi o dia e o que mais importa agora."),
  destaques: z.array(z.string()).describe("Até 4 pontos curtos: o que foi bem, o que foi mal, riscos."),
  sugestoes: z
    .array(
      z.object({
        acao: z.enum(["pausar", "ativar", "aumentar_orcamento", "reduzir_orcamento", "observar", "trocar_criativo"]),
        nivel: z.enum(["campanha", "conjunto", "anuncio"]),
        alvoId: z.string().describe("id exatamente como veio nos dados"),
        plataforma: z.enum(["meta", "google", "tiktok"]).describe("plataforma do alvo, como veio nos dados"),
        alvoNome: z.string(),
        percentual: z.number().nullable().describe("Só para mudança de orçamento: 10 a 30. Senão null."),
        motivo: z.string().describe("Por quê, com os números."),
      })
    )
    .describe("Até 5 sugestões práticas, da mais importante para a menos importante."),
});
export type DiagnosticoIA = z.infer<typeof Diagnostico>;

export async function diagnosticar(dados: any): Promise<DiagnosticoIA | null> {
  if (!iaDisponivel()) return null;
  const resp = await claude().beta.messages.parse({
    model: MODELO(),
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(Diagnostico) },
    system: [
      {
        type: "text",
        text:
          CONTEXTO +
          `\nTarefa: diagnóstico diário. Compare ontem com a média dos 7 dias anteriores, aponte o que mudou e sugira ações.
Regras das sugestões: use só ids presentes em "anuncios" ou "conjuntos"; "pausar" só com gasto relevante (pelo menos 1,5x o CPA médio) e resultado ruim; "aumentar_orcamento" só para conjunto/campanha com lucro e ROAS acima da média e pelo menos 3 vendas; mudanças de orçamento de 10% a 30%; criativo cansado = "trocar_criativo". Se nada pede ação, devolva sugestões vazias.`,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [{ role: "user", content: `Dados (JSON):\n${JSON.stringify(dados)}` }],
  });
  if (resp.stop_reason === "refusal") return null;
  return resp.parsed_output ?? null;
}

// Junta os números que o diagnóstico usa.
export async function dadosDoDia(conta: Conta | null, dia: string) {
  const contaId = conta ? String(conta._id) : null;
  const custos = custosDe(conta);
  const d = new Date(`${dia}T12:00:00-03:00`).getTime();
  const semana = diaLocal(-7, d);
  const vespera = diaLocal(-1, d);
  const [rDia, r7, conj, fad, alertas] = await Promise.all([
    resumo(dia, dia, "anuncio", contaId, custos),
    resumo(semana, vespera, "campanha", contaId, custos),
    resumo(dia, dia, "conjunto", contaId, custos),
    analisarFadiga(contaId, dia),
    AlertaModel.find({ contaId, resolvidoEm: null }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  const media = (k: string) => r2((r7.resumo as any)[k] / 7);
  return {
    dia,
    resumo: rDia.resumo,
    mediaDiaria7d: { faturamento: media("faturamento"), lucro: media("lucro"), gasto: media("gasto"), vendas: r2(r7.resumo.vendas / 7), roas: r2(r7.resumo.roas), cpa: r2(r7.resumo.cpa) },
    porMetodo: rDia.porMetodo,
    porPlataforma: rDia.porPlataforma,
    anuncios: (rDia.tabela as any[]).slice(0, 20).map(enxuto),
    conjuntos: (conj.tabela as any[]).slice(0, 12).map(enxuto),
    criativosCansados: fad.filter((f) => f.status !== "ok").slice(0, 6),
    alertasAbertos: (alertas as any[]).map((a) => a.titulo),
  };
}

// ---------- Assistente ("Pergunte ao Trackcash") ----------

// Gasta a cota do dia. Devolve false se não houver saldo; senão, quantas mensagens ainda restam (número >= 0).
export async function usarCota(contaId: string | null, quanto = 1): Promise<number | false> {
  const data = diaLocal(0);
  const uso: any = await UsoIAModel.findOne({ contaId, data }).lean();
  if ((uso?.mensagens || 0) + quanto > LIMITE_MENSAGENS_DIA) return false;
  // Incremento atômico: duas perguntas ao mesmo tempo não passam do limite.
  const depois: any = await UsoIAModel.findOneAndUpdate({ contaId, data }, { $inc: { mensagens: quanto } }, { upsert: true, new: true }).lean();
  const total = depois?.mensagens ?? quanto;
  if (total > LIMITE_MENSAGENS_DIA) {
    await UsoIAModel.updateOne({ contaId, data }, { $inc: { mensagens: -quanto } });
    return false;
  }
  return LIMITE_MENSAGENS_DIA - total;
}

export type MensagemChat = { papel: "usuario" | "assistente"; texto: string };

export async function perguntar(conta: Conta | null, historico: MensagemChat[], pergunta: string) {
  const contaId = conta ? String(conta._id) : null;
  const custos = custosDe(conta);
  const json = (v: unknown) => JSON.stringify(v);
  const DATA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("AAAA-MM-DD");

  const tools = [
    betaZodTool({
      name: "consultar_periodo",
      description:
        "Números de um período: resumo (faturamento, lucro, gasto, ROAS, CPA, vendas, pendentes, reembolsos), por forma de pagamento, por plataforma de anúncio, por produto e a tabela por campanha, conjunto ou anúncio (até 30 linhas, ordenadas por gasto).",
      inputSchema: z.object({ de: DATA, ate: DATA, nivel: z.enum(["campanha", "conjunto", "anuncio"]) }),
      run: async ({ de, ate, nivel }) => {
        if (!dataValida(de) || !dataValida(ate)) return "Erro: data que não existe no calendário.";
        if (de > ate) return "Erro: 'de' depois de 'ate'.";
        const r = await resumo(de, ate, nivel as Nivel, contaId, custos);
        return json({ periodo: r.periodo, resumo: r.resumo, porMetodo: r.porMetodo, porPlataforma: r.porPlataforma, porProduto: r.porProduto.slice(0, 8), semOrigem: r.semOrigem, tabela: (r.tabela as any[]).slice(0, 30).map(enxuto) });
      },
    }),
    betaZodTool({
      name: "vendas_por_dia_e_hora",
      description: "Série diária (faturamento, gasto, lucro, vendas) e vendas por hora do dia num período.",
      inputSchema: z.object({ de: DATA, ate: DATA }),
      run: async ({ de, ate }) => {
        if (!dataValida(de) || !dataValida(ate) || de > ate) return "Erro: período inválido (use AAAA-MM-DD e de <= ate).";
        const r = await resumo(de, ate, "campanha", contaId, custos);
        return json({ diario: r.diario, porHora: r.porHora.filter((h: any) => h.vendas) });
      },
    }),
    betaZodTool({
      name: "criativos_cansados",
      description: "Anúncios com sinais de fadiga (queda de CTR, frequência alta, CPA subindo) nos últimos 14 dias.",
      inputSchema: z.object({}),
      run: async () => json((await analisarFadiga(contaId, diaLocal(0))).slice(0, 15)),
    }),
    betaZodTool({
      name: "previsao",
      description: "Projeção de faturamento, gasto e lucro para o fim de hoje e o fim do mês.",
      inputSchema: z.object({}),
      run: async () => json(await previsao(conta)),
    }),
    betaZodTool({
      name: "alertas_e_regras",
      description: "Alertas abertos e regras automáticas configuradas.",
      inputSchema: z.object({}),
      run: async () => {
        const [alertas, regras] = await Promise.all([
          AlertaModel.find({ contaId, resolvidoEm: null }).sort({ createdAt: -1 }).limit(15).lean(),
          RegraModel.find({ contaId }).lean(),
        ]);
        return json({ alertas: (alertas as any[]).map((a) => ({ titulo: a.titulo, detalhe: a.detalhe, quando: a.createdAt })), regras: (regras as any[]).map((r) => ({ ativa: r.ativa, regra: descreverRegra(r) })) });
      },
    }),
  ];

  const mensagens: Anthropic.Beta.BetaMessageParam[] = historico
    .filter((m) => m.texto && m.texto.trim())
    .slice(-12)
    .map((m) => ({ role: m.papel === "usuario" ? ("user" as const) : ("assistant" as const), content: m.texto.slice(0, 4000) }));
  if (mensagens.length && mensagens[0].role !== "user") mensagens.shift();
  mensagens.push({ role: "user", content: pergunta.slice(0, 2000) });

  const final = await claude()
    .beta.messages.toolRunner({
      model: MODELO(),
      max_tokens: 16000,
      max_iterations: 8,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system:
        CONTEXTO +
        `\nVocê responde perguntas no chat do painel. Hoje é ${diaLocal(0)} (fuso de Brasília). Use as ferramentas para buscar os números antes de responder; não peça ao usuário números que você consegue consultar. Responda curto (até ~150 palavras), com os números que sustentam a resposta e, quando fizer sentido, uma recomendação prática. Use listas curtas quando ajudar. Sem tabelas grandes.`,
      tools,
      messages: mensagens,
    })
    .runUntilDone();

  if (final.stop_reason === "refusal") return "Não consigo ajudar com esse pedido. Pergunte sobre suas vendas, campanhas ou anúncios.";
  const texto = final.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return texto || "Não encontrei uma resposta. Tente perguntar de outro jeito.";
}

// ---------- Análise de criativos ----------

const AnaliseCriativos = z.object({
  resumo: z.string().describe("2 a 3 frases sobre o que os criativos que vendem têm em comum."),
  vencedores: z.array(z.string()).describe("Padrões dos anúncios com melhor resultado (gancho, promessa, formato, prova)."),
  perdedores: z.array(z.string()).describe("O que os anúncios com pior resultado fazem diferente."),
  ideias: z
    .array(z.object({ angulo: z.string(), gancho: z.string().describe("Primeira frase/3 primeiros segundos"), formato: z.string() }))
    .describe("3 a 5 ideias de novos criativos para testar, baseadas nos vencedores."),
  porAnuncio: z.array(z.object({ id: z.string(), leitura: z.string().describe("Uma frase sobre esse anúncio.") })),
});
export type AnaliseCriativosIA = z.infer<typeof AnaliseCriativos>;

async function imagemBase64(url: string) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const tipo = (r.headers.get("content-type") || "").split(";")[0];
    if (!r.ok || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(tipo)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 3_500_000) return null;
    return { tipo: tipo as "image/jpeg" | "image/png" | "image/webp" | "image/gif", dados: buf.toString("base64") };
  } catch {
    return null;
  }
}

// Busca texto e imagem dos anúncios na Meta e pede a leitura dos padrões.
export async function analisarCriativos(conta: Conta | null) {
  if (!iaDisponivel()) throw new Error("IA não configurada no servidor (ANTHROPIC_API_KEY).");
  const contaId = conta ? String(conta._id) : null;
  const token = conta ? conta.meta?.accessToken : config.meta.accessToken;
  if (!token) throw new Error("Conecte a Meta para analisar os criativos.");
  const r = await resumo(diaLocal(-14), diaLocal(0), "anuncio", contaId, custosDe(conta));
  const anuncios = (r.tabela as any[]).filter((l) => l.id && /^\d+$/.test(l.id) && (l.plataforma || "meta") === "meta" && l.gasto > 0).slice(0, 8);
  if (anuncios.length < 2) throw new Error("Preciso de pelo menos 2 anúncios com gasto nos últimos 14 dias.");

  const conteudo: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const a of anuncios) {
    let criativo: any = {};
    try {
      const qs = new URLSearchParams({ fields: "name,creative{title,body,thumbnail_url,image_url,object_story_spec}", access_token: token });
      const resp = await fetch(`https://graph.facebook.com/${config.meta.apiVersion}/${a.id}?${qs}`);
      criativo = (await resp.json())?.creative || {};
    } catch {
      /* segue só com os números */
    }
    const spec = criativo.object_story_spec || {};
    const texto = criativo.body || spec.link_data?.message || spec.video_data?.message || "";
    const titulo = criativo.title || spec.link_data?.name || spec.video_data?.title || "";
    conteudo.push({
      type: "text",
      text: `Anúncio ${a.id} — "${a.nome}" (campanha ${a.campanha || "—"}). Gasto R$ ${r2(a.gasto)}, ${a.vendas} vendas, CPA ${r2(a.cpa) ?? "sem venda"}, ROAS ${r2(a.roas) ?? 0}, CTR ${a.ctr ? (a.ctr * 100).toFixed(2) + "%" : "—"}, lucro R$ ${r2(a.lucro)}.\nTítulo: ${titulo || "—"}\nTexto: ${String(texto).slice(0, 1200) || "—"}`,
    });
    const url = criativo.image_url || criativo.thumbnail_url;
    const img = url ? await imagemBase64(url) : null;
    if (img) conteudo.push({ type: "image", source: { type: "base64", media_type: img.tipo, data: img.dados } });
  }
  conteudo.push({ type: "text", text: "Compare os anúncios acima (números, textos e imagens) e devolva a análise." });

  const resp = await claude().beta.messages.parse({
    model: MODELO(),
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(AnaliseCriativos) },
    system: CONTEXTO + "\nTarefa: análise de criativos. Ligue o que você vê nos criativos (gancho, promessa, oferta, prova, formato, cores, texto na imagem) aos resultados. Seja concreto.",
    messages: [{ role: "user", content: conteudo }],
  });
  if (resp.stop_reason === "refusal" || !resp.parsed_output) throw new Error("A IA não conseguiu analisar esses criativos.");
  return { geradoEm: new Date(), anuncios: anuncios.map(enxuto), ...resp.parsed_output };
}
