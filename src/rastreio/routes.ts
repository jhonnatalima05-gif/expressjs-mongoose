import path from "path";
import express, { Router, Request } from "express";
import { VisitaModel } from "./models";
import { gerarScript } from "./script";
import { resumo, custosDe, dataValida, Nivel } from "./metricas";
import { metaConfigurada, sincronizarTudo } from "./meta-gastos";
import { autenticar, baseUrl, comErros, erroFinal, exigirAtiva, ipDe, soDono } from "./auth";
import extras from "./rotas-extra";
import { enviarEmail } from "../jarvis/integrations/email";
import { PLATAFORMAS } from "../jarvis/plataformas";
import {
  Conta,
  ContaModel,
  contaDaChave,
  contaDoConvite,
  membroDoConvite,
  gerarConviteMembro,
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
  sincronizarProjetos,
} from "./contas";

const routes = comErros(Router());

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

// Limite simples de tentativas por IP e por e-mail (memória do processo). O limite por e-mail
// segura quem troca o X-Forwarded-For a cada tentativa para adivinhar a senha (ou lotar a caixa de alguém).
const tentativas = new Map<string, { n: number; ate: number }>();
function conta1(chave: string) {
  const t = tentativas.get(chave);
  if (!t || t.ate < Date.now()) {
    tentativas.set(chave, { n: 1, ate: Date.now() + 15 * 60_000 });
    if (tentativas.size > 10000) tentativas.clear();
    return false;
  }
  t.n += 1;
  return t.n > 20;
}
function bloqueado(req: Request, email?: string) {
  const porIp = conta1(`ip:${ipDe(req)}`);
  const porEmail = email ? conta1(`email:${email}`) : false;
  return porIp || porEmail;
}

const sessaoResposta = (conta: Conta, membro?: any) => ({ token: criarSessao(conta, membro), conta: contaPublica(conta, membro) });

routes.post("/api/login", express.json(), async (req, res) => {
  const email = String(req.body?.email || "").toLowerCase().trim();
  if (bloqueado(req, email)) return res.status(429).json({ error: "Muitas tentativas. Espere alguns minutos." });
  const senha = String(req.body?.senha || "");
  try {
    if (!email) return res.status(401).json({ error: "E-mail ou senha incorretos." });
    const conta = await ContaModel.findOne({ email }).lean();
    if (conta && senhaConfere(senha, conta.senhaHash)) return res.json(sessaoResposta(conta));
    // Membro da equipe de outra conta.
    const deEquipe: any = await ContaModel.findOne({ "membros.email": email }).lean();
    const membro = deEquipe?.membros?.find((m: any) => m.email === email);
    if (membro && senhaConfere(senha, membro.senhaHash)) return res.json(sessaoResposta(deEquipe, membro));
    res.status(401).json({ error: "E-mail ou senha incorretos." });
  } catch (err: any) {
    res.status(503).json({ error: err.message });
  }
});

// Cria/troca a senha com o link do convite (ou do "esqueci a senha").
routes.post("/api/senha", express.json(), async (req, res) => {
  if (bloqueado(req)) return res.status(429).json({ error: "Muitas tentativas. Espere alguns minutos." });
  const fraca = senhaFraca(req.body?.senha);
  if (fraca) return res.status(400).json({ error: fraca });
  const convite = String(req.body?.convite || "");
  const conta: any = await contaDoConvite(convite);
  if (!conta) {
    const m = await membroDoConvite(convite);
    if (!m) return res.status(400).json({ error: "Link expirado ou já usado. Peça um novo em \"Esqueci a senha\"." });
    m.membro.senhaHash = hashSenha(req.body.senha);
    m.membro.sessaoVersao = (m.membro.sessaoVersao || 1) + 1;
    m.membro.conviteHash = undefined;
    m.membro.conviteExpira = undefined;
    await m.conta.save();
    const salva = m.conta.toObject();
    return res.json(sessaoResposta(salva, salva.membros.find((x: any) => String(x._id) === String(m.membro._id))));
  }
  conta.senhaHash = hashSenha(req.body.senha);
  conta.sessaoVersao = (conta.sessaoVersao || 1) + 1;
  conta.conviteHash = undefined;
  conta.conviteExpira = undefined;
  await conta.save();
  res.json(sessaoResposta(conta.toObject()));
});

