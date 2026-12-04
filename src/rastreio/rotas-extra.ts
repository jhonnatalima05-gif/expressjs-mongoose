import crypto from "crypto";
import path from "path";
import express, { Router } from "express";
import { autenticar, baseUrl, comErros, contaIdDe, exigirAtiva, exigirEdicao, exigirRecurso, ipDe } from "./auth";
import { AcaoModel, AlertaModel, PushModel, RegraModel, RelatorioModel, UsoIAModel } from "./registros";
import { ContaModel, assinarEstado, contaDaChave, gerarConviteMembro, hashChave, lerEstado, linkConvite, novaChave, recursosDe, RECURSOS, type Plano } from "./contas";
import { chavesPush, destinoPush } from "./notificar";
import { previsao } from "./previsao";
import { analisarFadiga } from "./fadiga";
import { descreverRegra, METRICAS } from "./regras";
import { executarAcao, type Acao } from "./acoes";
import { gerarResumoDiario } from "./diario";
import { analisarCriativos, iaDisponivel, LIMITE_MENSAGENS_DIA, perguntar, usarCota } from "./ia";
import { diaLocal } from "./alertas";
import { googleDisponivel, listarClientes, trocarCodigo, urlAutorizacao } from "./google-ads";
import { GastoModel, PedidoModel, VisitaModel } from "./models";
import { destrinchar } from "./atribuicao";
import { resumo, custosDe, dataValida, numeroBR, type Nivel } from "./metricas";
import { enviarEmail } from "../jarvis/integrations/email";
import { normalizarTelefone } from "../jarvis/integrations/whatsapp";
import { tratarMcp } from "./mcp";

const r = comErros(Router());
const json = express.json({ limit: "64kb" });
const ID = /^[a-f0-9]{24}$/;
const web = (arquivo: string) => path.resolve("rastreio/web", arquivo);

// ---------- App instalável (PWA) ----------

r.get("/manifest.webmanifest", (_req, res) => res.type("application/manifest+json").set("Cache-Control", "public, max-age=3600").sendFile(web("manifest.webmanifest")));
r.get("/sw.js", (_req, res) => res.type("application/javascript").set({ "Cache-Control": "no-cache", "Service-Worker-Allowed": "/r/" }).sendFile(web("sw.js")));
r.get(/^\/icone-(192|512|maskable)\.png$/, (req, res) => res.set("Cache-Control", "public, max-age=86400").sendFile(web(`icones/${req.path.slice(1)}`)));

// ---------- Push ----------

r.get("/api/push/chave", async (_req, res) => {
  try {
    res.json({ chave: (await chavesPush()).publicKey });
  } catch (err: any) {
    res.status(503).json({ error: err.message });
  }
});

r.post("/api/push", autenticar, json, async (req, res) => {
  const s = req.body?.inscricao || {};
  if (typeof s.endpoint !== "string" || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ error: "Inscrição inválida." });
  await PushModel.updateOne(
    { endpoint: s.endpoint },
    { $set: { contaId: destinoPush(res.locals.principal), chaves: { p256dh: String(s.keys.p256dh), auth: String(s.keys.auth) }, userAgent: String(req.get("user-agent") || "").slice(0, 300) } },
    { upsert: true }
  );
  res.json({ ok: true });
});

r.delete("/api/push", autenticar, json, async (req, res) => {
  const endpoint = String(req.body?.endpoint || "");
  if (endpoint) await PushModel.deleteOne({ endpoint, contaId: destinoPush(res.locals.principal) });
  res.json({ ok: true });
});

// ---------- Alertas ----------

r.get("/api/alertas", autenticar, exigirAtiva, async (_req, res) => {
  const contaId = contaIdDe(res);
  const alertas: any[] = await AlertaModel.find({ contaId }).sort({ createdAt: -1 }).limit(60).lean();
  res.json({
    naoLidos: alertas.filter((a) => !a.lidoEm && !a.resolvidoEm).length,
    alertas: alertas.map((a) => ({ id: String(a._id), tipo: a.tipo, nivel: a.nivel, titulo: a.titulo, detalhe: a.detalhe, alvo: a.alvo || null, criadoEm: a.createdAt, resolvidoEm: a.resolvidoEm || null, lido: Boolean(a.lidoEm) })),
  });
});

r.post("/api/alertas/lidos", autenticar, async (_req, res) => {
  await AlertaModel.updateMany({ contaId: contaIdDe(res), lidoEm: null }, { $set: { lidoEm: new Date() } });
  res.json({ ok: true });
});

