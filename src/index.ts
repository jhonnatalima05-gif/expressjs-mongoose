import path from "path";
import "./lib/db";
import express from "express";
import crypto from "crypto";
import countryRoutes from "./routes/country";
import jarvisRoutes from "./jarvis/routes";
import { SaleModel } from "./jarvis/models";
import { alertar } from "./jarvis/alerts";
import { iniciarAgendador } from "./jarvis/scheduler";
import { iniciarBotTelegram } from "./jarvis/telegram-bot";
import { normalizarTelefone } from "./jarvis/integrations/whatsapp";
import { classificarTransacao, registrarPagamento, registrarPixExpirado, registrarPixPendente } from "./jarvis/recovery";
import rastreioRoutes from "./rastreio/routes";
import { registrarPedido } from "./rastreio/pedidos";
import { iniciarSincronizacaoGastos } from "./rastreio/meta-gastos";
import { migrarIndices } from "./rastreio/models";
import { Conta, ContaModel, contaDaChave, recursosDe } from "./rastreio/contas";
import { destinoPush, enviarPush } from "./rastreio/notificar";
import { enviarCompraTikTok } from "./rastreio/tiktok-ads";
import { enviarConversaoGoogle } from "./rastreio/google-ads";
import { webhookAssinatura } from "./rastreio/assinaturas";
import { erroFinal } from "./rastreio/auth";
import { caktoAutentico, ehCakto, normalizarWebhook, resumoParaLog, VendaNormalizada } from "./jarvis/webhook-vendas";
import { detectarPlataforma, NOMES, Plataforma, PLATAFORMAS, webhookAutentico } from "./jarvis/plataformas";

const app = express();
const port = process.env.PORT || 3333;

// Guarda o corpo bruto para validar a assinatura do webhook do WhatsApp.
app.use(express.json({ verify: (req, _res, buf) => ((req as any).rawBody = buf) }));
app.use(express.raw({ type: "application/vnd.custom-type" }));
app.use(express.text({ type: "text/html" }));
// Monetizze, Braip e o postback antigo da Eduzz mandam formulário (x-www-form-urlencoded).
app.use(express.urlencoded({ extended: true, limit: "1mb", verify: (req, _res, buf) => ((req as any).rawBody = buf) }));

