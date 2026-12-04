import path from "path";
import express, { Router, Request, Response, NextFunction } from "express";
import { config } from "../jarvis/config";
import { VisitaModel } from "./models";
import { gerarScript } from "./script";
import { resumo, Nivel } from "./metricas";
import { metaConfigurada, sincronizarCliente, sincronizarGastos } from "./meta-gastos";
import { enviarEmail } from "../jarvis/integrations/email";
import { PLATAFORMAS } from "../jarvis/plataformas";
import {
  Conta,
  ContaModel,
  contaDaChave,
  contaDaSessao,
  contaDoConvite,
  contaPublica,
  criarSessao,
  esquecerChave,
  gerarConvite,
  hashSenha,
  linkConvite,
  novaChave,
  PLANOS,
  recursosDe,
  senhaConfere,
  senhaFraca,
  STATUS_CONTA,
} from "./contas";

const routes = Router();

function baseUrl(req: Request) {
  if (process.env.RASTREIO_URL_PUBLICA) return process.env.RASTREIO_URL_PUBLICA.replace(/\/$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol).split(",")[0];
  return `${proto}://${req.get("host")}`;
}

function ipDe(req: Request) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

const str = (v: any, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

// ---------- Público: script e coleta ----------

routes.get("/t.js", (req, res) => {
  const chave = String(req.query.c || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 40);
  res.type("application/javascript").set("Cache-Control", "public, max-age=300").send(gerarScript(baseUrl(req), chave));
});

routes.options("/evento", (_req, res) => {
  res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" }).sendStatus(204);
});

routes.post("/evento", express.text({ type: "text/plain", limit: "16kb" }), async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  try {
    const d = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const vid = str(d.vid, 40);
    if (!vid || !/^[a-z0-9]{6,40}$/i.test(vid)) return res.sendStatus(204);
    // Script de cliente (?c=chave): grava na conta dele. Conta cancelada ou chave errada: descarta.
    let contaId: string | null = null;
    if (d.c) {
      const conta = await contaDaChave(String(d.c));
      if (!conta || conta.status === "cancelada") return res.sendStatus(204);
      contaId = String(conta._id);
    }

    const set: Record<string, any> = { ultimaPagina: str(d.pagina, 1000), ip: ipDe(req), userAgent: str(req.get("user-agent")) };
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "gclid", "ttclid", "fbc", "fbp"]) {
      const v = str(d[k]);
      if (v) set[k] = v;
    }
    await VisitaModel.updateOne(
      { vid, contaId },
      {
        $set: set,
        $setOnInsert: { primeiraPagina: str(d.pagina, 1000), referrer: str(d.referrer, 1000) },
        $inc: d.tipo === "checkout" ? { cliquesCheckout: 1 } : { paginas: 1 },
      },
      { upsert: true }
    );
  } catch (err) {
    console.error("❌ Rastreio: evento inválido:", (err as Error).message);
  }
  res.sendStatus(204);
});

// Pontos dos continentes para o globo do painel (Natural Earth, domínio público).
routes.get("/terra.json", (_req, res) => {
  res.set("Cache-Control", "public, max-age=86400").sendFile(path.resolve("rastreio/web/terra.json"));
});

// Painel: a página é pública, os dados exigem o token (o mesmo do JARVIS).
routes.get("/painel", (_req, res) => res.sendFile(path.resolve("rastreio/web/painel.html")));

// ---------- Login dos clientes ----------

// Limite simples de tentativas por IP (memória do processo).
const tentativas = new Map<string, { n: number; ate: number }>();
function bloqueado(req: Request) {
  const ip = ipDe(req);
  const t = tentativas.get(ip);
  if (!t || t.ate < Date.now()) {
    tentativas.set(ip, { n: 1, ate: Date.now() + 15 * 60_000 });
    if (tentativas.size > 10000) tentativas.clear();
    return false;
  }
  t.n += 1;
  return t.n > 20;
}