r.post("/api/alertas/:id/resolver", autenticar, exigirEdicao, async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(404).json({ error: "Alerta não encontrado." });
  const contaId = contaIdDe(res);
  // Fechado pelo cliente com o problema ainda ativo: o vigia não reabre (nem avisa de novo) até o problema sumir.
  const aberto = await AlertaModel.updateOne({ _id: req.params.id, contaId, resolvidoEm: null }, { $set: { resolvidoEm: new Date(), lidoEm: new Date(), silenciado: true } });
  const ok = aberto.matchedCount ? aberto : await AlertaModel.updateOne({ _id: req.params.id, contaId }, { $set: { lidoEm: new Date() } });
  res.status(ok.matchedCount ? 200 : 404).json(ok.matchedCount ? { ok: true } : { error: "Alerta não encontrado." });
});

// ---------- Previsão, fadiga, histórico de ações ----------

r.get("/api/previsao", autenticar, exigirAtiva, async (_req, res) => {
  try {
    res.json(await previsao(res.locals.conta));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

r.get("/api/fadiga", autenticar, exigirAtiva, exigirRecurso("fadiga"), async (_req, res) => {
  res.json({ anuncios: await analisarFadiga(contaIdDe(res), diaLocal(0)) });
});

r.get("/api/acoes", autenticar, exigirAtiva, async (_req, res) => {
  const acoes: any[] = await AcaoModel.find({ contaId: contaIdDe(res) }).sort({ createdAt: -1 }).limit(50).lean();
  res.json({ acoes: acoes.map((a) => ({ id: String(a._id), origem: a.origem, acao: a.acao, alvo: a.alvo, detalhe: a.detalhe, ok: a.ok, erro: a.erro || "", quando: a.createdAt })) });
});

// Ação manual ou sugestão da IA aplicada com um toque (sempre com a confirmação do cliente no painel).
r.post("/api/acao", autenticar, exigirAtiva, exigirEdicao, json, async (req, res) => {
  const b = req.body || {};
  const acao = String(b.acao) as Acao;
  if (!["pausar", "ativar", "aumentar_orcamento", "reduzir_orcamento"].includes(acao)) return res.status(400).json({ error: "Ação inválida." });
  const recursos = recursosDe(res.locals.conta);
  if (!recursos.regras) return res.status(403).json({ error: "Agir nos anúncios pelo Trackcash faz parte do plano Pro.", upgrade: "pro" });
  if (acao.includes("orcamento") && !recursos.copiloto) return res.status(403).json({ error: "Mudar orçamento pelo Trackcash faz parte do plano Escala.", upgrade: "escala" });
  const nivel = ["campanha", "conjunto", "anuncio"].includes(b.nivel) ? b.nivel : "anuncio";
  if (!/^\d{5,30}$/.test(String(b.id || ""))) return res.status(400).json({ error: "Id de anúncio/conjunto/campanha inválido." });
  // Só a Meta aceita ações pelo Trackcash; Google e TikTok ficam só no aviso.
  const campo = nivel === "campanha" ? "campanhaId" : nivel === "conjunto" ? "conjuntoId" : "anuncioId";
  const registro: any = await GastoModel.findOne({ contaId: contaIdDe(res), [campo]: String(b.id) }).select("plataforma").lean();
  if (registro && (registro.plataforma || "meta") !== "meta") return res.status(400).json({ error: "Pausar e mudar orçamento pelo Trackcash funciona só na Meta. No Google e no TikTok, faça pelo gerenciador de anúncios." });
  const resultado = await executarAcao(res.locals.conta, {
    acao,
    id: String(b.id || ""),
    nivel,
    nome: String(b.nome || "").slice(0, 200),
    percentual: Number(b.percentual) || 20,
    origem: b.origem === "sugestao" ? "sugestao" : "painel",
    motivo: String(b.motivo || "").slice(0, 300),
  });
  res.status(resultado.ok ? 200 : 502).json(resultado.ok ? resultado : { error: resultado.erro });
});

// ---------- Regras automáticas ----------

function regraPublica(x: any) {
  return { id: String(x._id), nome: x.nome || "", ativa: x.ativa, nivel: x.nivel, metrica: x.metrica, operador: x.operador, valor: x.valor, janela: x.janela, gastoMinimo: x.gastoMinimo || 0, acao: x.acao, percentual: x.percentual, descricao: descreverRegra(x), ultimaExecucao: x.ultimaExecucao || null };
}

function validarRegra(b: any, recursos: ReturnType<typeof recursosDe>) {
  const v: any = {};
  if (b.nome !== undefined) v.nome = String(b.nome || "").trim().slice(0, 80);
  if (b.ativa !== undefined) v.ativa = Boolean(b.ativa);
  if (b.nivel !== undefined) {
    if (!["campanha", "conjunto", "anuncio"].includes(b.nivel)) return { erro: "Nível inválido." };
    v.nivel = b.nivel;
  }
  if (b.metrica !== undefined) {
    if (!METRICAS[b.metrica]) return { erro: "Métrica inválida." };
    v.metrica = b.metrica;
  }
  if (b.operador !== undefined) {
    if (![">", ">=", "<", "<="].includes(b.operador)) return { erro: "Operador inválido." };
    v.operador = b.operador;
  }
  if (b.valor !== undefined) {
    const n = numeroBR(b.valor);
    if (!Number.isFinite(n) || n < 0 || n > 1e7) return { erro: "Valor inválido." };
    v.valor = n;
  }
  if (b.janela !== undefined) {
    if (!["hoje", "3d", "7d"].includes(b.janela)) return { erro: "Janela inválida." };
    v.janela = b.janela;
  }
  if (b.gastoMinimo !== undefined) {
    const n = numeroBR(b.gastoMinimo || 0);
    if (!Number.isFinite(n) || n < 0 || n > 1e7) return { erro: "Gasto mínimo inválido." };
    v.gastoMinimo = n;
  }
  if (b.acao !== undefined) {
    if (!["avisar", "pausar", "aumentar_orcamento", "reduzir_orcamento"].includes(b.acao)) return { erro: "Ação inválida." };
    if (b.acao.includes("orcamento") && !recursos.copiloto) return { erro: "Regras que mudam orçamento fazem parte do plano Escala.", upgrade: "escala" };
    v.acao = b.acao;
  }
  if (b.percentual !== undefined) {
    const n = Number(b.percentual);
    if (!Number.isFinite(n) || n < 1 || n > 50) return { erro: "Percentual de orçamento entre 1% e 50%." };
    v.percentual = Math.round(n);
  }
  if ((v.acao || "").includes("orcamento") && v.nivel === "anuncio") return { erro: "Anúncio não tem orçamento: use conjunto ou campanha." };
  return { v };
}

r.get("/api/regras", autenticar, exigirAtiva, exigirRecurso("regras"), async (_req, res) => {
  const regras: any[] = await RegraModel.find({ contaId: contaIdDe(res) }).sort({ createdAt: 1 }).lean();
  res.json({ regras: regras.map(regraPublica) });
});

r.post("/api/regras", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("regras"), json, async (req, res) => {
  const contaId = contaIdDe(res);
  if ((await RegraModel.countDocuments({ contaId })) >= 30) return res.status(400).json({ error: "Limite de 30 regras por conta." });
  const { v, erro, upgrade } = validarRegra({ nivel: "anuncio", janela: "hoje", acao: "avisar", operador: ">", ...req.body }, recursosDe(res.locals.conta)) as any;
  if (erro) return res.status(upgrade ? 403 : 400).json({ error: erro, upgrade });
  if (!v.metrica || v.valor === undefined) return res.status(400).json({ error: "Informe a métrica e o valor." });
  const nova = await RegraModel.create({ contaId, ...v });
  res.json({ ok: true, regra: regraPublica(nova) });
});

r.put("/api/regras/:id", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("regras"), json, async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(404).json({ error: "Regra não encontrada." });
  const atual: any = await RegraModel.findOne({ _id: req.params.id, contaId: contaIdDe(res) }).lean();
  if (!atual) return res.status(404).json({ error: "Regra não encontrada." });
  // A ação salva só é revalidada se vier no corpo: assim dá para desligar uma regra de orçamento depois de sair do Escala.
  const corpo = { ...req.body, nivel: req.body?.nivel ?? atual.nivel, acao: req.body?.acao ?? "avisar" };
  const { v, erro, upgrade } = validarRegra(corpo, recursosDe(res.locals.conta)) as any;
  if (erro) return res.status(upgrade ? 403 : 400).json({ error: erro, upgrade });
  if (req.body?.acao === undefined) delete v.acao;
  if (String(v.acao ?? atual.acao).includes("orcamento") && (v.nivel ?? atual.nivel) === "anuncio") return res.status(400).json({ error: "Anúncio não tem orçamento: use conjunto ou campanha." });
  await RegraModel.updateOne({ _id: atual._id }, { $set: v });
  res.json({ ok: true, regra: regraPublica({ ...atual, ...v }) });
});

r.delete("/api/regras/:id", autenticar, exigirEdicao, async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(404).json({ error: "Regra não encontrada." });
  await RegraModel.deleteOne({ _id: req.params.id, contaId: contaIdDe(res) });
  res.json({ ok: true });
});

// ---------- Diagnóstico do dia ----------

function relatorioPublico(x: any) {
  return x ? { dia: x.data, texto: x.texto, ia: x.ia || null, numeros: x.numeros?.resumo || null, enviadoPor: x.enviadoPor || [], geradoEm: x.updatedAt || x.createdAt } : null;
}

r.get("/api/diagnostico", autenticar, exigirAtiva, async (req, res) => {
  const contaId = contaIdDe(res);
  const dia = String(req.query.dia || "");
  const rel = dataValida(dia) ? await RelatorioModel.findOne({ contaId, data: dia }).lean() : await RelatorioModel.findOne({ contaId }).sort({ data: -1 }).lean();
  res.json({ relatorio: relatorioPublico(rel), ia: recursosDe(res.locals.conta).ia && iaDisponivel() });
});

r.post("/api/diagnostico", autenticar, exigirAtiva, exigirEdicao, json, async (req, res) => {
  const conta = res.locals.conta;
  const dia = dataValida(req.body?.dia) ? String(req.body.dia) : diaLocal(0);
  if (dia > diaLocal(0)) return res.status(400).json({ error: "Dia no futuro." });
  if (recursosDe(conta).ia && iaDisponivel() && (await usarCota(contaIdDe(res), 5)) === false) return res.status(429).json({ error: "Limite diário da IA atingido. Amanhã libera de novo." });
  try {
    const feito = await gerarResumoDiario(conta, dia, { enviar: false });
    const rel = await RelatorioModel.findOne({ contaId: contaIdDe(res), data: dia }).lean();
    res.json({ relatorio: relatorioPublico(rel) || { dia, texto: feito.texto, ia: feito.ia } });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Assistente e criativos (IA) ----------

r.post("/api/ia/chat", autenticar, exigirAtiva, exigirRecurso("ia"), json, async (req, res) => {
  if (!iaDisponivel()) return res.status(503).json({ error: "A IA ainda não foi ligada no servidor." });
  const pergunta = String(req.body?.pergunta || "").trim();
  if (!pergunta) return res.status(400).json({ error: "Escreva uma pergunta." });
  const restantes = await usarCota(contaIdDe(res));
  if (restantes === false) return res.status(429).json({ error: `Você usou as ${LIMITE_MENSAGENS_DIA} perguntas de hoje. Amanhã libera de novo.`, restantes: 0 });
  const historico = Array.isArray(req.body?.historico) ? req.body.historico.slice(-12).map((m: any) => ({ papel: m?.papel === "assistente" ? "assistente" : "usuario", texto: String(m?.texto || "") })) : [];
  try {
    res.json({ resposta: await perguntar(res.locals.conta, historico, pergunta), restantes });
  } catch (err: any) {
    console.error("❌ Trackcash IA (chat):", err.message);
    res.status(502).json({ error: "A IA não respondeu agora. Tente de novo em instantes." });
  }
});

r.get("/api/ia/criativos", autenticar, exigirAtiva, exigirRecurso("ia"), async (_req, res) => {
  const usos: any[] = await UsoIAModel.find({ contaId: contaIdDe(res), "cache.criativos": { $exists: true } }).sort({ data: -1 }).limit(1).lean();
  res.json({ analise: usos[0]?.cache?.criativos || null });
});

r.post("/api/ia/criativos", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("ia"), async (_req, res) => {
  const contaId = contaIdDe(res);
  if (!iaDisponivel()) return res.status(503).json({ error: "A IA ainda não foi ligada no servidor." });
  if ((await usarCota(contaId, 5)) === false) return res.status(429).json({ error: "Limite diário da IA atingido. Amanhã libera de novo." });
  try {
    const analise = await analisarCriativos(res.locals.conta);
    await UsoIAModel.updateOne({ contaId, data: diaLocal(0) }, { $set: { "cache.criativos": analise } }, { upsert: true });
    res.json({ analise });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- Google Ads (OAuth) ----------

r.get("/api/google/conectar", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("google"), (req, res) => {
  if (!res.locals.conta) return res.status(400).json({ error: "O dono configura o Google pelas variáveis do servidor." });
  if (!googleDisponivel()) return res.status(503).json({ error: "A integração com o Google Ads ainda não foi ligada no servidor." });
  // O estado fica preso a este navegador (cookie com um número aleatório): o link de autorização não serve para outra pessoa.
  const nonce = crypto.randomBytes(16).toString("base64url");
  const seguro = baseUrl(req).startsWith("https:");
  res.cookie("tc_g", nonce, { httpOnly: true, secure: seguro, sameSite: "lax", path: "/r/google", maxAge: 900_000 });
  res.json({ url: urlAutorizacao(assinarEstado(`${res.locals.conta._id}~${hashChave(nonce)}`), `${baseUrl(req)}/r/google/retorno`) });
});

r.get("/google/retorno", async (req, res) => {
  const [contaId, marca] = (lerEstado(String(req.query.state || "")) || "").split("~");
  const cookie = /(?:^|;\s*)tc_g=([^;]+)/.exec(String(req.headers.cookie || ""))?.[1] || "";
  const volta = (msg: string) => res.redirect(`/r/painel#conta?google=${encodeURIComponent(msg)}`);
  res.clearCookie("tc_g", { path: "/r/google" });
  if (!contaId || !/^[a-f0-9]{24}$/.test(contaId) || !marca || !cookie || hashChave(decodeURIComponent(cookie)) !== marca) return volta("O link expirou. Clique em Conectar de novo.");
  if (req.query.error) return volta("Conexão cancelada.");
  try {
    const refresh = await trocarCodigo(String(req.query.code || ""), `${baseUrl(req)}/r/google/retorno`);
    const conta: any = await ContaModel.findById(contaId).lean();
    const limite = recursosDe(conta).contasAnuncio;
    const clientes = await listarClientes(refresh).catch(() => [] as string[]);
    await ContaModel.updateOne({ _id: contaId }, { $set: { "google.refreshToken": refresh, "google.customerIds": clientes.slice(0, limite), "google.ultimoErro": "" } });
    volta(clientes.length ? "ok" : "Conectado, mas nenhuma conta de anúncios foi encontrada.");
  } catch (err: any) {
    volta(err.message);
  }
});

r.get("/api/google/clientes", autenticar, exigirRecurso("google"), async (_req, res) => {
  const refresh = res.locals.conta?.google?.refreshToken;
  if (!refresh) return res.status(400).json({ error: "Conecte o Google primeiro." });
  try {
    res.json({ clientes: await listarClientes(refresh) });
  } catch (err: any) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Rastreio de WhatsApp ----------

const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const codigoNovo = () => "TC" + Array.from(crypto.randomBytes(4), (b) => LETRAS[b % LETRAS.length]).join("");
const limpa = (v: any, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

// Link do anúncio → registra a origem e abre o WhatsApp com o código na mensagem.
// /r/w/<chave>?tel=5511999998888&msg=Quero%20saber%20mais&utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}...
r.get("/w/:chave", async (req, res) => {
  const tel = normalizarTelefone(String(req.query.tel || ""));
  if (!tel) return res.status(400).send("Número de WhatsApp inválido no link.");
  const chave = req.params.chave.toLowerCase();
  let contaId: string | null = null;
  if (chave !== "dono") {
    const conta = await contaDaChave(chave);
    if (!conta || conta.status === "cancelada" || !recursosDe(conta).whatsapp) return res.redirect(`https://wa.me/${tel}`);
    contaId = String(conta._id);
  }
  const msg = limpa(req.query.msg, 300) || "Olá! Vim pelo anúncio e quero saber mais.";
  let codigo = codigoNovo();
  for (let i = 0; i < 3 && (await VisitaModel.exists({ contaId, codigo })); i++) codigo = codigoNovo();
  const set: Record<string, any> = { canal: "whatsapp", codigo, ip: ipDe(req), userAgent: limpa(req.get("user-agent")), primeiraPagina: limpa(req.originalUrl, 1000), referrer: limpa(req.get("referer"), 1000) };
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "gclid", "ttclid"]) {
    const v = limpa(req.query[k]);
    if (v) set[k] = v;
  }
  if (set.fbclid) set.fbc = `fb.1.${Date.now()}.${set.fbclid}`;
  await VisitaModel.create({ contaId, vid: "w" + crypto.randomBytes(8).toString("hex"), paginas: 1, ...set }).catch(() => undefined);
  res.set("Cache-Control", "no-store").redirect(`https://wa.me/${tel}?text=${encodeURIComponent(`${msg} (${codigo})`)}`);
});

// Link de checkout enviado na conversa: leva a origem do código para o pedido (sck).
r.get("/c/:chave/:codigo", async (req, res) => {
  const destino = String(req.query.u || "");
  let url: URL;
  try {
    url = new URL(destino);
    if (!/^https?:$/.test(url.protocol)) throw new Error();
  } catch {
    return res.status(400).send("Link de checkout inválido.");
  }
  const chave = req.params.chave.toLowerCase();
  const conta = chave === "dono" ? null : await contaDaChave(chave);
  if (chave !== "dono" && !conta) return res.status(404).send("Link não encontrado.");
  const visita: any = await VisitaModel.findOne({ contaId: conta ? String(conta._id) : null, codigo: req.params.codigo.toUpperCase() }).lean();
  if (visita) {
    url.searchParams.set("sck", visita.vid);
    url.searchParams.set("src", visita.vid);
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]) if (visita[k] && !url.searchParams.get(k)) url.searchParams.set(k, visita[k]);
  }
  res.set("Cache-Control", "no-store").redirect(url.toString());
});

r.get("/api/whatsapp", autenticar, exigirAtiva, exigirRecurso("whatsapp"), async (req, res) => {
  const contaId = contaIdDe(res);
  const de = dataValida(req.query.de) ? String(req.query.de) : diaLocal(-6);
  const ate = dataValida(req.query.ate) ? String(req.query.ate) : diaLocal(0);
  const inicio = new Date(`${de}T00:00:00-03:00`);
  const fim = new Date(new Date(`${ate}T00:00:00-03:00`).getTime() + 86_400_000);
  const conversas: any[] = await VisitaModel.find({ contaId, canal: "whatsapp", createdAt: { $gte: inicio, $lt: fim } }).sort({ createdAt: -1 }).limit(2000).lean();
  const vids = conversas.map((c) => c.vid);
  const vendas: any[] = vids.length ? await PedidoModel.find({ contaId, sck: { $in: vids } }).lean() : [];
  const manuais: any[] = await PedidoModel.find({ contaId, canal: "whatsapp", criadoEm: { $gte: inicio, $lt: fim } }).lean();
  const todas = [...new Map([...vendas, ...manuais].map((p) => [String(p._id), p])).values()];
  const aprovadas = todas.filter((p) => p.status === "aprovado");
  const porCampanha = new Map<string, { campanha: string; conversas: number; vendas: number; faturamento: number }>();
  for (const c of conversas) {
    const k = destrinchar(c).campanhaNome || c.utm_campaign || "Sem campanha";
    if (!porCampanha.has(k)) porCampanha.set(k, { campanha: k, conversas: 0, vendas: 0, faturamento: 0 });
    porCampanha.get(k)!.conversas++;
  }
  for (const p of aprovadas) {
    const k = p.campanhaNome || p.utm_campaign || "Sem campanha";
    if (!porCampanha.has(k)) porCampanha.set(k, { campanha: k, conversas: 0, vendas: 0, faturamento: 0 });
    porCampanha.get(k)!.vendas++;
    porCampanha.get(k)!.faturamento += p.valor || 0;
  }
  const vendeu = new Set(aprovadas.map((p) => p.sck).filter(Boolean));
  res.json({
    chave: res.locals.conta?.chave || "dono",
    conversas: conversas.length,
    vendas: aprovadas.length,
    faturamento: Math.round(aprovadas.reduce((a, p) => a + (p.valor || 0), 0) * 100) / 100,
    conversao: conversas.length ? aprovadas.length / conversas.length : null,
    porCampanha: [...porCampanha.values()].sort((a, b) => b.conversas - a.conversas),
    recentes: conversas.slice(0, 30).map((c) => ({ codigo: c.codigo, quando: c.createdAt, campanha: destrinchar(c).campanhaNome || c.utm_campaign || "", anuncio: destrinchar(c).anuncioNome || c.utm_content || "", vendeu: vendeu.has(c.vid) })),
  });
});

// Venda fechada na conversa e paga fora de uma plataforma integrada (Pix direto, link avulso).
r.post("/api/whatsapp/venda", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("whatsapp"), json, async (req, res) => {
  const contaId = contaIdDe(res);
  const codigo = String(req.body?.codigo || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const bruto = String(req.body?.valor ?? "").trim();
  const valor = numeroBR(bruto);
  if (!Number.isFinite(valor) || valor <= 0 || valor > 1e6) return res.status(400).json({ error: "Valor inválido." });
  const visita: any = codigo ? await VisitaModel.findOne({ contaId, codigo }).lean() : null;
  if (codigo && !visita) return res.status(404).json({ error: `Código ${codigo} não encontrado.` });
  const origem: any = visita ? { utm_source: visita.utm_source, utm_medium: visita.utm_medium, utm_campaign: visita.utm_campaign, utm_content: visita.utm_content, utm_term: visita.utm_term, sck: visita.vid, fbc: visita.fbc } : {};
  const agora = new Date();
  const pedido = await PedidoModel.create({
    contaId,
    pedidoId: `whatsapp:${crypto.randomBytes(6).toString("hex")}`,
    plataforma: "whatsapp",
    canal: "whatsapp",
    status: "aprovado",
    statusOriginal: "manual",
    metodo: ["pix", "credit_card", "boleto"].includes(req.body?.metodo) ? req.body.metodo : "pix",
    valor,
    produto: String(req.body?.produto || "Venda pelo WhatsApp").slice(0, 200),
    criadoEm: agora,
    pagoEm: agora,
    ...origem,
    ...destrinchar(origem),
  });
  res.json({ ok: true, id: String(pedido._id), campanha: pedido.campanhaNome || pedido.utm_campaign || null });
});

// ---------- Chave da API / MCP ----------

r.post("/api/mcp/chave", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("mcp"), async (_req, res) => {
  if (!res.locals.conta) return res.status(400).json({ error: "O dono usa o JARVIS_API_TOKEN como chave." });
  const chave = "tc_" + crypto.randomBytes(24).toString("base64url");
  await ContaModel.updateOne({ _id: res.locals.conta._id }, { $set: { mcpHash: hashChave(chave), mcpFinal: chave.slice(-4) } });
  res.json({ chave, url: `${baseUrl(_req)}/r/mcp` });
});

r.delete("/api/mcp/chave", autenticar, exigirEdicao, async (_req, res) => {
  if (res.locals.conta) await ContaModel.updateOne({ _id: res.locals.conta._id }, { $set: { mcpHash: "", mcpFinal: "" } });
  res.json({ ok: true });
});

// ---------- Equipe ----------

r.post("/api/equipe", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("membros"), json, async (req, res) => {
  const principal = res.locals.principal;
  if (!principal) return res.status(400).json({ error: "Só para contas de cliente." });
  const email = String(req.body?.email || "").toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: "E-mail inválido." });
  const doc: any = await ContaModel.findById(principal._id);
  if (doc.membros.length >= recursosDe(principal).membros) return res.status(400).json({ error: `Seu plano permite ${recursosDe(principal).membros} pessoa(s) na equipe.` });
  if (doc.email === email || doc.membros.some((m: any) => m.email === email)) return res.status(409).json({ error: "Essa pessoa já está na conta." });
  if (await ContaModel.exists({ $or: [{ email }, { "membros.email": email }] })) return res.status(409).json({ error: "Esse e-mail já tem acesso a outra conta Trackcash." });
  doc.membros.push({ email, nome: String(req.body?.nome || "").slice(0, 120), papel: req.body?.papel === "admin" ? "admin" : "leitura" });
  await doc.save();
  const salvo = doc.toObject();
  const membro = salvo.membros[salvo.membros.length - 1];
  const link = linkConvite(baseUrl(req), await gerarConviteMembro(salvo._id, membro._id));
  enviarEmail(email, "Convite para o Trackcash", `Você foi convidado para ver o painel do Trackcash${principal.nome ? ` de ${principal.nome}` : ""}.\n\nCrie sua senha por este link (vale 7 dias):\n${link}`).catch((err) =>
    console.warn(`⚠️ Convite de equipe não enviado (${err.message}).`)
  );
  res.json({ ok: true, id: String(membro._id), link });
});

r.delete("/api/equipe/:id", autenticar, exigirEdicao, async (req, res) => {
  const principal = res.locals.principal;
  if (!principal) return res.status(400).json({ error: "Só para contas de cliente." });
  if (res.locals.membro && String(res.locals.membro._id) === req.params.id) return res.status(400).json({ error: "Você não pode remover a si mesmo." });
  const doc: any = await ContaModel.findById(principal._id);
  const antes = doc.membros.length;
  doc.membros = doc.membros.filter((m: any) => String(m._id) !== req.params.id);
  if (doc.membros.length === antes) return res.status(404).json({ error: "Pessoa não encontrada." });
  await doc.save();
  res.json({ ok: true });
});

// ---------- Projetos (plano Escala) ----------

r.post("/api/projetos", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("projetos"), json, async (req, res) => {
  const principal = res.locals.principal;
  if (!principal) return res.status(400).json({ error: "Só para contas de cliente." });
  const total = await ContaModel.countDocuments({ donoId: String(principal._id) });
  if (total >= recursosDe(principal).projetos) return res.status(400).json({ error: `Seu plano permite ${recursosDe(principal).projetos} projetos.` });
  const nome = String(req.body?.nome || "").trim().slice(0, 80);
  if (!nome) return res.status(400).json({ error: "Dê um nome ao projeto." });
  const p = await ContaModel.create({ donoId: String(principal._id), nomeProjeto: nome, plano: principal.plano as Plano, status: principal.status, chave: novaChave() });
  res.json({ ok: true, projeto: { id: String(p._id), nome } });
});

// ---------- Relatório para cliente (link só leitura, plano Escala) ----------

r.post("/api/relatorio/link", autenticar, exigirAtiva, exigirEdicao, exigirRecurso("relatorioCliente"), async (req, res) => {
  if (!res.locals.conta) return res.status(400).json({ error: "O relatório para cliente é das contas de cliente." });
  const token = crypto.randomBytes(18).toString("base64url");
  await ContaModel.updateOne({ _id: res.locals.conta._id }, { $set: { relatorioHash: hashChave(token) } });
  res.json({ link: `${baseUrl(req)}/r/painel#relatorio=${token}` });
});

r.delete("/api/relatorio/link", autenticar, exigirEdicao, async (_req, res) => {
  if (res.locals.conta) await ContaModel.updateOne({ _id: res.locals.conta._id }, { $set: { relatorioHash: "" } });
  res.json({ ok: true });
});

r.get("/api/publico/resumo", async (req, res) => {
  const token = String(req.query.t || "");
  const de = String(req.query.de || "");
  const ate = String(req.query.ate || "");
  if (token.length < 20 || !dataValida(de) || !dataValida(ate) || de > ate) return res.status(400).json({ error: "Link inválido." });
  if ((Date.parse(ate) - Date.parse(de)) / 86_400_000 > 92) return res.status(400).json({ error: "Escolha um período de até 90 dias." });
  const conta: any = await ContaModel.findOne({ relatorioHash: hashChave(token) }).lean();
  if (!conta || conta.status !== "ativa" || !RECURSOS[(conta.plano as Plano) || "essencial"]?.relatorioCliente) return res.status(404).json({ error: "Este relatório não está mais disponível." });
  const nivel = (["campanha", "conjunto", "anuncio"].includes(String(req.query.nivel)) ? req.query.nivel : "campanha") as Nivel;
  const d: any = await resumo(de, ate, nivel, String(conta._id), custosDe(conta));
  // Só números: sem dados de compradores.
  res.set("Cache-Control", "no-store").json({
    publico: true,
    nome: conta.nomeProjeto || conta.nome || "Relatório",
    periodo: d.periodo, resumo: d.resumo, diario: d.diario, tabela: d.tabela, porMetodo: d.porMetodo, porFonte: d.porFonte, porProduto: d.porProduto,
    porPlataforma: d.porPlataforma, porHora: d.porHora, porLocal: d.porLocal, funil: d.funil, semOrigem: d.semOrigem, ultimas: [],
    metaConfigurada: true, plano: conta.plano, recursos: { ...RECURSOS[conta.plano as Plano], ia: false, regras: false },
  });
});

// ---------- MCP (ChatGPT/Claude do cliente lendo os próprios dados) ----------

r.post("/mcp", json, tratarMcp);
r.get("/mcp", (_req, res) => res.status(405).set("Allow", "POST").json({ error: "Use POST (MCP Streamable HTTP)." }));

export default r;