function sha256(value: string) {
  return crypto.createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

function onlyDigits(value: string) {
  return (value || "").replace(/\D/g, "");
}

// Página de vendas do Trackcash (imagens em /site)
app.get("/", (_req, res) => res.sendFile(path.resolve("rastreio/web/site/index.html")));
app.use("/site", express.static(path.resolve("rastreio/web/site"), { maxAge: "1d", index: false }));

app.use("/countries", countryRoutes);
app.use("/jarvis", jarvisRoutes);
app.use("/r", rastreioRoutes); // rastreio de vendas: script, coleta e painel

// Webhook de vendas. Cada plataforma tem o seu endereço (/webhook/hotmart, /webhook/kiwify...);
// o /webhook sem nome reconhece a plataforma pelo formato do corpo.
async function receberWebhook(req: express.Request, res: express.Response) {
  try {
    const body = req.body || {};
    const informada = req.params.plataforma?.toLowerCase().replace(/[^a-z]/g, "") as Plataforma | undefined;
    if (informada && !PLATAFORMAS.includes(informada)) {
      return res.status(404).json({ ok: false, error: "plataforma_desconhecida", aceitas: PLATAFORMAS });
    }
    const plataforma = informada || detectarPlataforma(body);

    // /webhook/:plataforma/:chave = venda de um cliente Trackcash (a chave identifica a conta).
    let conta: Conta | null = null;
    if (req.params.chave) {
      conta = await contaDaChave(req.params.chave.toLowerCase());
      if (!conta) return res.status(404).json({ ok: false, error: "conta_desconhecida" });
      if (conta.status === "cancelada") return res.json({ ok: true, ignorado: "assinatura_cancelada" });
    }
    // Cliente: token que ele salvou em "Minha conta" (sem token, a chave secreta do endereço basta).
    const segredo = conta ? (plataforma ? conta.tokens?.[plataforma] || null : null) : undefined;

    const autentico =
      plataforma === "cakto" || (!plataforma && ehCakto(body))
        ? caktoAutentico((req as any).rawBody, req.headers, body, segredo)
        : plataforma
          ? webhookAutentico(plataforma, { headers: req.headers, query: req.query as any, body, rawBody: (req as any).rawBody }, segredo)
          : true;
    if (!autentico) {
      console.warn(`⚠️ Webhook ${plataforma ? NOMES[plataforma] : ""} com token/assinatura inválido recusado.`);
      return res.status(401).json({ ok: false, error: "invalid_signature" });
    }

    const resultados = [];
    for (const venda of normalizarWebhook(body, plataforma)) {
      resultados.push(conta ? await processarVendaCliente(venda, conta) : await processarVenda(venda));
    }
    const falhouMeta = resultados.some((r: any) => r.meta_error);
    return res.status(falhouMeta ? 500 : 200).json({ ok: !falhouMeta, plataforma: plataforma || "generica", resultados });
  } catch (error: any) {
    console.error("❌ ERRO WEBHOOK:", error);
    return res.status(500).json({
      ok: false,
      error: error?.message || "unknown_error",
    });
  }
}
app.post("/webhook", receberWebhook);
app.post("/webhook/:plataforma", receberWebhook);
app.post("/webhook/:plataforma/:chave", receberWebhook);

// Cobrança das assinaturas do Trackcash (Cakto).
app.post("/assinatura/cakto", webhookAssinatura);

// Notificação no celular a cada venda (e, se o cliente quiser, a cada Pix gerado).
async function pushDaVenda(contaId: string | null, avisos: any, v: VendaNormalizada, rastreio: Awaited<ReturnType<typeof registrarPedido>>, aprovada: boolean) {
  if (!rastreio || rastreio.jaAprovado || avisos?.push === false) return;
  const valor = (v.valorReais || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const metodo = /pix/i.test(v.metodo || "") ? "no Pix" : /boleto|billet/i.test(v.metodo || "") ? "no boleto" : /card|cart/i.test(v.metodo || "") ? "no cartão" : "";
  if (aprovada && avisos?.vendaPush !== false) {
    await enviarPush(contaId, { titulo: `Venda aprovada ${metodo}!`.replace("  ", " "), texto: `Sua comissão: ${valor}${rastreio.campanha ? ` · ${rastreio.campanha}` : ""}`, tag: `venda:${v.orderId}` });
  } else if (!aprovada && avisos?.pixPush && rastreio.novoStatus === "pendente" && rastreio.statusAnterior !== "pendente" && /pix/i.test(v.metodo || "")) {
    await enviarPush(contaId, { titulo: "Pix gerado!", texto: `Valor: ${valor}${v.produto ? ` · ${v.produto}` : ""}`, tag: `pix:${v.orderId}` });
  }
}

// Envia a compra para o TikTok (Events API) e para o Google (conversão pelo gclid), quando configurados.
async function enviarCompraOutras(conta: Conta | null, v: VendaNormalizada, rastreio: Awaited<ReturnType<typeof registrarPedido>>) {
  const visita: any = rastreio?.visita;
  const pedidoId = v.orderId ? v.orderId.split(":").slice(1).join(":") || v.orderId : String(v.pedidoId || "");
  await Promise.all([
    enviarCompraTikTok(conta, {
      pedidoId,
      valor: v.valorReais || 0,
      email: v.cliente.email || undefined,
      telefone: normalizarTelefone(v.cliente.telefone) || undefined,
      ttclid: visita?.ttclid,
      ip: visita?.ip,
      userAgent: visita?.userAgent,
      pagina: visita?.ultimaPagina,
    }).catch((err) => console.warn(`⚠️ TikTok Events API: ${err.message}`)),
    visita?.gclid
      ? enviarConversaoGoogle(conta, { gclid: visita.gclid, valor: v.valorReais || 0, quando: new Date(), pedidoId }).catch((err) => console.warn(`⚠️ Google conversão: ${err.message}`))
      : null,
  ]);
}

// Venda de um cliente Trackcash: rastreio, notificação e, nos planos com envio de compras, Pixel/TikTok/Google.
// (A recuperação de Pix e os alertas do JARVIS são só do dono do servidor.)
async function processarVendaCliente(v: VendaNormalizada, conta: Conta) {
  const contaId = String(conta._id);
  const rastreio = await registrarPedido(v, contaId).catch((err) => {
    console.error(`❌ Rastreio (conta ${contaId}) não registrou o pedido:`, err);
    return null;
  });
  const aprovada = classificarTransacao(v.status.toLowerCase(), v.metodo) === "aprovada";
  pushDaVenda(destinoPush(conta), conta.avisos, v, rastreio, aprovada).catch(() => undefined);
  const recursos = recursosDe(conta);
  if (!aprovada || !recursos.capi || rastreio?.jaAprovado) {
    return { ok: true, registrado: Boolean(rastreio), evento: v.evento };
  }
  enviarCompraOutras(conta, v, rastreio).catch(() => undefined);
  const pixel = conta.meta?.pixelId;
  const tokenCapi = conta.meta?.capiToken || conta.meta?.accessToken;
  if (!pixel || !tokenCapi) return { ok: true, registrado: Boolean(rastreio), evento: v.evento };
  const envio = await enviarCompraMeta(v, rastreio, pixel, tokenCapi).catch((err) => ({ ok: false, json: { error: err.message } }));
  await ContaModel.updateOne(
    { _id: conta._id },
    { $set: { "meta.ultimoErroCapi": envio.ok ? "" : JSON.stringify(envio.json).slice(0, 300) } }
  ).catch(() => undefined);
  // Erro da Meta do cliente não volta como 500: a plataforma reenviaria sem resolver nada.
  return { ok: true, registrado: Boolean(rastreio), sent_to_meta: envio.ok };
}

async function processarVenda(v: VendaNormalizada) {
  console.log("🔥 WEBHOOK RECEBIDO:", JSON.stringify(resumoParaLog(v)));

  // Rastreio: guarda o pedido com a origem (UTMs) para o painel. Nunca derruba o webhook.
  const rastreio = await registrarPedido(v).catch((err) => {
    console.error("❌ Rastreio não conseguiu registrar o pedido:", err);
    return null;
  });

  // As plataformas reenviam o mesmo evento quando a resposta demora: processa uma vez só.
  if (v.pedidoId && (await SaleModel.exists({ pedidoId: v.pedidoId }).catch(() => null))) {
    return { ok: true, duplicado: true, evento: v.evento };
  }

  const tipo = classificarTransacao(v.status.toLowerCase(), v.metodo);
  const aprovada = tipo === "aprovada";
  pushDaVenda(null, { vendaPush: process.env.TRACKCASH_PUSH_VENDA !== "false", pixPush: process.env.TRACKCASH_PUSH_PIX === "true" }, v, rastreio, aprovada).catch(() => undefined);
  if (aprovada && !rastreio?.jaAprovado) enviarCompraOutras(null, v, rastreio).catch(() => undefined);
  const telefone = normalizarTelefone(v.cliente.telefone) || undefined;
  const email = v.cliente.email ? String(v.cliente.email).toLowerCase().trim() : undefined;

  // Registra a transação para o JARVIS e cuida da recuperação de PIX.
  // Falha aqui não pode derrubar o envio para a Meta.
  try {
    await SaleModel.create({
      status: v.status,
      aprovada,
      valor: v.valorReais,
      metodo: v.metodo,
      produto: v.produto,
      clienteEmail: email,
      clienteNome: v.cliente.nome,
      clienteTelefone: telefone,
      plataforma: v.plataforma,
      evento: v.evento,
      pedidoId: v.pedidoId,
      raw: v.raw,
    });
    const cliente = { email, telefone, valor: v.valorReais };
    if (aprovada) await registrarPagamento(cliente);
    if (tipo === "pix_pendente") {
      await registrarPixPendente({ ...cliente, nome: v.cliente.nome, produto: v.produto, pixCodigo: v.pixCodigo, pixLink: v.pixLink });
    }
    if (v.evento === "pix_expirado") await registrarPixExpirado(cliente);
  } catch (err) {
    console.error("❌ JARVIS não conseguiu registrar a venda:", err);
  }

  if (!aprovada) {
    return { ok: true, skipped: true, reason: "status_not_purchase", status: v.status, payment_method: v.metodo };
  }

  const { ok: metaOk, json: metaJson } = await enviarCompraMeta(v, rastreio, process.env.META_PIXEL_ID || "", process.env.META_ACCESS_TOKEN || "");

  if (!metaOk) {
    await alertar({
      chave: "meta-capi-erro",
      nivel: "critico",
      area: "rastreamento",
      titulo: "Evento de compra NÃO chegou na Meta (CAPI)",
      detalhe: JSON.stringify(metaJson).slice(0, 500),
    }).catch(() => undefined);
    return { ok: false, meta_error: metaJson };
  }
  return { ok: true, sent_to_meta: true, meta: metaJson };
}

// Evento de compra para a Meta (API de Conversões).
async function enviarCompraMeta(
  v: VendaNormalizada,
  rastreio: Awaited<ReturnType<typeof registrarPedido>>,
  pixelId: string,
  token: string
) {
  const telefone = normalizarTelefone(v.cliente.telefone) || undefined;
  const email = v.cliente.email ? String(v.cliente.email).toLowerCase().trim() : undefined;
  const nome = String(v.cliente.nome || "").trim();
  const payload = {
    data: [
      {
        event_name: "Purchase",
        event_time: Math.floor(Date.now() / 1000),
        // Id do pedido no gateway (sem o prefixo da plataforma): evita compra contada duas vezes.
        event_id: v.orderId ? v.orderId.split(":").slice(1).join(":") : v.pedidoId?.split(":")[0],
        action_source: "website",
        user_data: {
          em: email ? [sha256(email)] : undefined,
          ph: telefone ? [sha256(onlyDigits(telefone))] : undefined,
          fn: nome ? [sha256(nome.split(" ")[0])] : undefined,
          ln: nome.includes(" ") ? [sha256(nome.split(" ").slice(1).join(" "))] : undefined,
          ct: v.cliente.cidade ? [sha256(v.cliente.cidade)] : undefined,
          st: v.cliente.estado ? [sha256(v.cliente.estado)] : undefined,
          country: [sha256("br")],
          // Dados do visitante que melhoram a correspondência do evento com o clique no anúncio.
          fbc: rastreio?.origem.fbc || undefined,
          fbp: rastreio?.origem.fbp || undefined,
          client_ip_address: rastreio?.visita?.ip || undefined,
          client_user_agent: rastreio?.visita?.userAgent || undefined,
        },
        custom_data: {
          currency: "BRL",
          value: v.valorReais,
        },
      },
    ],
  };

  const url = `https://graph.facebook.com/v25.0/${pixelId}/events?access_token=${encodeURIComponent(token)}`;
  const metaResp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const metaJson = await metaResp.json();
  console.log("📤 RESPOSTA META:", JSON.stringify(metaJson));
  return { ok: metaResp.ok, json: metaJson };
}

// JSON inválido ou erro inesperado: resposta curta em JSON, sem o stack trace padrão do Express.
app.use(erroFinal);

app.listen(port, () => {
  console.log(`Example app listening at http://localhost:${port}`);
  migrarIndices().then(iniciarSincronizacaoGastos);
  iniciarAgendador()
    .then(() => (process.env.ANTHROPIC_API_KEY ? iniciarBotTelegram() : undefined))
    .catch((err) => console.error("❌ Falha ao iniciar o JARVIS:", err));
});