routes.post("/api/esqueci", express.json(), async (req, res) => {
  const email = String(req.body?.email || "").toLowerCase().trim();
  if (bloqueado(req, email)) return res.status(429).json({ error: "Muitas tentativas. Espere alguns minutos." });
  const conta = email ? await ContaModel.findOne({ email }).lean().catch(() => null) : null;
  const deEquipe: any = !conta && email ? await ContaModel.findOne({ "membros.email": email }).lean().catch(() => null) : null;
  if (deEquipe && deEquipe.status !== "cancelada") {
    const m = deEquipe.membros.find((x: any) => x.email === email);
    const link = linkConvite(baseUrl(req), await gerarConviteMembro(deEquipe._id, m._id, 1));
    enviarEmail(email, "Trackcash: criar nova senha", `Para criar uma nova senha, abra este link (vale 24 horas):\n${link}\n\nSe não foi você, ignore este e-mail.`).catch((err) =>
      console.warn(`⚠️ Trackcash: e-mail de nova senha não foi enviado (${err.message}).`)
    );
  }
  if (conta?.email && conta.status !== "cancelada") {
    const link = linkConvite(baseUrl(req), await gerarConvite(conta._id, 1));
    enviarEmail(conta.email, "Trackcash: criar nova senha", `Para criar uma nova senha, abra este link (vale 24 horas):\n${link}\n\nSe não foi você, ignore este e-mail.`).catch((err) =>
      console.warn(`⚠️ Trackcash: e-mail de nova senha não foi enviado (${err.message}).`)
    );
  }
  // Mesma resposta exista ou não a conta.
  res.json({ ok: true });
});

// ---------- Protegido ----------