const sessaoResposta = (conta: Conta) => ({ token: criarSessao(conta), conta: contaPublica(conta) });

routes.post("/api/login", express.json(), async (req, res) => {
  if (bloqueado(req)) return res.status(429).json({ error: "Muitas tentativas. Espere alguns minutos." });
  const email = String(req.body?.email || "").toLowerCase().trim();
  const senha = String(req.body?.senha || "");
  try {
    const conta = email ? await ContaModel.findOne({ email }).lean() : null;
    if (!conta || !senhaConfere(senha, conta.senhaHash)) return res.status(401).json({ error: "E-mail ou senha incorretos." });
    res.json(sessaoResposta(conta));
  } catch (err: any) {
    res.status(503).json({ error: err.message });
  }
});

// Cria/troca a senha com o link do convite (ou do "esqueci a senha").
routes.post("/api/senha", express.json(), async (req, res) => {
  if (bloqueado(req)) return res.status(429).json({ error: "Muitas tentativas. Espere alguns minutos." });
  const fraca = senhaFraca(req.body?.senha);
  if (fraca) return res.status(400).json({ error: fraca });
  const conta: any = await contaDoConvite(String(req.body?.convite || ""));
  if (!conta) return res.status(400).json({ error: "Link expirado ou já usado. Peça um novo em \"Esqueci a senha\"." });
  conta.senhaHash = hashSenha(req.body.senha);
  conta.sessaoVersao = (conta.sessaoVersao || 1) + 1;
  conta.conviteHash = undefined;
  conta.conviteExpira = undefined;
  await conta.save();
  res.json(sessaoResposta(conta.toObject()));
});

routes.post("/api/esqueci", express.json(), async (req, res) => {
  if (bloqueado(req)) return res.status(429).json({ error: "Muitas tentativas. Espere alguns minutos." });
  const email = String(req.body?.email || "").toLowerCase().trim();
  const conta = email ? await ContaModel.findOne({ email }).lean().catch(() => null) : null;
  if (conta && conta.status !== "cancelada") {
    const link = linkConvite(baseUrl(req), await gerarConvite(conta._id, 1));
    enviarEmail(conta.email, "Trackcash: criar nova senha", `Para criar uma nova senha, abra este link (vale 24 horas):\n${link}\n\nSe não foi você, ignore este e-mail.`).catch((err) =>
      console.warn(`⚠️ Trackcash: e-mail de nova senha não foi enviado (${err.message}).`)
    );
  }
  // Mesma resposta exista ou não a conta.
  res.json({ ok: true });
});

// ---------- Protegido ----------

// Dono: header x-jarvis-token. Cliente: Authorization: Bearer <sessão>.
async function autenticar(req: Request, res: Response, next: NextFunction) {
  if (config.apiToken && req.header("x-jarvis-token") === config.apiToken) {
    res.locals.dono = true;
    res.locals.conta = null;
    return next();
  }
  const bearer = String(req.header("authorization") || "").replace(/^Bearer\s+/i, "");
  const conta = bearer ? await contaDaSessao(bearer).catch(() => null) : null;
  if (!conta) return res.status(401).json({ error: "Sessão expirada. Entre de novo." });
  res.locals.dono = false;
  res.locals.conta = conta;
  next();
}

// Assinatura atrasada ou cancelada: o painel fica bloqueado (os dados continuam chegando se atrasada).
function exigirAtiva(_req: Request, res: Response, next: NextFunction) {
  const conta = res.locals.conta;
  if (conta && conta.status !== "ativa") {
    return res.status(402).json({
      error: conta.status === "atrasada" ? "Pagamento da assinatura pendente." : "Assinatura cancelada.",
      status: conta.status,
    });
  }
  next();
}