routes.get("/api/resumo", autenticar, exigirAtiva, async (req, res) => {
  const de = String(req.query.de || "");
  const ate = String(req.query.ate || "");
  const nivel = (["campanha", "conjunto", "anuncio"].includes(String(req.query.nivel)) ? req.query.nivel : "campanha") as Nivel;
  if (!dataValida(de) || !dataValida(ate) || de > ate) return res.status(400).json({ error: "Use ?de=AAAA-MM-DD&ate=AAAA-MM-DD" });
  const conta = res.locals.conta;
  const recursos = recursosDe(conta);
  try {
    const dados: any = await resumo(de, ate, nivel, conta ? String(conta._id) : null, custosDe(conta));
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
  if (!dataValida(de) || !dataValida(ate) || de > ate) return res.status(400).json({ error: "Informe de/ate no formato AAAA-MM-DD" });
  const conta = res.locals.conta;
  if (de < new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)) return res.status(400).json({ error: "Dá para importar no máximo os últimos 90 dias." });
  try {
    const linhas = await sincronizarTudo(conta, de, ate);
    const atual: any = conta ? await ContaModel.findById(conta._id).lean() : null;
    const erro = atual ? atual.meta?.ultimoErro || atual.google?.ultimoErro || atual.tiktok?.ultimoErro : "";
    if (erro && !linhas) return res.status(502).json({ error: erro });
    if (!linhas && !metaConfigurada(conta) && conta && !atual?.google?.refreshToken && !atual?.tiktok?.accessToken) {
      return res.status(400).json({ error: "Conecte a Meta, o Google ou o TikTok em Minha conta." });
    }
    res.json({ ok: true, linhas });
  } catch (err: any) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Minha conta ----------

routes.get("/api/conta", autenticar, async (_req, res) => {
  if (res.locals.dono) return res.json({ dono: true, recursos: recursosDe(null), custos: custosDe(null) });
  const principal = res.locals.principal;
  const projetos: any[] = await ContaModel.find({ donoId: String(principal._id) }).select("nomeProjeto chave").lean().catch(() => []);
  res.json({
    dono: false,
    // A equipe pertence à assinatura principal, mesmo com um projeto aberto.
    conta: { ...contaPublica(res.locals.conta, res.locals.membro), membros: contaPublica(principal, res.locals.membro).membros },
    principal: { id: String(principal._id), nome: principal.nome || principal.email },
    projetos: projetos.map((p) => ({ id: String(p._id), nome: p.nomeProjeto || "Projeto" })),
  });
});

const limpo = (v: any, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
// Aceita número ou texto no formato brasileiro ("1.234,56") ou com ponto decimal ("1234.56").
const numeroOk = (v: any, min: number, max: number) => {
  const t = typeof v === "number" ? String(v) : String(v ?? "").trim();
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const ids = (v: any, limpar: (x: string) => string) =>
  [...new Set((Array.isArray(v) ? v : String(v ?? "").split(/[\s,;]+/)).map((x: any) => limpar(String(x))).filter(Boolean))] as string[];

routes.put("/api/conta", autenticar, express.json({ limit: "64kb" }), async (req, res) => {
  const conta = res.locals.conta;
  if (!conta) return res.status(400).json({ error: "O dono configura pelas variáveis do servidor." });
  const membro = res.locals.membro;
  const b = req.body || {};
  const set: Record<string, any> = {};
  const unset: Record<string, any> = {};
  const recursos = recursosDe(conta);
  const editaConfig = !membro || membro.papel === "admin";
  const querConfig = ["nome", "meta", "tokens", "custos", "avisos", "google", "tiktok", "nomeProjeto"].some((k) => b[k] !== undefined);
  if (querConfig && !editaConfig) return res.status(403).json({ error: "Seu acesso é só de leitura. Peça ao dono da conta." });

  if (limpo(b.nome) !== undefined && !conta.donoId) set.nome = limpo(b.nome, 120);
  if (limpo(b.nomeProjeto) !== undefined && conta.donoId) set.nomeProjeto = limpo(b.nomeProjeto, 80) || "Projeto";
  // Campos secretos: vazio ou mascarado (••••) = manter o que já está salvo; "-" = apagar.
  const segredo = (v: any) => {
    const s = limpo(v, 600);
    if (s === undefined || s === "" || s.startsWith("••••")) return undefined;
    return s === "-" ? "" : s;
  };
  const m = b.meta || {};
  if (segredo(m.accessToken) !== undefined) set["meta.accessToken"] = segredo(m.accessToken);
  if (segredo(m.capiToken) !== undefined) set["meta.capiToken"] = segredo(m.capiToken);
  if (m.pixelId !== undefined) set["meta.pixelId"] = String(m.pixelId || "").replace(/\D/g, "");
  const limite = recursos.contasAnuncio;
  const limiteMsg = `Seu plano permite ${limite} conta${limite > 1 ? "s" : ""} de anúncios por plataforma.`;
  if (m.adAccountIds !== undefined) {
    const lista = ids(m.adAccountIds, (x) => x.replace(/^act_/i, "").replace(/\D/g, ""));
    if (lista.length > limite) return res.status(400).json({ error: limiteMsg + (limite < 5 ? " Faça upgrade para o Pro para usar até 5." : "") });
    set["meta.adAccountIds"] = lista;
  }
  if (b.tokens && typeof b.tokens === "object") {
    for (const p of PLATAFORMAS) {
      const v = segredo(b.tokens[p]);
      if (v !== undefined) set[`tokens.${p}`] = v;
    }
  }
  const g = b.google || {};
  if (Object.keys(g).length && !recursos.google) return res.status(403).json({ error: "O Google Ads faz parte do plano Pro." });
  if (g.customerIds !== undefined) {
    const lista = ids(g.customerIds, (x) => x.replace(/\D/g, ""));
    if (lista.length > limite) return res.status(400).json({ error: limiteMsg });
    set["google.customerIds"] = lista;
  }
  if (g.conversao !== undefined) set["google.conversao"] = limpo(g.conversao, 120) || "";
  if (g.desconectar) {
    set["google.refreshToken"] = "";
    set["google.customerIds"] = [];
  }
  const t = b.tiktok || {};
  if (Object.keys(t).length && !recursos.tiktok) return res.status(403).json({ error: "O TikTok Ads faz parte do plano Pro." });
  if (segredo(t.accessToken) !== undefined) set["tiktok.accessToken"] = segredo(t.accessToken);
  if (t.advertiserIds !== undefined) {
    const lista = ids(t.advertiserIds, (x) => x.replace(/\D/g, ""));
    if (lista.length > limite) return res.status(400).json({ error: limiteMsg });
    set["tiktok.advertiserIds"] = lista;
  }
  if (t.pixelCode !== undefined) set["tiktok.pixelCode"] = (limpo(t.pixelCode, 60) || "").replace(/[^A-Za-z0-9_-]/g, "");
  const c = b.custos;
  if (c && typeof c === "object") {
    for (const [k, max] of [["impostoPct", 100], ["taxaGatewayPct", 100], ["coproducaoPct", 100], ["custoPorVenda", 100000]] as [string, number][]) {
      if (c[k] === undefined || c[k] === "") continue;
      const n = numeroOk(c[k], 0, max);
      if (n === undefined) return res.status(400).json({ error: `Valor inválido em custos (${k}).` });
      set[`custos.${k}`] = n;
    }
    if (c.produtos !== undefined) {
      if (typeof c.produtos !== "object" || Array.isArray(c.produtos)) return res.status(400).json({ error: "Custos por produto inválidos." });
      const produtos: Record<string, number> = {};
      for (const [nome, v] of Object.entries(c.produtos).slice(0, 200)) {
        const n = numeroOk(v, 0, 100000);
        const chave = String(nome).trim().slice(0, 200).replace(/[.$]/g, "_");
        if (chave && n !== undefined && n > 0) produtos[chave] = n;
      }
      set["custos.produtos"] = produtos;
    }
  }
  const a = b.avisos;
  if (a && typeof a === "object") {
    if (a.telefone !== undefined) {
      const tel = String(a.telefone || "").replace(/\D/g, "");
      if (tel && (tel.length < 10 || tel.length > 13)) return res.status(400).json({ error: "WhatsApp inválido. Use DDD + número." });
      set["avisos.telefone"] = tel && tel.length <= 11 ? "55" + tel : tel;
    }
    for (const k of ["email", "whatsapp", "push", "resumoDiario", "vendaPush", "pixPush"]) if (typeof a[k] === "boolean") set[`avisos.${k}`] = a[k];
    if (a.resumoHora !== undefined) {
      const h = numeroOk(a.resumoHora, 0, 23);
      if (h === undefined) return res.status(400).json({ error: "Hora do resumo inválida (0 a 23)." });
      set["avisos.resumoHora"] = Math.floor(h);
    }
    if (a.cpaMaximo !== undefined) {
      if (a.cpaMaximo === "" || a.cpaMaximo === null) unset["avisos.cpaMaximo"] = "";
      else {
        const n = numeroOk(a.cpaMaximo, 1, 100000);
        if (n === undefined) return res.status(400).json({ error: "CPA máximo inválido." });
        set["avisos.cpaMaximo"] = n;
      }
    }
  }
  let novoToken: string | undefined;
  if (b.senhaNova !== undefined) {
    const fraca = senhaFraca(b.senhaNova);
    if (membro) {
      if (!senhaConfere(String(b.senhaAtual || ""), membro.senhaHash)) return res.status(400).json({ error: "Senha atual incorreta." });
      if (fraca) return res.status(400).json({ error: fraca });
      const doc: any = await ContaModel.findById(res.locals.principal._id);
      const mm = doc.membros.find((x: any) => String(x._id) === String(membro._id));
      mm.senhaHash = hashSenha(b.senhaNova);
      mm.sessaoVersao = (mm.sessaoVersao || 1) + 1;
      await doc.save();
      const salvo = doc.toObject();
      novoToken = criarSessao(salvo, salvo.membros.find((x: any) => String(x._id) === String(membro._id)));
    } else {
      const principal = res.locals.principal;
      if (!senhaConfere(String(b.senhaAtual || ""), principal.senhaHash)) return res.status(400).json({ error: "Senha atual incorreta." });
      if (fraca) return res.status(400).json({ error: fraca });
      await ContaModel.updateOne({ _id: principal._id }, { $set: { senhaHash: hashSenha(b.senhaNova), sessaoVersao: (principal.sessaoVersao || 1) + 1 } });
      novoToken = criarSessao({ ...principal, sessaoVersao: (principal.sessaoVersao || 1) + 1 });
    }
  }
  const upd: Record<string, any> = {};
  if (Object.keys(set).length) upd.$set = set;
  if (Object.keys(unset).length) upd.$unset = unset;
  const nova = Object.keys(upd).length ? await ContaModel.findByIdAndUpdate(conta._id, upd, { new: true }).lean() : await ContaModel.findById(conta._id).lean();
  esquecerChave(conta.chave);
  const visivel = conta.donoId ? { ...nova, plano: conta.plano, status: conta.status } : nova;
  const publica = contaPublica(visivel, membro);
  if (conta.donoId && res.locals.principal) publica.membros = contaPublica(res.locals.principal, membro).membros;
  res.json({ ok: true, conta: publica, token: novoToken });
});

// ---------- Clientes (só o dono) ----------

routes.get("/api/admin/contas", autenticar, soDono, async (_req, res) => {
  const contas = await ContaModel.find({ donoId: { $exists: false } }).sort({ createdAt: -1 }).limit(500).lean();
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
  // Projetos seguem a assinatura principal.
  if (Object.keys(set).length && !conta.donoId) await sincronizarProjetos(conta);
  res.json({ ok: true });
});

routes.use(extras);
routes.use(erroFinal);

export default routes;