function soDono(_req: Request, res: Response, next: NextFunction) {
  if (!res.locals.dono) return res.status(403).json({ error: "Só o dono do servidor." });
  next();
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;

routes.get("/api/resumo", autenticar, exigirAtiva, async (req, res) => {
  const de = String(req.query.de || "");
  const ate = String(req.query.ate || "");
  const nivel = (["campanha", "conjunto", "anuncio"].includes(String(req.query.nivel)) ? req.query.nivel : "campanha") as Nivel;
  if (!DATA.test(de) || !DATA.test(ate) || de > ate) return res.status(400).json({ error: "Use ?de=AAAA-MM-DD&ate=AAAA-MM-DD" });
  const conta = res.locals.conta;
  const recursos = recursosDe(conta);
  try {
    const dados: any = await resumo(de, ate, nivel, conta ? String(conta._id) : null);
    // Plano Essencial: sem globo (vendas por local) e sem funil.
    if (!recursos.globo) dados.porLocal = [];
    if (!recursos.funil) dados.funil = null;
    res.json({ ...dados, metaConfigurada: metaConfigurada(conta), plano: conta ? conta.plano : "dono", recursos });
  } catch (err: any) {
    console.error("❌ Rastreio: resumo:", err);
    res.status(500).json({ error: err.message });
  }
});

routes.post("/api/sincronizar", autenticar, exigirAtiva, express.json(), async (req, res) => {
  const de = String(req.body?.de || req.query.de || "");
  const ate = String(req.body?.ate || req.query.ate || "");
  if (!DATA.test(de) || !DATA.test(ate) || de > ate) return res.status(400).json({ error: "Informe de/ate no formato AAAA-MM-DD" });
  const conta = res.locals.conta;
  if (!metaConfigurada(conta)) {
    return res.status(400).json({ error: conta ? "Salve o token da Meta e a conta de anúncios em Minha conta." : "Configure META_ACCESS_TOKEN e META_AD_ACCOUNT_ID." });
  }
  try {
    res.json({ ok: true, linhas: conta ? await sincronizarCliente(conta, de, ate) : await sincronizarGastos(de, ate) });
  } catch (err: any) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Minha conta ----------

routes.get("/api/conta", autenticar, (_req, res) => {
  if (res.locals.dono) return res.json({ dono: true, recursos: recursosDe(null) });
  res.json({ dono: false, conta: contaPublica(res.locals.conta) });
});

const limpo = (v: any, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);

routes.put("/api/conta", autenticar, express.json(), async (req, res) => {
  const conta = res.locals.conta;
  if (!conta) return res.status(400).json({ error: "O dono configura pelas variáveis do servidor." });
  const b = req.body || {};
  const set: Record<string, any> = {};
  if (limpo(b.nome) !== undefined) set.nome = limpo(b.nome, 120);
  const m = b.meta || {};
  // Campos secretos: vazio ou mascarado (••••) = manter o que já está salvo; "-" = apagar.
  const segredo = (v: any) => {
    const s = limpo(v, 600);
    if (s === undefined || s === "" || s.startsWith("••••")) return undefined;
    return s === "-" ? "" : s;
  };
  if (segredo(m.accessToken) !== undefined) set["meta.accessToken"] = segredo(m.accessToken);
  if (segredo(m.capiToken) !== undefined) set["meta.capiToken"] = segredo(m.capiToken);
  if (m.pixelId !== undefined) {
    const px = String(m.pixelId || "").replace(/\D/g, "");
    set["meta.pixelId"] = px;
  }
  if (m.adAccountIds !== undefined) {
    const ids = [...new Set((Array.isArray(m.adAccountIds) ? m.adAccountIds : String(m.adAccountIds).split(/[\s,;]+/))
      .map((x: any) => String(x).replace(/^act_/i, "").replace(/\D/g, ""))
      .filter(Boolean))];
    const limite = recursosDe(conta).contasAnuncio;
    if (ids.length > limite) {
      return res.status(400).json({ error: `Seu plano permite ${limite} conta${limite > 1 ? "s" : ""} de anúncios. Faça upgrade para o Pro para usar até 5.` });
    }
    set["meta.adAccountIds"] = ids;
  }
  if (b.tokens && typeof b.tokens === "object") {
    for (const p of PLATAFORMAS) {
      const v = segredo(b.tokens[p]);
      if (v !== undefined) set[`tokens.${p}`] = v;
    }
  }
  if (b.senhaNova !== undefined) {
    if (!senhaConfere(String(b.senhaAtual || ""), conta.senhaHash)) return res.status(400).json({ error: "Senha atual incorreta." });
    const fraca = senhaFraca(b.senhaNova);
    if (fraca) return res.status(400).json({ error: fraca });
    set.senhaHash = hashSenha(b.senhaNova);
    set.sessaoVersao = (conta.sessaoVersao || 1) + 1;
  }
  const nova = await ContaModel.findByIdAndUpdate(conta._id, { $set: set }, { new: true }).lean();
  esquecerChave(conta.chave);
  res.json({ ok: true, conta: contaPublica(nova), token: set.sessaoVersao ? criarSessao(nova) : undefined });
});

// ---------- Clientes (só o dono) ----------

routes.get("/api/admin/contas", autenticar, soDono, async (_req, res) => {
  const contas = await ContaModel.find().sort({ createdAt: -1 }).limit(500).lean();
  res.json({
    contas: contas.map((c: any) => ({
      id: String(c._id),
      email: c.email,
      nome: c.nome || "",
      plano: c.plano,
      status: c.status,
      temSenha: Boolean(c.senhaHash),
      testeAte: c.testeAte && new Date(c.testeAte) > new Date() ? c.testeAte : null,
      ultimoEvento: c.ultimoEvento || "",
      ultimoEventoEm: c.ultimoEventoEm || null,
      criadaEm: c.createdAt,
      metaOk: Boolean(c.meta?.accessToken && c.meta?.adAccountIds?.length),
    })),
  });
});

// Cria uma conta na mão (cortesia, teste) e devolve o link para o cliente criar a senha.
routes.post("/api/admin/contas", autenticar, soDono, express.json(), async (req, res) => {
  const email = String(req.body?.email || "").toLowerCase().trim();
  const plano = PLANOS.includes(req.body?.plano) ? req.body.plano : "essencial";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: "E-mail inválido." });
  if (await ContaModel.exists({ email })) return res.status(409).json({ error: "Já existe uma conta com esse e-mail." });
  const conta = await ContaModel.create({ email, nome: limpo(req.body?.nome, 120), plano, status: "ativa", chave: novaChave() });
  res.json({ ok: true, id: String(conta._id), link: linkConvite(baseUrl(req), await gerarConvite(conta._id)) });
});

routes.post("/api/admin/contas/:id/convite", autenticar, soDono, async (req, res) => {
  if (!/^[a-f0-9]{24}$/.test(req.params.id)) return res.status(404).json({ error: "Conta não encontrada." });
  const conta = await ContaModel.findById(req.params.id).lean();
  if (!conta) return res.status(404).json({ error: "Conta não encontrada." });
  res.json({ ok: true, link: linkConvite(baseUrl(req), await gerarConvite(conta._id)) });
});

routes.put("/api/admin/contas/:id", autenticar, soDono, express.json(), async (req, res) => {
  if (!/^[a-f0-9]{24}$/.test(req.params.id)) return res.status(404).json({ error: "Conta não encontrada." });
  const set: Record<string, any> = {};
  if (PLANOS.includes(req.body?.plano)) set.plano = req.body.plano;
  if (STATUS_CONTA.includes(req.body?.status)) set.status = req.body.status;
  const conta = await ContaModel.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
  if (!conta) return res.status(404).json({ error: "Conta não encontrada." });
  esquecerChave(conta.chave);
  res.json({ ok: true });
});

export default routes;
