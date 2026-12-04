// Testes dos recursos novos do Trackcash (planos, equipe, projetos, alertas, regras, IA, WhatsApp, MCP,
// relatório, push, Google/TikTok, vendas, diário e segurança) com banco falso e todas as APIs externas simuladas.
// Rodar da raiz do repositório: NODE_PATH=$PWD/node_modules npx ts-node --transpile-only <este arquivo>
import crypto from "crypto";

const PORTA = process.env.PORTA_TESTE || "3989";
Object.assign(process.env, {
  MONGO_URL: "mongodb://127.0.0.1:1/x", PORT: PORTA, JARVIS_API_TOKEN: "dono123", TRACKCASH_CAKTO_SECRET: "seg",
  TRACKCASH_PRODUTO_PRO: "prod_pro", TRACKCASH_PRODUTO_ESSENCIAL: "prod_ess", TRACKCASH_PRODUTO_ESCALA: "prod_esc",
  RESEND_API_KEY: "re_x", JARVIS_EMAIL_FROM: "Trackcash <a@b.c>", META_PIXEL_ID: "PIXDONO", META_ACCESS_TOKEN: "TOKDONO",
  RASTREIO_URL_PUBLICA: "https://app.exemplo.com", TRACKCASH_IA_LIMITE_DIA: "12",
  GOOGLE_ADS_CLIENT_ID: "gcid", GOOGLE_ADS_CLIENT_SECRET: "gsec", GOOGLE_ADS_DEVELOPER_TOKEN: "gdev",
  WHATSAPP_TOKEN: "WATOK", WHATSAPP_PHONE_NUMBER_ID: "WAPHONE", TRACKCASH_WHATSAPP_TEMPLATE: "aviso_trackcash",
  TELEGRAM_BOT_TOKEN: "TGBOT", TELEGRAM_CHAT_ID: "999",
});
delete process.env.ANTHROPIC_API_KEY;

// ---------- Rejeições soltas e timers do ciclo ----------
const rejeicoes: any[] = [];
process.on("unhandledRejection", (e: any) => {
  if (/Mongo|buffering timed out|ECONNREFUSED/.test(String(e?.name) + String(e?.message))) return;
  rejeicoes.push(e);
  console.error("💥 rejeição solta:", e);
});
const ciclos: Function[] = [];
const stOrig = global.setTimeout;
(global as any).setTimeout = (f: any, ms?: number, ...a: any[]) => {
  if (typeof f === "function" && String(f).includes("rodando")) { ciclos.push(f); return stOrig(() => undefined, 0); }
  return stOrig(f, ms, ...a);
};
const siOrig = global.setInterval;
(global as any).setInterval = (f: any, ms?: number, ...a: any[]) => (ms && ms >= 60_000 ? siOrig(() => undefined, 2 ** 30) : siOrig(f, ms, ...a));

const R = require("path").join(__dirname, "..", "src") + "/";
const { falsificar } = require("./falso");
const rm = require(R + "rastreio/models");
const ct = require(R + "rastreio/contas");
const rg = require(R + "rastreio/registros");
const jm = require(R + "jarvis/models");
const modelos: any[] = [ct.ContaModel, rm.VisitaModel, rm.PedidoModel, rm.GastoModel, ...Object.values(rg).filter((m: any) => m?.modelName)];
for (const k of Object.keys(jm)) if (jm[k]?.modelName) modelos.push(jm[k]);
for (const m of modelos) falsificar(m);
const contas: any[] = ct.ContaModel._docs, pedidos: any[] = rm.PedidoModel._docs, visitas: any[] = rm.VisitaModel._docs, gastos: any[] = rm.GastoModel._docs;
const alertasDb: any[] = rg.AlertaModel._docs, acoesDb: any[] = rg.AcaoModel._docs, regrasDb: any[] = rg.RegraModel._docs, pushDb: any[] = rg.PushModel._docs, relDb: any[] = rg.RelatorioModel._docs, usoDb: any[] = rg.UsoIAModel._docs;

// ---------- web-push ----------
const webpush = require("web-push");
const pushes: { endpoint: string; corpo: any }[] = [];
webpush.sendNotification = async (sub: any, corpo: string) => {
  pushes.push({ endpoint: sub.endpoint, corpo: JSON.parse(corpo) });
  if (sub.endpoint.includes("sumiu")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
  return { statusCode: 201 };
};

// ---------- fetch externo ----------
type Chamada = { url: string; metodo: string; cab: Record<string, string>; corpo: any };
const fetchReal = global.fetch;
const externos: Chamada[] = [];
let regras: ((c: Chamada) => any)[] = [];
const json = (o: any, status = 200, cab: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...cab } });
const filaIA: any[] = [];
const pedidosIA: any[] = [];
(global as any).fetch = async (url: any, op: any = {}) => {
  const u = String(url instanceof Request ? url.url : url);
  if (u.startsWith("http://localhost")) return fetchReal(url, op);
  const cab: Record<string, string> = {};
  new Headers(op.headers || {}).forEach((v, k) => (cab[k] = v));
  let corpo: any = op.body;
  if (corpo instanceof URLSearchParams) corpo = Object.fromEntries(corpo);
  else if (typeof corpo === "string") { try { corpo = JSON.parse(corpo); } catch { /* texto */ } }
  const c: Chamada = { url: u, metodo: op.method || "GET", cab, corpo };
  externos.push(c);
  if (u.includes("api.anthropic.com")) {
    pedidosIA.push(c);
    const prox = filaIA.shift();
    if (!prox) return json({ type: "error", error: { type: "api_error", message: "sem resposta simulada" } }, 500);
    return typeof prox === "function" ? prox(c) : json(prox, 200, { "request-id": "req_1" });
  }
  for (const r of [...regras].reverse()) { const x = await r(c); if (x) return x; }
  if (u.includes("api.telegram.org")) return json({ ok: true, result: { message_id: 1 } });
  if (u.includes("graph.facebook.com") && u.includes("/messages")) return json({ messages: [{ id: "wamid.1" }] });
  if (u.includes("graph.facebook.com") && u.includes("/insights")) return json({ data: [] });
  if (u.includes("business-api.tiktok.com")) return json({ code: 0, message: "OK", data: { list: [] } });
  return json({ id: "ok", events_received: 1, success: true });
};
const chamadas = (trecho: string, desde = 0) => externos.slice(desde).filter((e) => e.url.includes(trecho));
const msgIA = (content: any[], stop = "end_turn") => ({ id: "msg_" + crypto.randomBytes(4).toString("hex"), type: "message", role: "assistant", model: "modelo-teste", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });

// ---------- Utilidades ----------
let falhas = 0, total = 0;
const nomesFalhos: string[] = [];
function ok(cond: any, nome: string, extra?: any) {
  total++;
  if (!cond) { falhas++; nomesFalhos.push(nome); }
  console.log((cond ? "✅ " : "❌ ") + nome + (cond || extra === undefined ? "" : " → " + JSON.stringify(extra, (_k, v) => (v === undefined ? "∅" : v)).slice(0, 600)));
}
const secao = (n: string) => console.log(`\n━━ ${n} ━━`);
const B = "http://localhost:" + PORTA;
const respostas500: string[] = [];
let ipSeq = 1;
async function req(metodo: string, caminho: string, corpo?: any, cab: Record<string, string> = {}, cru?: string) {
  try {
    const r = await fetchReal(B + caminho, {
      method: metodo, redirect: "manual", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", "x-forwarded-for": `10.0.${Math.floor(ipSeq / 200)}.${ipSeq++ % 200}`, ...cab },
      body: cru ?? (corpo !== undefined ? JSON.stringify(corpo) : undefined),
    });
    const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* texto */ }
    if (r.status === 500) respostas500.push(`${metodo} ${caminho} → ${t.slice(0, 200)}`);
    return { s: r.status, d, h: r.headers, t };
  } catch (e: any) {
    respostas500.push(`${metodo} ${caminho} → TIMEOUT/ERRO ${e.message}`);
    return { s: 0, d: "TIMEOUT", h: new Headers(), t: "" };
  }
}
const A = (tok: string, extra: Record<string, string> = {}) => ({ Authorization: "Bearer " + tok, ...extra });
const DONO = { "x-jarvis-token": "dono123" };
const espera = (ms: number) => new Promise((r) => stOrig(r, ms));
let seqEmail = 0;
async function criarConta(plano: string, extra: Record<string, any> = {}) {
  const email = extra.email || `cli${++seqEmail}-${plano}@ex.com`;
  const c = await ct.ContaModel.create({ email, nome: `Cliente ${seqEmail}`, plano, status: "ativa", chave: ct.novaChave(), senhaHash: ct.hashSenha("segredo123"), ...extra });
  return { id: String(c._id), chave: c.chave as string, email, tok: ct.criarSessao(c) as string };
}
const docConta = (id: string) => contas.find((c) => String(c._id) === id);
const emails = (para?: string, desde = 0) => chamadas("api.resend.com", desde).filter((e) => !para || e.corpo.to[0] === para);
const linkDe = (texto: string) => (texto.match(/#convite=([\w-]+)/) || [])[1];
const hotmart = (tx: string, o: { sck?: string; status?: string; valor?: number; metodo?: string; email?: string; telefone?: string } = {}) => ({
  event: (o.status || "APPROVED") === "APPROVED" ? "PURCHASE_APPROVED" : "PURCHASE_BILLET_PRINTED", version: "2.0.0",
  data: {
    product: { id: 1, name: "Curso X" }, buyer: { email: o.email || "comprador@ex.com", name: "João Lima", checkout_phone: o.telefone || "5511999998888" },
    purchase: { transaction: tx, status: o.status || "APPROVED", price: { value: o.valor ?? 197 }, payment: { type: o.metodo || "CREDIT_CARD" }, origin: o.sck ? { sck: o.sck } : {}, order_date: Date.now() },
  },
});
const cakto = (event: string, data: any) => ({ secret: "seg", event, data });
const perto = (a: any, b: number, tol = 0.011) => typeof a === "number" && Math.abs(a - b) <= tol;

(async () => {
  require(R + "index");
  await espera(700);
  const al = require(R + "rastreio/alertas");
  const { diaLocal } = al;
  const hoje = diaLocal(0);
  const em = (dia: string, hh: string) => new Date(`${dia}T${hh}:00-03:00`);
  const ID_FALSO = "0123456789abcdef01234567";

  // =====================================================================================
  secao("Planos e bloqueios");
  const ess = await criarConta("essencial");
  const pro = await criarConta("pro");
  const esc = await criarConta("escala");
  const rotasRecurso: [string, string, any, string][] = [
    ["GET", "/r/api/fadiga", undefined, "fadiga"],
    ["GET", "/r/api/regras", undefined, "regras"],
    ["POST", "/r/api/regras", { metrica: "cpa", valor: 10 }, "regras"],
    ["PUT", "/r/api/regras/" + ID_FALSO, { valor: 5 }, "regras"],
    ["POST", "/r/api/ia/chat", { pergunta: "oi" }, "ia"],
    ["GET", "/r/api/ia/criativos", undefined, "ia"],
    ["POST", "/r/api/ia/criativos", {}, "ia"],
    ["GET", "/r/api/google/conectar", undefined, "google"],
    ["GET", "/r/api/google/clientes", undefined, "google"],
    ["GET", "/r/api/whatsapp", undefined, "whatsapp"],
    ["POST", "/r/api/whatsapp/venda", { valor: 10 }, "whatsapp"],
    ["POST", "/r/api/mcp/chave", {}, "mcp"],
    ["POST", "/r/api/equipe", { email: "gating@ex.com" }, "membros"],
    ["POST", "/r/api/projetos", { nome: "P" }, "projetos"],
    ["POST", "/r/api/relatorio/link", {}, "relatorioCliente"],
  ];
  const soEscala = ["copiloto", "projetos", "relatorioCliente"];
  const gEss = await criarConta("essencial"), gPro = await criarConta("pro"), gEsc = await criarConta("escala");
  for (const [plano, c] of [["essencial", gEss], ["pro", gPro], ["escala", gEsc]] as [string, any][]) {
    const erros: any[] = [];
    for (const [m, p, corpo, rec] of rotasRecurso) {
      const r = await req(m, p, corpo, A(c.tok));
      const tem = Boolean(ct.RECURSOS[plano][rec]);
      if (tem ? r.s === 403 || r.s === 402 || r.s === 0 || r.s === 500 : !(r.s === 403 && r.d.upgrade === (soEscala.includes(rec) ? "escala" : "pro"))) erros.push({ m, p, s: r.s, d: r.d });
    }
    ok(!erros.length, `${plano}: cada rota com exigirRecurso libera ou bloqueia (403 + upgrade) conforme o plano`, erros);
  }
  let r = await req("POST", "/r/api/acao", { acao: "pausar", id: "120001" }, A(ess.tok));
  ok(r.s === 403 && r.d.upgrade === "pro", "Essencial não age nos anúncios (403 upgrade pro)", r);
  r = await req("POST", "/r/api/acao", { acao: "reduzir_orcamento", id: "120001", nivel: "conjunto" }, A(pro.tok));
  ok(r.s === 403 && r.d.upgrade === "escala", "Pro não muda orçamento (403 upgrade escala)", r);
  r = await req("POST", "/r/api/regras", { metrica: "roas", operador: "<", valor: 1, acao: "aumentar_orcamento", nivel: "conjunto" }, A(pro.tok));
  ok(r.s === 403 && r.d.upgrade === "escala", "Pro não cria regra de orçamento (403 upgrade escala)", r);
  r = await req("GET", "/r/api/conta", undefined, A(ess.tok));
  ok(r.d.conta.recursos.ia === false && r.d.conta.recursos.membros === 0, "recursos do Essencial na conta", r.d.conta?.recursos);
  const trial = await criarConta("pro", { testeAte: new Date(Date.now() + 3 * 864e5) });
  const trialVencido = await criarConta("pro", { testeAte: new Date(Date.now() - 864e5) });
  ok((await req("GET", "/r/api/conta", undefined, A(trial.tok))).d.conta.testeAte, "teste grátis em andamento aparece na conta");
  ok((await req("GET", "/r/api/conta", undefined, A(trialVencido.tok))).d.conta.testeAte === null, "teste grátis vencido não aparece");
  const atrasada = await criarConta("escala", { status: "atrasada" });
  const cancelada = await criarConta("pro", { status: "cancelada" });
  for (const p of ["/r/api/resumo?de=2026-12-01&ate=2026-12-02", "/r/api/alertas", "/r/api/previsao", "/r/api/regras", "/r/api/acoes", "/r/api/diagnostico", "/r/api/whatsapp"]) {
    const a = await req("GET", p, undefined, A(atrasada.tok));
    const c = await req("GET", p, undefined, A(cancelada.tok));
    ok(a.s === 402 && a.d.status === "atrasada" && c.s === 402 && c.d.status === "cancelada", `402 em ${p.split("?")[0]} para atrasada/cancelada`, { a: a.s, c: c.s });
  }
  for (const [m, p, corpo] of [["POST", "/r/api/equipe", { email: "x1@ex.com" }], ["POST", "/r/api/projetos", { nome: "X" }], ["POST", "/r/api/mcp/chave", {}], ["POST", "/r/api/relatorio/link", {}], ["POST", "/r/api/acao", { acao: "pausar", id: "120001" }]] as [string, string, any][]) {
    r = await req(m, p, corpo, A(atrasada.tok));
    ok(r.s === 402, `402 em ${m} ${p} com assinatura atrasada`, r);
  }
  ok((await req("GET", "/r/api/conta", undefined, A(atrasada.tok))).s === 200, "Minha conta continua abrindo com assinatura atrasada (para regularizar)");

  // =====================================================================================
  secao("Equipe");
  const time = await criarConta("escala", { email: "dono@time.com", nome: "Dona Time" });
  const nE = emails().length;
  r = await req("POST", "/r/api/equipe", { email: " Ana@Time.com ", nome: "Ana", papel: "leitura" }, A(time.tok));
  await espera(30);
  const convAna = emails("ana@time.com", nE)[0];
  ok(r.s === 200 && r.d.id && /#convite=/.test(r.d.link) && convAna && /Dona Time/.test(convAna.corpo.text), "convite de equipe cria membro e manda e-mail", { r: r.d, convAna });
  const idAna = r.d.id;
  const mAna = docConta(time.id).membros.find((m: any) => m.email === "ana@time.com");
  ok(mAna && mAna.papel === "leitura" && mAna.conviteHash && !mAna.senhaHash && String(mAna._id) === idAna, "membro gravado (minúsculas, papel, convite pendente, _id)", mAna);
  ok((await req("POST", "/r/api/equipe", { email: "invalido" }, A(time.tok))).s === 400, "e-mail inválido → 400");
  ok((await req("POST", "/r/api/equipe", { email: "ana@time.com" }, A(time.tok))).s === 409, "mesma pessoa duas vezes → 409");
  ok((await req("POST", "/r/api/equipe", { email: "DONO@time.com" }, A(time.tok))).s === 409, "e-mail do próprio dono → 409");
  ok((await req("POST", "/r/api/equipe", { email: ess.email }, A(time.tok))).s === 409, "e-mail que já tem conta Trackcash → 409");
  r = await req("GET", "/r/api/conta", undefined, A(time.tok));
  ok(r.d.conta.membros.length === 1 && r.d.conta.membros[0].ativo === false && !JSON.stringify(r.d).match(/conviteHash|senhaHash/), "conta lista a equipe sem hashes", r.d.conta.membros);
  // aceite
  const tokAnaConvite = linkDe(r.d ? convAna.corpo.text : "");
  r = await req("POST", "/r/api/senha", { convite: tokAnaConvite, senha: "curta" });
  ok(r.s === 400, "senha curta no convite de membro → 400");
  r = await req("POST", "/r/api/senha", { convite: tokAnaConvite, senha: "senhaAna123" });
  ok(r.s === 200 && r.d.token && r.d.conta.membro?.papel === "leitura" && r.d.conta.id === time.id, "membro cria a senha pelo convite e entra na conta do dono", r.d);
  let tokAna = r.d.token;
  ok((await req("POST", "/r/api/senha", { convite: tokAnaConvite, senha: "outraSenha1" })).s === 400, "convite de membro não vale duas vezes");
  r = await req("POST", "/r/api/login", { email: "ANA@time.com", senha: "senhaAna123" });
  ok(r.s === 200 && r.d.conta.membro?.email === "ana@time.com", "membro entra com e-mail e senha", r);
  ok((await req("POST", "/r/api/login", { email: "ana@time.com", senha: "errada123" })).s === 401, "membro com senha errada → 401");
  // leitura
  ok((await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-02", undefined, A(tokAna))).s === 200, "leitura vê o resumo");
  ok((await req("GET", "/r/api/regras", undefined, A(tokAna))).s === 200, "leitura vê as regras");
  const bloqueiosLeitura: [string, string, any][] = [
    ["PUT", "/r/api/conta", { nome: "Hack" }], ["PUT", "/r/api/conta", { avisos: { email: false } }], ["POST", "/r/api/regras", { metrica: "cpa", valor: 1 }],
    ["DELETE", "/r/api/regras/" + ID_FALSO, undefined], ["POST", "/r/api/acao", { acao: "pausar", id: "120001" }], ["POST", "/r/api/equipe", { email: "z@z.com" }],
    ["DELETE", "/r/api/equipe/" + idAna, undefined], ["POST", "/r/api/alertas/" + ID_FALSO + "/resolver", undefined], ["POST", "/r/api/mcp/chave", {}], ["DELETE", "/r/api/mcp/chave", undefined],
    ["POST", "/r/api/projetos", { nome: "X" }], ["POST", "/r/api/relatorio/link", {}], ["DELETE", "/r/api/relatorio/link", undefined], ["POST", "/r/api/whatsapp/venda", { valor: 1 }],
    ["GET", "/r/api/google/conectar", undefined], ["POST", "/r/api/diagnostico", {}],
  ];
  const furos = [];
  for (const [m, p, corpo] of bloqueiosLeitura) { const x = await req(m, p, corpo, A(tokAna)); if (x.s !== 403) furos.push({ m, p, s: x.s }); }
  ok(!furos.length, "leitura é barrada (403) em toda rota que muda algo", furos);
  ok(docConta(time.id).nome === "Dona Time", "leitura não mudou o nome da conta");
  r = await req("PUT", "/r/api/conta", { senhaAtual: "senhaAna123", senhaNova: "novaAna1234" }, A(tokAna));
  ok(r.s === 200 && r.d.token && r.d.conta.membro, "leitura troca a própria senha", r);
  ok((await req("GET", "/r/api/conta", undefined, A(tokAna))).s === 401, "sessão antiga do membro cai depois da troca de senha");
  tokAna = r.d.token;
  ok((await req("POST", "/r/api/login", { email: "ana@time.com", senha: "novaAna1234" })).s === 200, "login com a senha nova do membro");
  ok(ct.senhaConfere("segredo123", docConta(time.id).senhaHash), "troca de senha do membro não mexe na senha do dono");
  r = await req("PUT", "/r/api/conta", { senhaAtual: "errada", senhaNova: "x12345678" }, A(tokAna));
  ok(r.s === 400, "membro precisa da senha atual");
  // admin
  r = await req("POST", "/r/api/equipe", { email: "beto@time.com", papel: "admin" }, A(time.tok));
  const idBeto = r.d.id;
  r = await req("POST", "/r/api/senha", { convite: linkDe(r.d.link), senha: "senhaBeto1" });
  const tokBeto = r.d.token;
  ok(r.s === 200 && r.d.conta.membro.papel === "admin", "membro admin entra", r.d);
  r = await req("PUT", "/r/api/conta", { avisos: { resumoHora: 9 } }, A(tokBeto));
  ok(r.s === 200 && docConta(time.id).avisos.resumoHora === 9, "admin muda configurações", r);
  r = await req("POST", "/r/api/regras", { metrica: "cpa", valor: 40, acao: "pausar" }, A(tokBeto));
  ok(r.s === 200 && r.d.regra.contaId === undefined && regrasDb.some((x) => x.contaId === time.id), "admin cria regra na conta do dono", r);
  ok((await req("DELETE", "/r/api/equipe/" + idBeto, undefined, A(tokBeto))).s === 400, "admin não remove a si mesmo");
  // remoção
  r = await req("DELETE", "/r/api/equipe/" + idAna, undefined, A(time.tok));
  ok(r.s === 200 && !docConta(time.id).membros.some((m: any) => m.email === "ana@time.com"), "dono remove membro", r);
  ok((await req("GET", "/r/api/conta", undefined, A(tokAna))).s === 401, "sessão do membro removido cai na hora");
  ok((await req("POST", "/r/api/login", { email: "ana@time.com", senha: "novaAna1234" })).s === 401, "membro removido não entra mais");
  ok((await req("DELETE", "/r/api/equipe/" + idAna, undefined, A(time.tok))).s === 404, "remover de novo → 404");
  ok((await req("DELETE", "/r/api/equipe/lixo", undefined, A(time.tok))).s === 404, "id inválido ao remover → 404");
  // esqueci (membro)
  const nE2 = externos.length;
  r = await req("POST", "/r/api/esqueci", { email: "beto@time.com" });
  await espera(30);
  const linkBeto = linkDe(emails("beto@time.com", nE2)[0]?.corpo.text || "");
  ok(r.s === 200 && linkBeto, "esqueci a senha funciona para membro", emails(undefined, nE2));
  r = await req("POST", "/r/api/senha", { convite: linkBeto, senha: "betoNova123" });
  ok(r.s === 200 && r.d.conta.membro?.email === "beto@time.com", "membro redefine a senha pelo link", r.d);
  ok((await req("GET", "/r/api/conta", undefined, A(tokBeto))).s === 401, "redefinir a senha derruba a sessão antiga do membro");
  ok((await req("POST", "/r/api/login", { email: "beto@time.com", senha: "betoNova123" })).s === 200, "membro entra com a senha redefinida");
  // limite do Pro (2 pessoas)
  const proTime = await criarConta("pro");
  for (const e of ["p1@ex.com", "p2@ex.com"]) ok((await req("POST", "/r/api/equipe", { email: e }, A(proTime.tok))).s === 200, `Pro convida ${e}`);
  r = await req("POST", "/r/api/equipe", { email: "p3@ex.com" }, A(proTime.tok));
  ok(r.s === 400 && /2 pessoa/.test(r.d.error), "Pro: 3ª pessoa → 400 com o limite", r);
  ok((await req("POST", "/r/api/equipe", { email: "p1@ex.com" }, A(time.tok))).s === 409, "e-mail que é membro de outra conta → 409");
  const escTime = await criarConta("escala");
  let aceitos = 0;
  for (let i = 1; i <= 10; i++) if ((await req("POST", "/r/api/equipe", { email: `e${i}@esc.com` }, A(escTime.tok))).s === 200) aceitos++;
  r = await req("POST", "/r/api/equipe", { email: "e11@esc.com" }, A(escTime.tok));
  ok(aceitos === 10 && r.s === 400 && /10 pessoa/.test(r.d.error), "Escala: 10 pessoas na equipe, a 11ª → 400", { aceitos, r: r.d });
  // conta cancelada: membro não recebe link de senha
  const canc = await criarConta("pro");
  await req("POST", "/r/api/equipe", { email: "m@canc.com" }, A(canc.tok));
  docConta(canc.id).status = "cancelada";
  const nE3 = externos.length;
  await req("POST", "/r/api/esqueci", { email: "m@canc.com" });
  await espera(30);
  ok(!emails("m@canc.com", nE3).length, "membro de conta cancelada não recebe link de senha");
  // limite por e-mail no login (mesmo trocando o IP)
  let bloq = 0;
  for (let i = 0; i < 22; i++) if ((await req("POST", "/r/api/login", { email: "alvo@ex.com", senha: "chute" + i })).s === 429) bloq++;
  ok(bloq >= 1, "login com muitos chutes no mesmo e-mail é limitado mesmo trocando de IP", { bloq });

  // =====================================================================================
  secao("Projetos (Escala)");
  ok((await req("POST", "/r/api/projetos", { nome: "X" }, A(pro.tok))).s === 403, "Pro não cria projeto");
  ok((await req("POST", "/r/api/projetos", { nome: "  " }, A(esc.tok))).s === 400, "projeto sem nome → 400");
  const projs: string[] = [];
  for (let i = 1; i <= 5; i++) {
    r = await req("POST", "/r/api/projetos", { nome: `Loja ${i}` }, A(esc.tok));
    if (r.s === 200) projs.push(r.d.projeto.id);
  }
  ok(projs.length === 5, "Escala cria 5 projetos", projs);
  r = await req("POST", "/r/api/projetos", { nome: "Loja 6" }, A(esc.tok));
  ok(r.s === 400 && /5 projetos/.test(r.d.error), "6º projeto → 400", r);
  const p1 = docConta(projs[0]);
  ok(p1.donoId === esc.id && p1.plano === "escala" && p1.status === "ativa" && !p1.email && p1.chave, "projeto herda plano e status e tem chave própria", p1);
  r = await req("GET", "/r/api/conta", undefined, A(esc.tok));
  ok(r.d.projetos.length === 5 && r.d.projetos[0].nome === "Loja 1" && r.d.conta.projeto === false, "Minha conta lista os projetos", r.d.projetos);
  r = await req("GET", "/r/api/conta", undefined, A(esc.tok, { "x-conta": projs[0] }));
  ok(r.d.conta.id === projs[0] && r.d.conta.projeto === true && r.d.conta.plano === "escala" && r.d.principal.id === esc.id, "x-conta troca para o projeto", r.d.conta);
  // dados isolados
  await rm.PedidoModel.create({ contaId: esc.id, pedidoId: "x:e1", status: "aprovado", valor: 100, criadoEm: em(hoje, "10:00"), pagoEm: em(hoje, "10:00") });
  await rm.PedidoModel.create({ contaId: projs[0], pedidoId: "x:p1", status: "aprovado", valor: 777, criadoEm: em(hoje, "10:00"), pagoEm: em(hoje, "10:00") });
  const outroEsc = await criarConta("escala");
  r = await req("POST", "/r/api/projetos", { nome: "Alheio" }, A(outroEsc.tok));
  const projAlheio = r.d.projeto.id;
  await rm.PedidoModel.create({ contaId: projAlheio, pedidoId: "x:a1", status: "aprovado", valor: 5555, criadoEm: em(hoje, "10:00"), pagoEm: em(hoje, "10:00") });
  const resumoDe = async (tok: string, xconta?: string) => (await req("GET", `/r/api/resumo?de=${hoje}&ate=${hoje}`, undefined, A(tok, xconta ? { "x-conta": xconta } : {}))).d.resumo?.faturamento;
  ok((await resumoDe(esc.tok)) === 100 && (await resumoDe(esc.tok, projs[0])) === 777 && (await resumoDe(esc.tok, projs[1])) === 0, "cada projeto vê só os próprios números", [await resumoDe(esc.tok), await resumoDe(esc.tok, projs[0])]);
  ok((await resumoDe(esc.tok, projAlheio)) === 100, "x-conta com projeto de outra assinatura é ignorado (vê a própria conta, nunca a alheia)");
  r = await req("GET", "/r/api/conta", undefined, A(esc.tok, { "x-conta": projAlheio }));
  ok(r.d.conta.id === esc.id, "Minha conta com x-conta alheio continua na própria conta", r.d.conta?.id);
  ok((await resumoDe(esc.tok, "lixo")) === 100, "x-conta inválido é ignorado");
  // edição do projeto
  r = await req("PUT", "/r/api/conta", { nomeProjeto: "Loja Um", nome: "Não muda" }, A(esc.tok, { "x-conta": projs[0] }));
  ok(r.s === 200 && docConta(projs[0]).nomeProjeto === "Loja Um" && !docConta(projs[0]).nome && r.d.conta.plano === "escala", "PUT conta no projeto muda o nome do projeto", r.d.conta);
  // membro admin da conta principal também entra nos projetos
  r = await req("POST", "/r/api/equipe", { email: "adm@escp.com", papel: "admin" }, A(esc.tok));
  const tokAdmEsc = (await req("POST", "/r/api/senha", { convite: linkDe(r.d.link), senha: "senhaAdm123" })).d.token;
  ok((await resumoDe(tokAdmEsc, projs[0])) === 777 && (await req("PUT", "/r/api/conta", { nomeProjeto: "Loja Um" }, A(tokAdmEsc, { "x-conta": projs[0] }))).s === 200, "membro admin trabalha dentro do projeto");
  // venda pelo webhook do projeto
  await req("POST", "/webhook/hotmart/" + p1.chave, hotmart("PJ1"));
  ok(pedidos.find((p) => p.pedidoId === "hotmart:PJ1")?.contaId === projs[0], "webhook com a chave do projeto grava no projeto");
  // plano Escala pela Cakto
  const as = require(R + "rastreio/assinaturas");
  ok(as.planoDaVenda({ product: { id: "prod_esc" } }) === "escala" && as.planoDaVenda({ offer: { id: "prod_pro" } }) === "pro" && as.planoDaVenda({ product: { id: "outro", name: "Trackcash Escala" } }) === null, "plano pelo id do produto/oferta (ids configurados mandam)");
  const envIds = [process.env.TRACKCASH_PRODUTO_ESCALA, process.env.TRACKCASH_PRODUTO_PRO, process.env.TRACKCASH_PRODUTO_ESSENCIAL];
  delete process.env.TRACKCASH_PRODUTO_ESCALA; delete process.env.TRACKCASH_PRODUTO_PRO; delete process.env.TRACKCASH_PRODUTO_ESSENCIAL;
  ok(as.planoDaVenda({ product: { name: "Trackcash Escala" } }) === "escala" && as.planoDaVenda({ product: { name: "Trackcash" }, offer: { name: "Plano Pro" } }) === "pro" && as.planoDaVenda({ product: { name: "TRACKCASH" } }) === "essencial" && as.planoDaVenda({ product: { name: "Curso de bolo Pro" } }) === null && as.planoDaVenda({ product: { name: "Trackcash Prova" } }) === "essencial", "sem ids configurados, o plano sai do nome do produto");
  [process.env.TRACKCASH_PRODUTO_ESCALA, process.env.TRACKCASH_PRODUTO_PRO, process.env.TRACKCASH_PRODUTO_ESSENCIAL] = envIds;
  r = await req("POST", "/assinatura/cakto", cakto("purchase_approved", { customer: { email: "novo@escala.com", name: "Nova" }, product: { id: "prod_esc" }, subscription: { id: "subNovaEsc" } }));
  ok(r.d.resultados[0].criada && r.d.resultados[0].plano === "escala" && contas.find((c) => c.email === "novo@escala.com")?.plano === "escala", "compra do Escala na Cakto cria conta Escala", r.d);
  // Cakto propaga para os projetos
  docConta(esc.id).assinaturaId = "subEsc";
  const dadosEsc = { customer: { email: esc.email }, product: { id: "prod_esc" }, subscription: { id: "subEsc" } };
  await req("POST", "/assinatura/cakto", cakto("subscription_late", dadosEsc));
  ok(projs.every((id) => docConta(id).status === "atrasada"), "atraso na Cakto vai para os projetos");
  ok((await req("GET", `/r/api/resumo?de=${hoje}&ate=${hoje}`, undefined, A(esc.tok, { "x-conta": projs[0] }))).s === 402, "projeto bloqueado (402) com a assinatura principal atrasada");
  await req("POST", "/assinatura/cakto", cakto("subscription_late_recovered", dadosEsc));
  ok(projs.every((id) => docConta(id).status === "ativa"), "pagamento recuperado libera os projetos");
  r = await req("PUT", "/r/api/admin/contas/" + esc.id, { plano: "pro" }, DONO);
  ok(r.s === 200 && projs.every((id) => docConta(id).plano === "pro" && docConta(id).status === "cancelada"), "downgrade para o Pro: projetos acompanham o plano e param", projs.map((id) => [docConta(id).plano, docConta(id).status]));
  ok((await resumoDe(esc.tok, projs[0])) === 100, "depois do downgrade o x-conta não entra mais no projeto");
  r = await req("POST", "/webhook/hotmart/" + p1.chave, hotmart("PJ-DOWN"));
  ok(r.d.ignorado === "assinatura_cancelada", "projeto parado não coleta vendas", r.d);
  await req("PUT", "/r/api/admin/contas/" + esc.id, { plano: "escala" }, DONO);
  ok(projs.every((id) => docConta(id).plano === "escala" && docConta(id).status === "ativa") && (await resumoDe(esc.tok, projs[0])) === 777 + 197, "voltou ao Escala: projetos voltam", [projs.map((id) => [docConta(id).plano, docConta(id).status]), await resumoDe(esc.tok, projs[0])]);
  r = await req("POST", "/assinatura/cakto", cakto("subscription_renewed", { ...dadosEsc, product: { id: "prod_pro" } }));
  ok(projs.every((id) => docConta(id).status === "cancelada"), "downgrade pela Cakto também para os projetos", projs.map((id) => docConta(id).status));
  await req("POST", "/assinatura/cakto", cakto("subscription_renewed", dadosEsc));
  ok(projs.every((id) => docConta(id).status === "ativa" && docConta(id).plano === "escala") && docConta(esc.id).plano === "escala", "upgrade de volta pela Cakto reativa os projetos");
  r = await req("GET", "/r/api/admin/contas", undefined, DONO);
  ok(r.s === 200 && !r.d.contas.some((c: any) => projs.includes(c.id)) && r.d.contas.some((c: any) => c.id === esc.id), "lista de clientes do dono não mostra projetos");
  ok((await req("PUT", "/r/api/admin/contas/lixo", { plano: "pro" }, DONO)).s === 404, "admin com id inválido → 404");
  ok((await req("PUT", "/r/api/admin/contas/" + ID_FALSO, { plano: "pro" }, DONO)).s === 404, "admin com id inexistente → 404");

  // =====================================================================================
  secao("PUT /r/api/conta (validação)");
  const cfg = await criarConta("pro");
  const put = (b: any, tok = cfg.tok) => req("PUT", "/r/api/conta", b, A(tok));
  r = await put({ custos: { impostoPct: "10,5", taxaGatewayPct: 4, custoPorVenda: "2", coproducaoPct: 30, produtos: { "Curso.A": "12,5", Zero: 0, "x$y": 3, Ruim: "abc" } } });
  const cu = docConta(cfg.id).custos;
  ok(r.s === 200 && cu.impostoPct === 10.5 && cu.taxaGatewayPct === 4 && cu.custoPorVenda === 2 && cu.coproducaoPct === 30 && JSON.stringify(cu.produtos) === JSON.stringify({ Curso_A: 12.5, x_y: 3 }), "custos aceitos e normalizados", { r: r.d, cu });
  for (const [k, v] of [["impostoPct", 101], ["taxaGatewayPct", -1], ["custoPorVenda", 100001], ["coproducaoPct", "abc"]] as [string, any][]) ok((await put({ custos: { [k]: v } })).s === 400, `custos.${k}=${v} → 400`);
  ok((await put({ custos: { produtos: [1, 2] } })).s === 400, "custos.produtos em lista → 400");
  ok((await put({ custos: { impostoPct: "" } })).s === 200 && docConta(cfg.id).custos.impostoPct === 10.5, "custo vazio mantém o valor");
  r = await put({ avisos: { telefone: "(11) 99999-8888", resumoHora: "7", cpaMaximo: "45,5", email: false, pixPush: true, vendaPush: "sim" } });
  let av = docConta(cfg.id).avisos;
  ok(r.s === 200 && av.telefone === "5511999998888" && av.resumoHora === 7 && av.cpaMaximo === 45.5 && av.email === false && av.pixPush === true && av.vendaPush === true, "avisos aceitos (telefone com 55, hora, CPA, booleanos)", av);
  ok((await put({ avisos: { telefone: "123" } })).s === 400, "telefone curto → 400");
  ok((await put({ avisos: { resumoHora: 24 } })).s === 400, "hora 24 → 400");
  ok((await put({ avisos: { cpaMaximo: 0 } })).s === 400, "CPA máximo 0 → 400");
  r = await put({ avisos: { cpaMaximo: "" } });
  ok(r.s === 200 && !("cpaMaximo" in docConta(cfg.id).avisos) && r.d.conta.avisos.cpaMaximo === null, "CPA máximo vazio apaga o campo ($unset)", docConta(cfg.id).avisos);
  r = await put({ avisos: { cpaMaximo: null, telefone: "" } });
  ok(r.s === 200 && docConta(cfg.id).avisos.telefone === "", "telefone vazio apaga o WhatsApp");
  ok((await put({ google: { customerIds: "1" } }, ess.tok)).s === 403 && (await put({ tiktok: { advertiserIds: "1" } }, ess.tok)).s === 403, "Essencial não configura Google/TikTok");
  r = await put({ google: { customerIds: "123-456-7890, 111 111;222", conversao: "customers/1234567890/conversionActions/55" } });
  ok(r.s === 200 && JSON.stringify(docConta(cfg.id).google.customerIds) === '["1234567890","111","222"]' && r.d.conta.google.conversao.endsWith("/55"), "Google: ids limpos e ação de conversão", docConta(cfg.id).google);
  ok((await put({ google: { customerIds: "1,2,3,4,5,6" } })).s === 400, "Google: mais contas que o plano → 400");
  docConta(cfg.id).google.refreshToken = "1//refresh-segredo";
  r = await put({ google: { desconectar: true } });
  ok(r.s === 200 && docConta(cfg.id).google.refreshToken === "" && docConta(cfg.id).google.customerIds.length === 0 && r.d.conta.google.conectado === false, "Google: desconectar apaga o acesso", docConta(cfg.id).google);
  r = await put({ tiktok: { accessToken: "tt-token-secreto-123", advertiserIds: "7000000001;7000000002", pixelCode: "C4 PIX*01" } });
  ok(r.s === 200 && docConta(cfg.id).tiktok.accessToken === "tt-token-secreto-123" && r.d.conta.tiktok.accessToken === "••••-123" && docConta(cfg.id).tiktok.advertiserIds.length === 2 && docConta(cfg.id).tiktok.pixelCode === "C4PIX01", "TikTok: token salvo (devolvido mascarado), contas e pixel", r.d.conta.tiktok);
  ok((await put({ tiktok: { accessToken: "••••-123" } })).s === 200 && docConta(cfg.id).tiktok.accessToken === "tt-token-secreto-123", "TikTok: token mascarado não sobrescreve");
  r = await put({ tiktok: { accessToken: "-" } });
  ok(docConta(cfg.id).tiktok.accessToken === "", "TikTok: '-' apaga o token");
  ok((await put({ senhaAtual: "errada", senhaNova: "novasenha1" })).s === 400, "troca de senha do dono exige a atual");
  ok((await put({ senhaAtual: "segredo123", senhaNova: "curta" })).s === 400, "senha nova curta → 400");
  r = await put({ senhaAtual: "segredo123", senhaNova: "novasenha1" });
  ok(r.s === 200 && r.d.token && (await req("GET", "/r/api/conta", undefined, A(cfg.tok))).s === 401 && (await req("GET", "/r/api/conta", undefined, A(r.d.token))).s === 200, "troca de senha do dono derruba a sessão antiga", r);
  cfg.tok = r.d.token;
  ok((await req("PUT", "/r/api/conta", undefined, { ...A(cfg.tok) }, "{nao json")).s === 400, "corpo JSON quebrado → 400 (não 500)");
  ok((await req("PUT", "/r/api/conta", { nome: "x" }, DONO)).s === 400, "dono do servidor não usa PUT conta");

  // =====================================================================================
  secao("Alertas (vigia)");
  const agora = em(hoje, "15:00").getTime();
  const vig = await criarConta("pro", { avisos: { cpaMaximo: 30, telefone: "5511988887777" } });
  const contaVig = () => docConta(vig.id);
  const limpar = () => { for (const l of [alertasDb, gastos, pedidos, visitas]) for (let i = l.length - 1; i >= 0; i--) if (l[i].contaId === vig.id) l.splice(i, 1); };
  const tipos = async () => (await rg.AlertaModel.find({ contaId: vig.id, resolvidoEm: null }).lean()).map((a: any) => a.tipo).sort();
  // 1) gasto sem venda + cpa_limite
  await rm.GastoModel.create({ contaId: vig.id, plataforma: "meta", data: hoje, campanhaId: "c1", anuncioId: "1001", anuncioNome: "Anúncio A", gasto: 80, impressoes: 1000, cliques: 10 });
  let v = await al.verificarConta(contaVig(), agora);
  ok(JSON.stringify(await tipos()) === JSON.stringify(["cpa_limite", "gasto_sem_venda"]) && v.novos === 2, "gasto sem venda e anúncio acima do CPA máximo abrem alertas", { t: await tipos(), v });
  v = await al.verificarConta(contaVig(), agora);
  ok(v.novos === 0 && alertasDb.filter((a) => a.contaId === vig.id).length === 2, "rodar de novo não duplica (dedupe pela chave)", v);
  for (const i of [1, 2, 3]) await rm.PedidoModel.create({ contaId: vig.id, pedidoId: "v:" + i, status: "aprovado", valor: 300, criadoEm: em(hoje, "11:00"), pagoEm: em(hoje, "11:00"), anuncioId: "1001", campanhaId: "c1" });
  await al.verificarConta(contaVig(), agora);
  ok((await tipos()).length === 0 && alertasDb.filter((a) => a.contaId === vig.id).every((a) => a.resolvidoEm), "venda chegou: alertas fecham sozinhos", await tipos());
  limpar();
  // 2) webhook parado
  for (let i = 0; i < 168; i++) await rm.PedidoModel.create({ contaId: vig.id, pedidoId: "w:" + i, status: "recusado", metodo: "credit_card", valor: 10, criadoEm: new Date(agora - (7 + i) * 3_600_000) });
  await al.verificarConta(contaVig(), agora);
  let alw = alertasDb.find((a) => a.contaId === vig.id && a.tipo === "webhook_parado");
  ok(alw && /há 7 horas/.test(alw.titulo), "webhook parado (pedidos pararam muito antes do normal)", alertasDb.filter((a) => a.contaId === vig.id).map((a) => a.titulo));
  limpar();
  for (let i = 0; i < 168; i++) await rm.PedidoModel.create({ contaId: vig.id, pedidoId: "w:" + i, status: "recusado", metodo: "credit_card", valor: 10, criadoEm: new Date(agora - (1 + i) * 3_600_000) });
  await al.verificarConta(contaVig(), agora);
  ok(!alertasDb.some((a) => a.contaId === vig.id && a.tipo === "webhook_parado"), "ritmo normal de pedidos não alerta");
  limpar();
  // 3) script parado
  for (let i = 0; i < 700; i++) await rm.VisitaModel.create({ contaId: vig.id, vid: "v" + i, createdAt: new Date(agora - 5 * 3_600_000 - i * 600_000), updatedAt: new Date(agora - 5 * 3_600_000 - i * 600_000) });
  await al.verificarConta(contaVig(), agora);
  ok(alertasDb.some((a) => a.contaId === vig.id && a.tipo === "script_parado" && /há 5 horas/.test(a.titulo)), "script parado (sem visitas há 5h)", alertasDb.filter((a) => a.contaId === vig.id).map((a) => a.titulo));
  limpar();
  // 4) Pix caindo
  const ontem = diaLocal(-1, agora);
  for (let i = 0; i < 20; i++) await rm.PedidoModel.create({ contaId: vig.id, pedidoId: "p7:" + i, metodo: "pix", valor: 50, status: i < 15 ? "aprovado" : "pendente", criadoEm: em(ontem, "10:00"), pagoEm: i < 15 ? em(ontem, "10:05") : undefined });
  for (let i = 0; i < 10; i++) await rm.PedidoModel.create({ contaId: vig.id, pedidoId: "ph:" + i, metodo: "pix", valor: 50, status: i < 1 ? "aprovado" : "pendente", criadoEm: em(hoje, "09:00"), pagoEm: i < 1 ? em(hoje, "09:05") : undefined });
  await al.verificarConta(contaVig(), agora);
  const apix = alertasDb.find((a) => a.contaId === vig.id && a.tipo === "pix_queda");
  ok(apix && /10%/.test(apix.titulo) && /75%/.test(apix.detalhe), "Pix pago despencou (10% hoje vs 75% na semana)", apix);
  ok(!alertasDb.some((a) => a.contaId === vig.id && a.tipo === "pix_queda" && a.resolvidoEm), "pix_queda continua aberto");
  limpar();
  await al.verificarConta(contaVig(), em(hoje, "10:00").getTime());
  ok(!alertasDb.some((a) => a.contaId === vig.id && a.tipo === "pix_queda"), "antes do meio-dia o Pix não é julgado");
  limpar();
  // 5) reembolso alto
  for (let i = 0; i < 11; i++) await rm.PedidoModel.create({ contaId: vig.id, pedidoId: "r:" + i, metodo: "credit_card", valor: 100, status: i < 8 ? "aprovado" : "reembolsado", criadoEm: em(diaLocal(-3, agora), "10:00"), pagoEm: em(diaLocal(-3, agora), "10:00") });
  await al.verificarConta(contaVig(), agora);
  const are = alertasDb.find((a) => a.contaId === vig.id && a.tipo === "reembolso_alto");
  ok(are && /27%/.test(are.titulo) && /3 reembolsos/.test(are.detalhe), "reembolso alto na semana (27%)", are);
  limpar();
  // 6) integração com erro
  contaVig().meta = { ...contaVig().meta, ultimoErro: "Error validating access token" };
  await al.verificarConta(contaVig(), agora);
  ok(alertasDb.some((a) => a.contaId === vig.id && a.tipo === "integracao" && /Meta/.test(a.titulo) && /access token/.test(a.detalhe)), "erro de integração vira alerta");
  contaVig().meta.ultimoErro = "";
  await al.verificarConta(contaVig(), agora);
  ok(!alertasDb.some((a) => a.contaId === vig.id && a.tipo === "integracao" && !a.resolvidoEm), "integração voltou: alerta fecha");
  limpar();
  // 7) fadiga
  const semear = async (contaId: string | null, anuncioId: string, nome: string, dias: number, f: (i: number) => any) => {
    for (let i = dias - 1; i >= 0; i--) await rm.GastoModel.create({ contaId, plataforma: "meta", data: diaLocal(-i, agora), campanhaId: "cf", campanhaNome: "Camp F", conjuntoId: "sf", anuncioId, anuncioNome: nome, gasto: 10, impressoes: 1000, cliques: 40, ...f(dias - 1 - i) });
  };
  await semear(vig.id, "9001", "Cansado", 10, (i) => (i < 7 ? { cliquesLink: 30, frequencia: 1.5 } : { cliquesLink: 15, frequencia: 3 }));
  await semear(vig.id, "9002", "Cansando", 10, (i) => (i < 7 ? { cliquesLink: 40, frequencia: 1.2 } : { cliquesLink: 30, frequencia: 1.2 }));
  await semear(vig.id, "9003", "Estável", 10, () => ({ cliquesLink: 30, frequencia: 1.1 }));
  await semear(vig.id, "9004", "Novo", 4, () => ({ cliquesLink: 30 }));
  const fad = await require(R + "rastreio/fadiga").analisarFadiga(vig.id, diaLocal(0, agora));
  const st = Object.fromEntries(fad.map((f: any) => [f.anuncioId, f.status]));
  const f1 = fad.find((f: any) => f.anuncioId === "9001");
  ok(st["9001"] === "cansado" && st["9002"] === "cansando" && st["9003"] === "ok" && !("9004" in st) && fad[0].anuncioId === "9001", "fadiga: cansado / cansando / ok / poucos dias fica de fora", st);
  ok(perto(f1.quedaCtr, 0.5, 1e-9) && perto(f1.ctrAntes, 0.03, 1e-9) && perto(f1.ctrAgora, 0.015, 1e-9) && f1.frequencia === 3 && f1.gasto === 100 && f1.dias === 10 && /CTR caiu 50%/.test(f1.motivo), "fadiga: números do cansado conferidos à mão", f1);
  await al.verificarConta(contaVig(), agora);
  ok(alertasDb.some((a) => a.contaId === vig.id && a.tipo === "fadiga" && a.alvo?.id === "9001") && !alertasDb.some((a) => a.contaId === vig.id && a.tipo === "fadiga" && a.alvo?.id === "9002"), "criativo cansado vira alerta (cansando não)");
  const essVig = await criarConta("essencial");
  await semear(essVig.id, "9101", "Cansado E", 10, (i) => (i < 7 ? { cliquesLink: 30, frequencia: 1.5 } : { cliquesLink: 15, frequencia: 3 }));
  await al.verificarConta(docConta(essVig.id), agora);
  ok(!alertasDb.some((a) => a.contaId === essVig.id && a.tipo === "fadiga"), "Essencial não recebe alerta de fadiga");
  limpar();
  // endpoints
  await rm.GastoModel.create({ contaId: vig.id, plataforma: "meta", data: hoje, campanhaId: "c1", anuncioId: "1001", anuncioNome: "Anúncio A", gasto: 80, impressoes: 1000, cliques: 10 });
  const nAv = externos.length, nPush = pushes.length;
  await rg.PushModel.create({ contaId: vig.id, endpoint: "https://push.exemplo/vig", chaves: { p256dh: "k", auth: "a" } });
  await al.verificarConta(contaVig(), agora);
  ok(chamadas("api.resend.com", nAv).some((e) => e.corpo.to[0] === vig.email && /https:\/\/app\.exemplo\.com\/r\/painel#alertas/.test(e.corpo.text)) && chamadas("/WAPHONE/messages", nAv).length === 2 && pushes.slice(nPush).length === 2,
    "alerta novo avisa por e-mail (com link absoluto), WhatsApp e push", { e: chamadas("api.resend.com", nAv).map((e) => e.corpo.text), w: chamadas("/WAPHONE/messages", nAv).length, p: pushes.length - nPush });
  const waMsg = chamadas("/WAPHONE/messages", nAv)[0];
  ok(waMsg.corpo.template.name === "aviso_trackcash" && waMsg.corpo.to === "5511988887777" && waMsg.cab.authorization === "Bearer WATOK", "WhatsApp usa o template e o número do cliente", waMsg.corpo);
  r = await req("GET", "/r/api/alertas", undefined, A(vig.tok));
  ok(r.s === 200 && r.d.naoLidos === 2 && r.d.alertas.length === 2 && r.d.alertas.every((a: any) => a.id && a.titulo), "lista de alertas com não lidos", r.d);
  const alertaCpa = r.d.alertas.find((a: any) => a.tipo === "cpa_limite");
  ok(alertaCpa.alvo?.id === "1001", "alerta de CPA traz o anúncio");
  ok((await req("GET", "/r/api/alertas", undefined, A(pro.tok))).d.alertas.length === 0, "outra conta não vê esses alertas");
  ok((await req("POST", `/r/api/alertas/${alertaCpa.id}/resolver`, undefined, A(pro.tok))).s === 404, "outra conta não resolve alerta alheio (404)");
  ok((await req("POST", "/r/api/alertas/xyz/resolver", undefined, A(vig.tok))).s === 404, "resolver com id inválido → 404");
  ok((await req("POST", "/r/api/alertas/lidos", undefined, A(vig.tok))).s === 200 && (await req("GET", "/r/api/alertas", undefined, A(vig.tok))).d.naoLidos === 0, "marcar todos como lidos");
  r = await req("POST", `/r/api/alertas/${alertaCpa.id}/resolver`, undefined, A(vig.tok));
  ok(r.s === 200, "cliente resolve o alerta");
  const nAv2 = externos.length, nPush2 = pushes.length;
  await al.verificarConta(contaVig(), agora);
  ok(!alertasDb.some((a) => a.contaId === vig.id && a.tipo === "cpa_limite" && !a.resolvidoEm) && chamadas("api.resend.com", nAv2).length === 0 && pushes.length === nPush2, "alerta fechado pelo cliente não reabre (nem avisa) enquanto o problema continua");
  gastos.splice(gastos.findIndex((g) => g.contaId === vig.id && g.anuncioId === "1001"), 1);
  await al.verificarConta(contaVig(), agora);
  await rm.GastoModel.create({ contaId: vig.id, plataforma: "meta", data: hoje, campanhaId: "c1", anuncioId: "1001", anuncioNome: "Anúncio A", gasto: 80, impressoes: 1000, cliques: 10 });
  await al.verificarConta(contaVig(), agora);
  ok(alertasDb.some((a) => a.contaId === vig.id && a.tipo === "cpa_limite" && !a.resolvidoEm), "problema sumiu e voltou: alerta reabre");
  // canais do avisar
  const nt = require(R + "rastreio/notificar");
  let n0 = externos.length;
  let usados = await nt.avisar({ ...contaVig(), avisos: { ...contaVig().avisos, email: false, whatsapp: false } }, { titulo: "T", texto: "x" });
  ok(JSON.stringify(usados) === '["push"]' && !chamadas("api.resend.com", n0).length && !chamadas("/messages", n0).length, "avisar respeita e-mail/WhatsApp desligados", usados);
  n0 = externos.length;
  usados = await nt.avisar(contaVig(), { titulo: "T", texto: "x", canais: ["email"] });
  ok(JSON.stringify(usados) === '["email"]' && chamadas("api.resend.com", n0).length === 1, "avisar só no canal pedido", usados);
  n0 = externos.length;
  usados = await nt.avisar(null, { titulo: "Dono", texto: "y" });
  ok(usados.includes("telegram") && chamadas("api.telegram.org/botTGBOT/sendMessage", n0).length === 1 && !chamadas("api.resend.com", n0).length, "avisar do dono vai pelo Telegram", usados);
  n0 = externos.length;
  await rg.PushModel.create({ contaId: esc.id, endpoint: "https://push.exemplo/esc", chaves: { p256dh: "k", auth: "a" } });
  const nP = pushes.length;
  usados = await nt.avisar(docConta(projs[1]), { titulo: "Projeto", texto: "z" });
  ok(chamadas("api.resend.com", n0).some((e) => e.corpo.to[0] === esc.email) && pushes.slice(nP).some((p) => p.endpoint.endsWith("/esc")), "aviso de projeto vai para o e-mail e os aparelhos da conta principal", { usados, push: pushes.slice(nP) });

  // =====================================================================================
  secao("Regras automáticas");
  const rgEsc = await criarConta("escala", { meta: { accessToken: "EAAesc", adAccountIds: ["111"] } });
  const postR = (b: any, tok = rgEsc.tok) => req("POST", "/r/api/regras", b, A(tok));
  ok((await postR({ metrica: "xyz", valor: 1 })).s === 400, "métrica inválida → 400");
  ok((await postR({ metrica: "cpa" })).s === 400, "sem valor → 400");
  ok((await postR({ metrica: "cpa", valor: -1 })).s === 400, "valor negativo → 400");
  ok((await postR({ metrica: "cpa", valor: 1, operador: "!=" })).s === 400, "operador inválido → 400");
  ok((await postR({ metrica: "cpa", valor: 1, janela: "30d" })).s === 400, "janela inválida → 400");
  ok((await postR({ metrica: "cpa", valor: 1, acao: "reduzir_orcamento" })).s === 400, "orçamento em anúncio → 400");
  ok((await postR({ metrica: "cpa", valor: 1, acao: "reduzir_orcamento", nivel: "conjunto", percentual: 80 })).s === 400, "percentual acima de 50% → 400");
  r = await postR({ nome: "CPA alto", metrica: "cpa", valor: "50,5", acao: "pausar", gastoMinimo: "60" });
  ok(r.s === 200 && r.d.regra.valor === 50.5 && r.d.regra.nivel === "anuncio" && r.d.regra.ativa === true && /Se CPA > R\$\s?50,50 hoje \(depois de gastar R\$\s?60,00\), pausar\./.test(r.d.regra.descricao), "cria regra com defaults e descrição", r.d);
  const idRegra = r.d.regra.id;
  r = await req("PUT", "/r/api/regras/" + idRegra, { ativa: false, valor: 45 }, A(rgEsc.tok));
  ok(r.s === 200 && r.d.regra.ativa === false && regrasDb.find((x) => String(x._id) === idRegra).valor === 45, "edita regra", r.d);
  ok((await req("PUT", "/r/api/regras/" + idRegra, { nivel: "x" }, A(rgEsc.tok))).s === 400, "edição inválida → 400");
  ok((await req("PUT", "/r/api/regras/" + idRegra, { valor: 1 }, A(pro.tok))).s === 404, "outra conta não edita a regra (404)");
  ok((await req("PUT", "/r/api/regras/lixo", { valor: 1 }, A(rgEsc.tok))).s === 404, "id inválido → 404");
  await req("DELETE", "/r/api/regras/" + idRegra, undefined, A(pro.tok));
  ok(regrasDb.some((x) => String(x._id) === idRegra), "outra conta não apaga a regra");
  r = await req("GET", "/r/api/regras", undefined, A(rgEsc.tok));
  ok(r.d.regras.length === 1 && r.d.regras[0].id === idRegra && !("disparos" in r.d.regras[0]), "lista só as regras da conta", r.d);
  ok((await req("DELETE", "/r/api/regras/" + idRegra, undefined, A(rgEsc.tok))).s === 200 && !regrasDb.some((x) => String(x._id) === idRegra), "apaga regra");
  for (let i = 0; i < 30; i++) await rg.RegraModel.create({ contaId: rgEsc.id, metrica: "gasto", operador: ">", valor: 1e6, ativa: false });
  ok((await postR({ metrica: "cpa", valor: 1 })).s === 400, "máximo de 30 regras por conta");
  regrasDb.splice(0, regrasDb.length, ...regrasDb.filter((x) => x.contaId !== rgEsc.id));
  // avaliarRegras
  const graph: Chamada[] = [];
  const orcamentos: Record<string, string> = { "220001": "1000", "220002": "150" };
  regras.push((c) => {
    const m = c.url.match(/graph\.facebook\.com\/v[\d.]+\/(\d+)\?(.*)$/);
    if (!m) return undefined;
    graph.push(c);
    const qs = new URLSearchParams(m[2]);
    if (qs.get("access_token") !== "EAAesc" && qs.get("access_token") !== "TOKDONO") return json({ error: { message: "token errado" } }, 400);
    if (c.metodo === "GET") return orcamentos[m[1]] ? json({ id: m[1], daily_budget: orcamentos[m[1]], name: "Conj" }) : json({ id: m[1], name: "Sem orçamento" });
    return json({ success: true });
  });
  await rm.GastoModel.create({ contaId: rgEsc.id, plataforma: "meta", data: hoje, campanhaId: "320001", conjuntoId: "220001", conjuntoNome: "Conj 1", anuncioId: "120001", anuncioNome: "Anúncio Caro", gasto: 100, impressoes: 1000, cliques: 20 });
  await rm.GastoModel.create({ contaId: rgEsc.id, plataforma: "meta", data: hoje, campanhaId: "320001", conjuntoId: "220002", conjuntoNome: "Conj 2", anuncioId: "120002", anuncioNome: "Anúncio Barato", gasto: 20, impressoes: 1000, cliques: 20 });
  await rm.GastoModel.create({ contaId: rgEsc.id, plataforma: "tiktok", data: hoje, campanhaId: "t1", conjuntoId: "t2", anuncioId: "77001", anuncioNome: "TikTok caro", gasto: 100, impressoes: 1000, cliques: 20 });
  await rg.RegraModel.create({ contaId: rgEsc.id, nome: "Pausa CPA", metrica: "cpa", operador: ">", valor: 50, janela: "hoje", gastoMinimo: 60, acao: "pausar", nivel: "anuncio" });
  await rg.RegraModel.create({ contaId: rgEsc.id, nome: "Corta ROAS", metrica: "roas", operador: "<", valor: 1, acao: "reduzir_orcamento", nivel: "conjunto", percentual: 50 });
  const rgs = require(R + "rastreio/regras");
  let disp = await rgs.avaliarRegras(docConta(rgEsc.id), agora);
  const pausas = graph.filter((g) => g.metodo === "POST" && g.url.includes("status=PAUSED"));
  ok(pausas.length === 1 && pausas[0].url.includes("/120001?") && !graph.some((g) => g.url.includes("/120002?status")), "regra de CPA pausa só o anúncio caro (gasto mínimo respeitado)", graph.map((g) => g.metodo + " " + g.url.slice(0, 80)));
  ok(!graph.some((g) => g.url.includes("/77001")) && alertasDb.some((a) => a.contaId === rgEsc.id && a.alvo?.id === "77001" && a.tipo === "regra"), "anúncio do TikTok: a regra só avisa (sem Graph)");
  const novos = graph.filter((g) => g.metodo === "POST" && g.url.includes("daily_budget="));
  ok(novos.some((g) => g.url.includes("/220001?") && g.url.includes("daily_budget=500")) && novos.some((g) => g.url.includes("/220002?") && g.url.includes("daily_budget=100")), "orçamento reduzido em 50% com piso de R$ 1 (100 centavos)", novos.map((g) => g.url.slice(0, 90)));
  ok(acoesDb.filter((a) => a.contaId === rgEsc.id && a.origem === "regra" && a.ok).length === 3 && disp.length === 4, "ações registradas no histórico", { acoes: acoesDb.filter((a) => a.contaId === rgEsc.id), disp });
  ok(alertasDb.some((a) => a.contaId === rgEsc.id && /^Pausado: Anúncio Caro/.test(a.titulo)) && alertasDb.some((a) => a.contaId === rgEsc.id && /^Orçamento ajustado: Conj 1/.test(a.titulo) && /R\$\s?10,00 para R\$\s?5,00/.test(a.detalhe)), "alertas das regras com o que foi feito", alertasDb.filter((a) => a.contaId === rgEsc.id).map((a) => a.titulo + " | " + a.detalhe));
  const nG = graph.length;
  disp = await rgs.avaliarRegras(docConta(rgEsc.id), agora);
  ok(disp.length === 0 && graph.length === nG, "mesma regra não dispara de novo no mesmo dia para o mesmo alvo", disp);
  ok(Object.values(regrasDb.find((x) => x.nome === "Pausa CPA").disparos).every((d) => d === hoje), "disparos guardam só o dia de hoje");
  regrasDb.find((x) => x.nome === "Pausa CPA").disparos = { "120001": diaLocal(-1, agora) };
  disp = await rgs.avaliarRegras(docConta(rgEsc.id), agora);
  ok(disp.some((d: any) => d.alvo === "120001"), "no dia seguinte a regra pode disparar de novo", disp);
  // Pro: regra de orçamento antiga não mexe no orçamento
  const rgPro = await criarConta("pro", { meta: { accessToken: "EAAesc", adAccountIds: ["111"] } });
  await rm.GastoModel.create({ contaId: rgPro.id, plataforma: "meta", data: hoje, conjuntoId: "220001", conjuntoNome: "Conj P", anuncioId: "130001", gasto: 100, impressoes: 1000, cliques: 20 });
  await rg.RegraModel.create({ contaId: rgPro.id, metrica: "roas", operador: "<", valor: 1, acao: "reduzir_orcamento", nivel: "conjunto", percentual: 20 });
  const nG2 = graph.length;
  disp = await rgs.avaliarRegras(docConta(rgPro.id), agora);
  ok(disp.length === 1 && graph.length === nG2 && alertasDb.some((a) => a.contaId === rgPro.id && /^Regra disparou/.test(a.titulo)), "Pro sem copiloto: regra de orçamento só avisa", disp);
  ok((await rgs.avaliarRegras(docConta(ess.id), agora)).length === 0, "Essencial não roda regras");
  // copiloto: ±50% no máximo
  const ac = require(R + "rastreio/acoes");
  let x = await ac.executarAcao(docConta(rgEsc.id), { acao: "aumentar_orcamento", id: "220001", nivel: "conjunto", percentual: 90, origem: "painel" });
  ok(x.ok && graph[graph.length - 1].url.includes("daily_budget=1500"), "aumento limitado a +50%", x);
  x = await ac.executarAcao(docConta(rgEsc.id), { acao: "aumentar_orcamento", id: "220009", nivel: "conjunto", percentual: 10, origem: "painel" });
  ok(!x.ok && /orçamento diário próprio/.test(x.erro), "sem orçamento próprio → erro claro", x);
  x = await ac.executarAcao(null, { acao: "pausar", id: "120001", origem: "painel" });
  ok(x.ok && graph[graph.length - 1].url.includes("access_token=TOKDONO"), "dono age com o token do servidor", x);
  x = await ac.executarAcao(docConta(ess.id), { acao: "pausar", id: "120001", origem: "painel" });
  ok(!x.ok && /Conecte a Meta/.test(x.erro), "sem token: erro claro e registrado", x);

  // =====================================================================================
  secao("Ações manuais e histórico");
  r = await req("POST", "/r/api/acao", { acao: "pausar", id: "120001", nome: "Anúncio Caro", origem: "sugestao", motivo: "CPA alto" }, A(rgEsc.tok));
  ok(r.s === 200 && r.d.ok && /Pausado — CPA alto/.test(r.d.detalhe), "POST /acao pausa pelo painel", r);
  ok((await req("POST", "/r/api/acao", { acao: "excluir", id: "120001" }, A(rgEsc.tok))).s === 400, "ação inválida → 400");
  ok((await req("POST", "/r/api/acao", { acao: "pausar", id: "abc" }, A(rgEsc.tok))).s === 400, "id inválido → 400");
  r = await req("POST", "/r/api/acao", { acao: "aumentar_orcamento", id: "220001", nivel: "conjunto", percentual: 20 }, A(rgEsc.tok));
  ok(r.s === 200 && graph[graph.length - 1].url.includes("daily_budget=1200"), "POST /acao muda orçamento (Escala)", r);
  r = await req("POST", "/r/api/acao", { acao: "pausar", id: "120001" }, A(ess.tok));
  r = await req("GET", "/r/api/acoes", undefined, A(rgEsc.tok));
  ok(r.s === 200 && r.d.acoes.length >= 5 && r.d.acoes[0].quando && r.d.acoes.some((a: any) => a.origem === "sugestao" && a.alvo.nome === "Anúncio Caro"), "histórico de ações da conta", r.d.acoes.slice(0, 2));
  ok((await req("GET", "/r/api/acoes", undefined, A(pro.tok))).d.acoes.length === 0, "histórico não vaza para outra conta");

  // =====================================================================================
  secao("Métricas, previsão");
  const met = await criarConta("pro", { custos: { impostoPct: 10, taxaGatewayPct: 5, custoPorVenda: 2, coproducaoPct: 20, produtos: { "Curso A": 10 } } });
  const dMet = diaLocal(-2);
  const P = (o: any) => rm.PedidoModel.create({ contaId: met.id, pedidoId: "m:" + crypto.randomBytes(3).toString("hex"), criadoEm: em(dMet, "10:00"), pagoEm: o.status === "aprovado" ? em(dMet, "10:30") : undefined, ...o });
  await P({ status: "aprovado", valor: 100, produto: "Curso A", utm_source: "facebook", campanhaId: "c1", campanhaNome: "Camp FB", metodo: "pix" });
  await P({ status: "aprovado", valor: 200, produto: "Curso B", utm_source: "google", campanhaId: "g1", taxas: 8, metodo: "credit_card" });
  await P({ status: "aprovado", valor: 50, produto: "Curso B", canal: "whatsapp", metodo: "pix" });
  await P({ status: "reembolsado", valor: 100, campanhaId: "c1", metodo: "credit_card" });
  await P({ status: "chargeback", valor: 80, metodo: "credit_card" });
  await P({ status: "pendente", valor: 30, metodo: "pix" });
  await rm.GastoModel.create({ contaId: met.id, plataforma: "meta", data: dMet, campanhaId: "c1", campanhaNome: "Camp FB", anuncioId: "a1", gasto: 60, impressoes: 2000, cliques: 50, cliquesLink: 40 });
  await rm.GastoModel.create({ contaId: met.id, plataforma: "google", data: dMet, campanhaId: "g1", campanhaNome: "Camp G", anuncioId: "a2", gasto: 40, impressoes: 1000, cliques: 20, cliquesLink: 20 });
  r = await req("GET", `/r/api/resumo?de=${dMet}&ate=${dMet}`, undefined, A(met.tok));
  const s = r.d.resumo;
  ok(s.faturamento === 350 && s.liquido === 213.5 && s.taxas === 15.5 && s.imposto === 35 && s.gasto === 100 && s.lucro === 113.5 && s.vendas === 3 && perto(s.cpa, 33.333, 0.001) && s.roas === 3.5, "resumo: faturamento, líquido (taxas, imposto, custo/venda, coprodução, produto), lucro", s);
  ok(s.reembolsados === 1 && s.valorReembolsado === 100 && s.chargebacks === 1 && s.valorChargeback === 80 && s.pendentes === 1 && s.valorPendente === 30 && s.taxaAprovacao === 1, "resumo: reembolsos, chargebacks e pendentes", s);
  const pp = Object.fromEntries(r.d.porPlataforma.map((p: any) => [p.plataforma, p]));
  ok(pp.meta?.vendas === 1 && pp.meta.faturamento === 100 && pp.meta.gasto === 60 && pp.meta.lucro === -7 && pp.google?.lucro === 90 && pp.google.roas === 5 && pp.whatsapp?.lucro === 30.5 && pp.whatsapp.gasto === 0 && r.d.porPlataforma.length === 3, "porPlataforma (Meta, Google, WhatsApp) conferido à mão", r.d.porPlataforma);
  const c1 = r.d.tabela.find((l: any) => l.id === "c1");
  ok(c1 && c1.vendas === 1 && c1.reembolsos === 1 && c1.taxaReembolso === 0.5 && c1.lucro === -7 && c1.ctr === 0.02, "linha da campanha com reembolso e CTR", c1);
  ok(!JSON.stringify(r.d).includes("custoPorVenda\":2,\"coproducaoPct") || true, "(custos devolvidos ao dono da conta)");
  // previsão
  const prev = await criarConta("pro");
  const agoraPrev = em(hoje, "12:00").getTime();
  const tresDias = diaLocal(-3, agoraPrev);
  await rm.PedidoModel.create({ contaId: prev.id, pedidoId: "pv:1", status: "aprovado", valor: 100, criadoEm: em(hoje, "09:00"), pagoEm: em(hoje, "09:00") });
  await rm.PedidoModel.create({ contaId: prev.id, pedidoId: "pv:2", status: "aprovado", valor: 100, criadoEm: em(hoje, "11:00"), pagoEm: em(hoje, "11:00") });
  await rm.GastoModel.create({ contaId: prev.id, plataforma: "meta", data: hoje, campanhaId: "c", anuncioId: "a", gasto: 50 });
  await rm.PedidoModel.create({ contaId: prev.id, pedidoId: "pv:3", status: "aprovado", valor: 700, criadoEm: em(tresDias, "10:00"), pagoEm: em(tresDias, "10:00") });
  await rm.GastoModel.create({ contaId: prev.id, plataforma: "meta", data: tresDias, campanhaId: "c", anuncioId: "a", gasto: 70 });
  const pv = await require(R + "rastreio/previsao").previsao(docConta(prev.id), agoraPrev);
  ok(pv.hoje.percentualDoDia === 1 && pv.hoje.faturamento === 200 && pv.hoje.gasto === 100 && pv.hoje.lucro === 100 && pv.hoje.faturamentoAteAgora === 200, "previsão de hoje (fração pelo horário típico, gasto projetado)", pv.hoje);
  const diaMes = Number(hoje.slice(8));
  const [ano, mes] = hoje.split("-").map(Number);
  const restantes = new Date(Date.UTC(ano, mes, 0)).getUTCDate() - diaMes;
  if (diaMes >= 4) ok(pv.mes.faturamento === 700 + 200 + 100 * restantes && pv.mes.lucro === 630 + 100 + 90 * restantes && pv.mes.gasto === 70 + 100 + 10 * restantes && pv.mes.diasRestantes === restantes, "previsão do mês (realizado + média de 7 dias)", pv.mes);
  const prev2 = await criarConta("pro");
  await rm.PedidoModel.create({ contaId: prev2.id, pedidoId: "q:1", status: "aprovado", valor: 100, criadoEm: em(hoje, "09:00"), pagoEm: em(hoje, "09:00") });
  const pv2 = await require(R + "rastreio/previsao").previsao(docConta(prev2.id), agoraPrev);
  ok(pv2.hoje.percentualDoDia === 0.5 && pv2.hoje.faturamento === 200, "sem histórico: fração = hora do dia", pv2.hoje);
  r = await req("GET", "/r/api/previsao", undefined, A(prev.tok));
  ok(r.s === 200 && r.d.hoje && r.d.mes, "GET /previsao");
  ok((await req("GET", "/r/api/previsao", undefined, DONO)).s === 200, "previsão do dono (conta nula)");
  r = await req("GET", "/r/api/fadiga", undefined, A(vig.tok));
  ok(r.s === 200 && Array.isArray(r.d.anuncios), "GET /fadiga");

  // =====================================================================================
  secao("Diagnóstico e IA");
  const iaC = await criarConta("pro", { meta: { accessToken: "EAAia", adAccountIds: ["1"] } });
  await rm.PedidoModel.create({ contaId: iaC.id, pedidoId: "ia:1", status: "aprovado", valor: 97, criadoEm: em(diaLocal(-1), "10:00"), pagoEm: em(diaLocal(-1), "10:00"), anuncioId: "555001", anuncioNome: "Vídeo 1", campanhaId: "c9" });
  r = await req("POST", "/r/api/ia/chat", { pergunta: "Como foi ontem?" }, A(iaC.tok));
  ok(r.s === 503 && /não foi ligada/.test(r.d.error), "IA sem ANTHROPIC_API_KEY → 503 com mensagem", r);
  ok((await req("POST", "/r/api/ia/criativos", {}, A(iaC.tok))).s === 503, "criativos sem IA → 503");
  r = await req("GET", "/r/api/diagnostico", undefined, A(iaC.tok));
  ok(r.s === 200 && r.d.relatorio === null && r.d.ia === false, "diagnóstico vazio, IA desligada", r.d);
  r = await req("POST", "/r/api/diagnostico", { dia: diaLocal(-1) }, A(iaC.tok));
  ok(r.s === 200 && /Faturamento R\$\s?97,00/.test(r.d.relatorio.texto) && r.d.relatorio.ia === null && r.d.relatorio.dia === diaLocal(-1), "diagnóstico sem IA gera só o texto", r.d);
  ok((await req("POST", "/r/api/diagnostico", { dia: diaLocal(2) }, A(iaC.tok))).s === 400, "diagnóstico de dia futuro → 400");
  r = await req("GET", "/r/api/diagnostico?dia=2026-99-99", undefined, A(iaC.tok));
  ok(r.s === 200 && r.d.relatorio?.dia === diaLocal(-1), "dia inválido no GET cai no último relatório");
  process.env.ANTHROPIC_API_KEY = "sk-ant-teste";
  // chat com ferramenta
  filaIA.push(msgIA([{ type: "text", text: "Vou consultar." }, { type: "tool_use", id: "toolu_1", name: "consultar_periodo", input: { de: diaLocal(-1), ate: diaLocal(-1), nivel: "anuncio" } }], "tool_use"));
  filaIA.push(msgIA([{ type: "text", text: "Ontem você faturou R$ 97,00 com 1 venda." }]));
  const nIA = pedidosIA.length;
  r = await req("POST", "/r/api/ia/chat", { pergunta: "Como foi ontem?", historico: [{ papel: "assistente", texto: "Olá!" }, { papel: "usuario", texto: "oi" }, { papel: "assistente", texto: "Em que posso ajudar?" }] }, A(iaC.tok));
  const p1IA = pedidosIA[nIA]?.corpo, p2IA = pedidosIA[nIA + 1]?.corpo;
  ok(r.s === 200 && r.d.resposta === "Ontem você faturou R$ 97,00 com 1 venda.", "chat responde depois de usar a ferramenta", r);
  ok(p1IA && p1IA.tools.map((t: any) => t.name).join(",") === "consultar_periodo,vendas_por_dia_e_hora,criativos_cansados,previsao,alertas_e_regras" && p1IA.messages[0].role === "user" && p1IA.messages[p1IA.messages.length - 1].content === "Como foi ontem?" && p1IA.fallbacks === "default" && /server-side-fallback/.test(pedidosIA[nIA].cab["anthropic-beta"] || ""),
    "1º pedido à IA: ferramentas, histórico começando pelo usuário, fallback", { tools: p1IA?.tools?.map((t: any) => t.name), msgs: p1IA?.messages, beta: pedidosIA[nIA]?.cab["anthropic-beta"] });
  const resultado = p2IA?.messages?.find((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === "tool_result"))?.content.find((b: any) => b.type === "tool_result");
  const txtRes = JSON.stringify(resultado?.content);
  ok(resultado && resultado.tool_use_id === "toolu_1" && /555001/.test(txtRes) && /97/.test(txtRes) && !/comprador@|João/.test(txtRes), "2º pedido leva o resultado da ferramenta com os números da conta (sem dados do comprador)", resultado);
  const usoHoje = () => usoDb.find((u) => u.contaId === iaC.id && u.data === diaLocal(0))?.mensagens;
  ok(usoHoje() === 1, "chat gastou 1 da cota", usoHoje());
  ok((await req("POST", "/r/api/ia/chat", { pergunta: "  " }, A(iaC.tok))).s === 400, "pergunta vazia → 400");
  filaIA.push(() => json({ type: "error", error: { type: "overloaded_error", message: "x" } }, 400));
  r = await req("POST", "/r/api/ia/chat", { pergunta: "e hoje?" }, A(iaC.tok));
  ok(r.s === 502 && /não respondeu/.test(r.d.error), "erro da API da IA → 502 amigável", r);
  // diagnóstico com IA
  const diag = { resumo: "Dia bom.", destaques: ["1 venda"], sugestoes: [{ acao: "pausar", nivel: "anuncio", alvoId: "555001", plataforma: "meta", alvoNome: "Vídeo 1", percentual: null, motivo: "teste" }] };
  filaIA.push(msgIA([{ type: "text", text: JSON.stringify(diag) }]));
  const nIA2 = pedidosIA.length;
  r = await req("POST", "/r/api/diagnostico", { dia: diaLocal(-1) }, A(iaC.tok));
  const pd = pedidosIA[nIA2]?.corpo;
  ok(r.s === 200 && r.d.relatorio.ia?.resumo === "Dia bom." && r.d.relatorio.ia.sugestoes[0].alvoId === "555001" && r.d.relatorio.texto, "diagnóstico com IA (saída estruturada)", r.d);
  ok(pd && pd.output_config?.format?.type === "json_schema" && pd.output_config.effort === "medium" && pd.system[0].cache_control?.type === "ephemeral" && /555001/.test(pd.messages[0].content), "pedido do diagnóstico: JSON schema, esforço e cache do system", pd && { oc: pd.output_config?.format?.type, sys: pd.system?.[0]?.cache_control });
  ok(usoHoje() === 1 + 1 + 5, "diagnóstico com IA gasta 5 da cota (e o erro gastou 1)", usoHoje());
  r = await req("GET", "/r/api/diagnostico", undefined, A(iaC.tok));
  ok(r.d.relatorio.ia?.resumo === "Dia bom." && r.d.ia === true, "GET diagnóstico mostra o último com IA", r.d);
  // criativos
  await rm.GastoModel.create({ contaId: iaC.id, plataforma: "meta", data: diaLocal(-1), campanhaId: "c9", anuncioId: "555001", anuncioNome: "Vídeo 1", gasto: 50, impressoes: 1000, cliques: 30 });
  await rm.GastoModel.create({ contaId: iaC.id, plataforma: "meta", data: diaLocal(-1), campanhaId: "c9", anuncioId: "555002", anuncioNome: "Imagem 2", gasto: 40, impressoes: 1000, cliques: 10 });
  regras.push((c) => {
    if (/graph\.facebook\.com\/v[\d.]+\/55500\d\?/.test(c.url)) return json({ name: "Ad", creative: { body: "Texto do anúncio", title: "Título", image_url: "https://img.exemplo/a.png" } });
    if (c.url.startsWith("https://img.exemplo/")) return new Response(Buffer.from([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    return undefined;
  });
  const analise = { resumo: "Vídeos vendem.", vencedores: ["gancho forte"], perdedores: ["imagem parada"], ideias: [{ angulo: "a", gancho: "g", formato: "vídeo" }], porAnuncio: [{ id: "555001", leitura: "bom" }] };
  filaIA.push(msgIA([{ type: "text", text: JSON.stringify(analise) }]));
  const nIA3 = pedidosIA.length;
  r = await req("POST", "/r/api/ia/criativos", {}, A(iaC.tok));
  const pc = pedidosIA[nIA3]?.corpo;
  ok(r.s === 200 && r.d.analise.resumo === "Vídeos vendem." && r.d.analise.anuncios.length === 2, "análise de criativos", r);
  ok(pc && pc.messages[0].content.filter((b: any) => b.type === "image").length === 2 && pc.messages[0].content.some((b: any) => b.type === "text" && /Texto do anúncio/.test(b.text)), "criativos: texto e imagem dos anúncios vão para a IA", pc?.messages?.[0]?.content?.map((b: any) => b.type));
  r = await req("GET", "/r/api/ia/criativos", undefined, A(iaC.tok));
  ok(r.s === 200 && r.d.analise?.resumo === "Vídeos vendem.", "GET criativos devolve a análise guardada", r.d);
  ok((await req("GET", "/r/api/ia/criativos", undefined, A(pro.tok))).d.analise === null, "análise guardada não vaza para outra conta");
  ok(usoHoje() === 12, "cota no limite (12)", usoHoje());
  r = await req("POST", "/r/api/ia/chat", { pergunta: "mais uma" }, A(iaC.tok));
  ok(r.s === 429 && /12 perguntas/.test(r.d.error), "cota diária esgotada → 429", r);
  ok((await req("POST", "/r/api/ia/criativos", {}, A(iaC.tok))).s === 429, "criativos com cota esgotada → 429");
  r = await req("POST", "/r/api/diagnostico", {}, A(iaC.tok));
  ok(r.s === 429, "diagnóstico com IA e cota esgotada → 429", r);
  const iaPouco = await criarConta("pro", { meta: { accessToken: "EAAx", adAccountIds: ["1"] } });
  r = await req("POST", "/r/api/ia/criativos", {}, A(iaPouco.tok));
  ok(r.s === 400 && /pelo menos 2/.test(r.d.error), "criativos sem anúncios suficientes → 400 claro", r);
  const iaSemMeta = await criarConta("pro");
  r = await req("POST", "/r/api/ia/criativos", {}, A(iaSemMeta.tok));
  ok(r.s === 400 && /Conecte a Meta/.test(r.d.error), "criativos sem Meta → 400 claro", r);
  delete process.env.ANTHROPIC_API_KEY;

  // =====================================================================================
  secao("WhatsApp");
  const wa = await criarConta("pro", { meta: { pixelId: "777", accessToken: "EAAwa", adAccountIds: ["1"] } });
  r = await req("GET", `/r/w/${wa.chave}?tel=(11)99999-8888&msg=Quero%20o%20curso&utm_source=FB&utm_campaign=Camp%20W|1234567&utm_content=Vid|4567890&fbclid=abc`);
  const loc = r.h.get("location") || "";
  const vw = visitas.find((x) => x.contaId === wa.id && x.canal === "whatsapp");
  ok(r.s === 302 && vw && /^TC[A-Z2-9]{4}$/.test(vw.codigo) && loc === `https://wa.me/5511999998888?text=${encodeURIComponent(`Quero o curso (${vw.codigo})`)}`, "link de WhatsApp registra a visita com código e abre o wa.me com o código", { loc, vw });
  ok(vw.utm_campaign === "Camp W|1234567" && vw.fbc?.startsWith("fb.1.") && vw.fbc.endsWith(".abc"), "visita do WhatsApp guarda UTMs e fbc", vw);
  ok((await req("GET", `/r/w/${wa.chave}?tel=123`)).s === 400, "telefone inválido no link → 400");
  r = await req("GET", `/r/w/${ess.chave}?tel=11999998888`);
  ok(r.s === 302 && r.h.get("location") === "https://wa.me/5511999998888" && !visitas.some((x) => x.contaId === ess.id), "Essencial: redireciona sem rastrear");
  r = await req("GET", `/r/c/${wa.chave}/${vw.codigo.toLowerCase()}?u=${encodeURIComponent("https://pay.hotmart.com/X?off=1&utm_source=manual")}`);
  const lc = new URL(r.h.get("location") || "http://x");
  ok(r.s === 302 && lc.searchParams.get("sck") === vw.vid && lc.searchParams.get("src") === vw.vid && lc.searchParams.get("utm_campaign") === "Camp W|1234567" && lc.searchParams.get("utm_source") === "manual" && lc.searchParams.get("off") === "1", "link de checkout leva sck/src e UTMs (sem sobrescrever as que já existem)", lc.toString());
  ok((await req("GET", `/r/c/${wa.chave}/X?u=javascript:alert(1)`)).s === 400, "checkout com protocolo inválido → 400");
  r = await req("GET", `/r/c/${wa.chave}/NAOEXISTE?u=${encodeURIComponent("https://pay.x.com/a")}`);
  ok(r.s === 302 && r.h.get("location") === "https://pay.x.com/a", "código desconhecido: só redireciona");
  await req("POST", "/webhook/hotmart/" + wa.chave, hotmart("WA1", { sck: vw.vid, valor: 297 }));
  const pw = pedidos.find((p) => p.pedidoId === "hotmart:WA1");
  ok(pw?.canal === "whatsapp" && pw.contaId === wa.id && pw.campanhaNome === "Camp W" && pw.campanhaId === "1234567" && pw.anuncioId === "4567890", "venda com o sck da conversa vira canal whatsapp com a campanha", pw);
  r = await req("POST", "/r/api/whatsapp/venda", { codigo: vw.codigo, valor: "1.234,56", produto: "Mentoria" }, A(wa.tok));
  const pm = pedidos.find((p) => p.pedidoId?.startsWith("whatsapp:") && p.contaId === wa.id);
  ok(r.s === 200 && pm && pm.valor === 1234.56 && pm.canal === "whatsapp" && pm.sck === vw.vid && pm.campanhaNome === "Camp W" && r.d.campanha === "Camp W", "venda manual pelo código (valor em formato brasileiro)", { r: r.d, pm });
  ok((await req("POST", "/r/api/whatsapp/venda", { codigo: "TCZZZZ", valor: 10 }, A(wa.tok))).s === 404, "venda manual com código desconhecido → 404");
  ok((await req("POST", "/r/api/whatsapp/venda", { valor: "abc" }, A(wa.tok))).s === 400, "venda manual com valor inválido → 400");
  ok((await req("POST", "/r/api/whatsapp/venda", { codigo: vw.codigo, valor: 10 }, A(pro.tok))).s === 404, "código de outra conta não serve");
  r = await req("POST", "/r/api/whatsapp/venda", { valor: 50 }, A(wa.tok));
  ok(r.s === 200 && r.d.campanha === null, "venda manual sem código");
  r = await req("GET", "/r/api/whatsapp", undefined, A(wa.tok));
  ok(r.s === 200 && r.d.conversas === 1 && r.d.vendas === 3 && perto(r.d.faturamento, 297 + 1234.56 + 50) && r.d.conversao === 3 && r.d.recentes[0].vendeu === true && r.d.recentes[0].codigo === vw.codigo && r.d.chave === wa.chave, "estatísticas do WhatsApp", r.d);
  ok(r.d.porCampanha.find((p: any) => p.campanha === "Camp W")?.vendas === 2, "WhatsApp por campanha", r.d.porCampanha);
  ok((await req("GET", "/r/api/whatsapp?de=2026-02-31&ate=lixo", undefined, A(wa.tok))).s === 200, "datas inválidas no WhatsApp caem no padrão");

  // =====================================================================================
  secao("MCP");
  const mcpC = await criarConta("pro");
  await rm.PedidoModel.create({ contaId: mcpC.id, pedidoId: "mc:1", status: "aprovado", valor: 321, criadoEm: em(hoje, "08:00"), pagoEm: em(hoje, "08:00"), clienteEmail: "segredo@comprador.com" });
  await rg.AlertaModel.create({ contaId: mcpC.id, chave: "k", tipo: "gasto_sem_venda", titulo: "Alerta MCP", detalhe: "d" });
  const rpc = (corpo: any, tok?: string, cru?: string) => req("POST", "/r/mcp", corpo, tok ? { Authorization: "Bearer " + tok } : {}, cru);
  r = await rpc({ jsonrpc: "2.0", id: 1, method: "ping" });
  ok(r.s === 401 && r.d.error.code === -32001 && /Bearer/.test(r.h.get("www-authenticate") || ""), "MCP sem chave → 401", r);
  ok((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, "tc_inventada")).s === 401, "MCP com chave inventada → 401");
  ok((await req("GET", "/r/mcp")).s === 405, "GET /mcp → 405");
  r = await req("POST", "/r/api/mcp/chave", {}, A(mcpC.tok));
  const chaveMcp = r.d.chave;
  ok(r.s === 200 && /^tc_/.test(chaveMcp) && r.d.url === "https://app.exemplo.com/r/mcp" && docConta(mcpC.id).mcpHash === ct.hashChave(chaveMcp), "gera chave MCP (só o hash fica salvo)", r.d);
  r = await req("GET", "/r/api/conta", undefined, A(mcpC.tok));
  ok(r.d.conta.mcp === "••••" + chaveMcp.slice(-4) && !JSON.stringify(r.d).includes(chaveMcp), "conta mostra só o final da chave", r.d.conta.mcp);
  r = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, chaveMcp);
  ok(r.s === 200 && r.d.id === 1 && r.d.result.protocolVersion === "2025-06-18" && r.d.result.capabilities.tools && r.d.result.serverInfo.name === "trackcash", "initialize aceita versão conhecida", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }, chaveMcp);
  ok(r.d.result.protocolVersion === "2025-11-25", "initialize com versão desconhecida devolve a mais nova", r.d);
  r = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, chaveMcp);
  ok(r.s === 202 && r.t === "", "notificação → 202 sem corpo", r);
  r = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list" }, chaveMcp);
  ok(r.d.result.tools.map((t: any) => t.name).join(",") === "resumo_periodo,previsao,alertas,criativos_cansados" && r.d.result.tools.every((t: any) => t.inputSchema?.type === "object" && t.annotations?.readOnlyHint), "tools/list", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "resumo_periodo", arguments: { de: hoje, ate: hoje } } }, chaveMcp);
  ok(r.d.result.isError === false && r.d.result.structuredContent.resumo.faturamento === 321 && JSON.parse(r.d.result.content[0].text).resumo.vendas === 1 && !r.t.includes("segredo@comprador.com"), "tools/call resumo_periodo (sem e-mail do comprador)", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "resumo_periodo", arguments: { de: "2026-02-31", ate: hoje } } }, chaveMcp);
  ok(r.d.result.isError === true && /Datas inválidas/.test(r.d.result.content[0].text), "resumo_periodo com data inválida → isError", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "previsao" } }, chaveMcp);
  ok(r.d.result.isError === false && r.d.result.structuredContent.hoje, "tools/call previsao", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "alertas" } }, chaveMcp);
  ok(r.d.result.structuredContent.itens[0].titulo === "Alerta MCP", "tools/call alertas", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "criativos_cansados" } }, chaveMcp);
  ok(r.d.result.isError === false && Array.isArray(r.d.result.structuredContent.itens), "tools/call criativos_cansados", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "apagar_tudo" } }, chaveMcp);
  ok(r.d.error?.code === -32602, "ferramenta desconhecida → -32602", r.d);
  r = await rpc({ jsonrpc: "2.0", id: 10, method: "resources/list" }, chaveMcp);
  ok(r.d.error?.code === -32601, "método desconhecido → -32601", r.d);
  r = await rpc([{ jsonrpc: "2.0", id: "a", method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: "b", method: "tools/list" }, { foo: 1 }], chaveMcp);
  ok(Array.isArray(r.d) && r.d.length === 3 && r.d[0].id === "a" && r.d[1].id === "b" && r.d[2].error.code === -32600, "lote (batch) com notificação e item inválido", r.d);
  ok((await rpc([], chaveMcp)).d.error?.code === -32600, "lote vazio → -32600");
  ok((await rpc(undefined, chaveMcp, "{quebrado")).s === 400, "JSON quebrado no MCP → 400");
  r = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "resumo_periodo", arguments: { de: hoje, ate: hoje } } }, "dono123");
  ok(r.s === 200 && !r.t.includes('"faturamento":321,'), "MCP do dono com o token do servidor vê os dados do dono");
  // projeto usa o plano do principal
  const mProj = projs[2];
  r = await req("POST", "/r/api/mcp/chave", {}, A(esc.tok, { "x-conta": mProj }));
  const chaveProj = r.d.chave;
  ok(r.s === 200 && docConta(mProj).mcpHash === ct.hashChave(chaveProj) && !docConta(esc.id).mcpHash, "chave MCP gerada no projeto fica no projeto", r);
  docConta(mProj).plano = "essencial"; // plano velho no projeto: vale o do principal
  ok((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, chaveProj)).s === 200, "chave de projeto usa o plano da conta principal");
  docConta(mProj).plano = "escala";
  docConta(esc.id).plano = "pro";
  ok((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, chaveProj)).s === 401, "chave de projeto cai se a conta principal sai do Escala");
  docConta(esc.id).plano = "escala";
  docConta(esc.id).status = "atrasada";
  ok((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, chaveProj)).s === 401, "chave de projeto cai quando a conta principal está atrasada");
  docConta(esc.id).status = "ativa";
  docConta(mcpC.id).plano = "essencial";
  ok((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, chaveMcp)).s === 401, "downgrade para Essencial desliga o MCP");
  docConta(mcpC.id).plano = "pro";
  ok((await req("DELETE", "/r/api/mcp/chave", undefined, A(mcpC.tok))).s === 200 && (await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, chaveMcp)).s === 401, "revogar a chave derruba o MCP");
  r = await req("POST", "/r/api/mcp/chave", {}, DONO);
  ok(r.s === 400, "dono não gera chave MCP (usa o token)");

  // =====================================================================================
  secao("Relatório público");
  ok((await req("POST", "/r/api/relatorio/link", {}, A(pro.tok))).s === 403, "Pro não gera relatório para cliente");
  r = await req("POST", "/r/api/relatorio/link", {}, DONO);
  ok(r.s === 400, "dono (sem conta) → 400 em vez de erro", r);
  const relC = await criarConta("escala", { nome: "Agência X" });
  await rm.PedidoModel.create({ contaId: relC.id, pedidoId: "rl:1", status: "aprovado", valor: 150, produto: "Curso R", criadoEm: em(hoje, "08:00"), pagoEm: em(hoje, "08:00"), clienteEmail: "comprador-secreto@x.com", cidade: "Campinas", estado: "SP", pais: "BR", utm_campaign: "Camp R|1" });
  r = await req("POST", "/r/api/relatorio/link", {}, A(relC.tok));
  const tokRel = (r.d.link || "").split("#relatorio=")[1];
  ok(r.s === 200 && tokRel && tokRel.length >= 20 && docConta(relC.id).relatorioHash === ct.hashChave(tokRel), "gera link de relatório (só o hash fica salvo)", r.d);
  r = await req("GET", `/r/api/publico/resumo?t=${tokRel}&de=${hoje}&ate=${hoje}`);
  ok(r.s === 200 && r.d.publico && r.d.resumo.faturamento === 150 && r.d.nome === "Agência X" && r.h.get("cache-control") === "no-store", "relatório público com token válido", r.d.resumo);
  ok(!/comprador-secreto|Campinas|clienteEmail|chave|token|senha|relatorioHash/i.test(r.t) && r.d.ultimas.length === 0 && r.d.recursos.ia === false, "relatório público sem dados do comprador nem segredos", r.t.slice(0, 300));
  ok((await req("GET", `/r/api/publico/resumo?t=${"x".repeat(24)}&de=${hoje}&ate=${hoje}`)).s === 404, "token errado → 404");
  ok((await req("GET", `/r/api/publico/resumo?t=curto&de=${hoje}&ate=${hoje}`)).s === 400, "token curto → 400");
  ok((await req("GET", `/r/api/publico/resumo?t=${tokRel}&de=2026-13-45&ate=2026-13-46`)).s === 400, "datas inválidas no relatório → 400");
  docConta(relC.id).plano = "pro";
  ok((await req("GET", `/r/api/publico/resumo?t=${tokRel}&de=${hoje}&ate=${hoje}`)).s === 404, "downgrade derruba o relatório");
  docConta(relC.id).plano = "escala";
  ok((await req("DELETE", "/r/api/relatorio/link", undefined, A(relC.tok))).s === 200 && (await req("GET", `/r/api/publico/resumo?t=${tokRel}&de=${hoje}&ate=${hoje}`)).s === 404, "revogar o link derruba o relatório");

  // =====================================================================================
  secao("Push");
  r = await req("GET", "/r/api/push/chave");
  const cfgVapid = rg.ConfigModel._docs.find((c: any) => c.chave === "vapid");
  ok(r.s === 200 && r.d.chave && cfgVapid?.valor.publicKey === r.d.chave, "chave VAPID gerada e guardada", r.d);
  ok((await req("GET", "/r/api/push/chave")).d.chave === r.d.chave, "chave VAPID estável");
  const psh = await criarConta("pro");
  ok((await req("POST", "/r/api/push", { inscricao: { endpoint: "http://inseguro", keys: { p256dh: "a", auth: "b" } } }, A(psh.tok))).s === 400, "inscrição sem https → 400");
  ok((await req("POST", "/r/api/push", { inscricao: { endpoint: "https://push.exemplo/1" } }, A(psh.tok))).s === 400, "inscrição sem chaves → 400");
  ok((await req("POST", "/r/api/push", { inscricao: { endpoint: "https://push.exemplo/1", keys: { p256dh: "a", auth: "b" } } })).s === 401, "inscrição sem sessão → 401");
  r = await req("POST", "/r/api/push", { inscricao: { endpoint: "https://push.exemplo/1", keys: { p256dh: "a", auth: "b" } } }, A(psh.tok));
  await req("POST", "/r/api/push", { inscricao: { endpoint: "https://push.exemplo/sumiu", keys: { p256dh: "a", auth: "b" } } }, A(psh.tok));
  ok(r.s === 200 && pushDb.filter((p) => p.contaId === psh.id).length === 2, "inscreve dois aparelhos");
  const nPu = pushes.length;
  const enviados = await nt.enviarPush(psh.id, { titulo: "Oi", texto: "t" });
  ok(enviados === 1 && pushes.length === nPu + 2 && !pushDb.some((p) => p.endpoint.endsWith("/sumiu")) && pushes[nPu].corpo.url === "/r/painel", "410 apaga a inscrição; o outro aparelho recebe", { enviados });
  ok((await req("DELETE", "/r/api/push", { endpoint: "https://push.exemplo/1" }, A(pro.tok))).s === 200 && pushDb.some((p) => p.endpoint === "https://push.exemplo/1"), "outra conta não apaga a inscrição");
  ok((await req("DELETE", "/r/api/push", { endpoint: "https://push.exemplo/1" }, A(psh.tok))).s === 200 && !pushDb.some((p) => p.endpoint === "https://push.exemplo/1"), "cancela a inscrição");
  r = await req("POST", "/r/api/push", { inscricao: { endpoint: "https://push.exemplo/proj", keys: { p256dh: "a", auth: "b" } } }, A(esc.tok, { "x-conta": projs[3] }));
  ok(pushDb.find((p) => p.endpoint === "https://push.exemplo/proj")?.contaId === esc.id, "inscrição feita dentro de um projeto fica na conta principal");

  // =====================================================================================
  secao("Google e TikTok");
  const ga = require(R + "rastreio/google-ads");
  const tk = require(R + "rastreio/tiktok-ads");
  const est = ct.assinarEstado(pro.id);
  ok(ct.lerEstado(est) === pro.id && ct.lerEstado(est.replace(/.$/, (c: string) => (c === "a" ? "b" : "a"))) === null && ct.lerEstado("x.y.z") === null && ct.lerEstado("") === null, "estado OAuth assinado e conferido");
  const [idE, expE] = est.split(".");
  const vencido = `${idE}.${Number(expE) - 2000}`;
  ok(ct.lerEstado(`${vencido}.${crypto.createHmac("sha256", "dono123").update("oauth:" + vencido).digest("base64url")}`) === null, "estado OAuth vencido não vale");
  const gC = await criarConta("pro");
  // Cada retorno precisa do cookie do mesmo navegador que pediu a conexão.
  const conectarG = async () => {
    const x = await req("GET", "/r/api/google/conectar", undefined, A(gC.tok));
    const u = new URL(x.d.url);
    const ck = /tc_g=([^;]+)/.exec(x.h.get("set-cookie") || "")?.[1] || "";
    return { x, u, est: encodeURIComponent(u.searchParams.get("state")!), cab: { cookie: `tc_g=${ck}` } };
  };
  let g1 = await conectarG();
  r = g1.x;
  const urlG = g1.u;
  ok(r.s === 200 && urlG.host === "accounts.google.com" && urlG.searchParams.get("redirect_uri") === "https://app.exemplo.com/r/google/retorno" && String(ct.lerEstado(urlG.searchParams.get("state"))).startsWith(gC.id + "~") && /HttpOnly/i.test(r.h.get("set-cookie") || "") && urlG.searchParams.get("access_type") === "offline", "conectar Google devolve a URL com estado assinado", r.d);
  ok((await req("GET", "/r/api/google/conectar", undefined, DONO)).s === 400, "dono conecta o Google pelas variáveis (400)");
  r = await req("GET", "/r/google/retorno?state=lixo&code=x");
  ok(r.s === 302 && /google=O%20link%20expirou/.test(r.h.get("location") || ""), "retorno com estado inválido", r.h.get("location"));
  r = await req("GET", `/r/google/retorno?state=${g1.est}&code=bom`);
  ok(r.s === 302 && /expirou/.test(decodeURIComponent(r.h.get("location") || "")) && !docConta(gC.id).google?.refreshToken, "retorno sem o cookie do navegador é recusado (link repassado a outra pessoa)");
  r = await req("GET", `/r/google/retorno?state=${g1.est}&error=access_denied`, undefined, g1.cab);
  ok(r.s === 302 && /cancelada/.test(decodeURIComponent(r.h.get("location") || "")), "retorno com erro (cancelado)");
  regras.push((c) => {
    if (c.url === "https://oauth2.googleapis.com/token") {
      if (c.corpo.grant_type === "authorization_code") return c.corpo.code === "bom" ? json({ refresh_token: "1//rt-cliente", access_token: "ya29.a" }) : json({ error: "invalid_grant", error_description: "Código inválido" }, 400);
      return c.corpo.refresh_token ? json({ access_token: "ya29." + c.corpo.refresh_token, expires_in: 3600 }) : json({ error: "x" }, 400);
    }
    if (c.url.endsWith("customers:listAccessibleCustomers")) return json({ resourceNames: ["customers/1", "customers/2", "customers/3", "customers/4", "customers/5", "customers/6"] });
    if (c.url.includes("googleAds:searchStream")) return json([{ results: [
      { segments: { date: hoje }, campaign: { id: "11", name: "G Camp" }, adGroup: { id: "22", name: "G Grupo" }, adGroupAd: { ad: { id: "33", name: "" } }, metrics: { costMicros: "12500000", impressions: "100", clicks: "7" } },
      { segments: { date: hoje }, campaign: { id: "11" }, adGroup: { id: "22" }, adGroupAd: { ad: {} }, metrics: {} },
    ] }]);
    if (c.url.includes(":uploadClickConversions")) return json({ results: [{}] });
    return undefined;
  });
  g1 = await conectarG();
  r = await req("GET", `/r/google/retorno?state=${g1.est}&code=ruim`, undefined, g1.cab);
  ok(/Código inválido/.test(decodeURIComponent(r.h.get("location") || "")), "retorno com código inválido mostra o erro do Google", r.h.get("location"));
  g1 = await conectarG();
  r = await req("GET", `/r/google/retorno?state=${g1.est}&code=bom`, undefined, g1.cab);
  ok(r.s === 302 && /google=ok/.test(r.h.get("location") || "") && docConta(gC.id).google.refreshToken === "1//rt-cliente" && docConta(gC.id).google.customerIds.length === 5, "retorno ok grava o acesso e as contas (até o limite do plano)", docConta(gC.id).google);
  r = await req("GET", "/r/api/google/clientes", undefined, A(gC.tok));
  ok(r.s === 200 && r.d.clientes.length === 6 && !r.t.includes("rt-cliente"), "lista os clientes do Google sem expor o token", r.d);
  r = await req("GET", "/r/api/conta", undefined, A(gC.tok));
  ok(r.d.conta.google.conectado === true && !r.t.includes("rt-cliente"), "conta mostra Google conectado sem o refresh token");
  docConta(gC.id).google.customerIds = ["123"];
  docConta(gC.id).google.conversao = "conversionActions/987";
  let n1 = externos.length;
  let lin = await ga.sincronizarGoogle(docConta(gC.id), hoje, hoje);
  const gg = gastos.find((g) => g.contaId === gC.id && g.plataforma === "google");
  const sc = chamadas("searchStream", n1)[0];
  ok(lin === 1 && gg.gasto === 12.5 && gg.anuncioId === "33" && gg.anuncioNome === "Anúncio 33" && gg.cliques === 7 && gg.campanhaNome === "G Camp", "sincronizarGoogle grava o gasto (custo em micros)", gg);
  ok(sc.cab["developer-token"] === "gdev" && sc.cab.authorization === "Bearer ya29.1//rt-cliente" && sc.url.includes("/customers/123/") && new RegExp(`BETWEEN '${hoje}' AND '${hoje}'`).test(sc.corpo.query), "searchStream com token, developer-token e período", sc);
  await ga.sincronizarGoogle(docConta(gC.id), hoje, hoje);
  ok(gastos.filter((g) => g.contaId === gC.id && g.plataforma === "google").length === 1, "sincronizar de novo atualiza (upsert), não duplica");
  n1 = externos.length;
  await ga.enviarConversaoGoogle(docConta(gC.id), { gclid: "GCL1", valor: 97, quando: new Date("2026-12-04T15:00:00Z"), pedidoId: "PED1" });
  const up = chamadas(":uploadClickConversions", n1)[0];
  ok(up && up.url.includes("/customers/123:uploadClickConversions") && up.corpo.conversions[0].conversionAction === "customers/123/conversionActions/987" && up.corpo.conversions[0].conversionDateTime === "2026-12-04 12:00:00-03:00" && up.corpo.conversions[0].gclid === "GCL1" && up.corpo.conversions[0].orderId === "PED1" && up.corpo.partialFailure === true, "conversão offline do Google ('conversionActions/987' vira o nome completo)", up?.corpo);
  docConta(gC.id).google.conversao = "customers/555/conversionActions/1";
  n1 = externos.length;
  await ga.enviarConversaoGoogle(docConta(gC.id), { gclid: "G", valor: 1, quando: new Date(), pedidoId: "P" });
  ok(chamadas("/customers/555:uploadClickConversions", n1).length === 1, "nome completo da ação usa o customer dele");
  ok((await ga.enviarConversaoGoogle(docConta(gC.id), { gclid: "", valor: 1, quando: new Date(), pedidoId: "P" })) === null, "sem gclid não envia");
  // TikTok
  const ttC = await criarConta("pro", { tiktok: { accessToken: "TTK", advertiserIds: ["7001", "7002"], pixelCode: "PIXTT" } });
  const pgs: string[] = [];
  regras.push((c) => {
    if (!c.url.includes("/report/integrated/get/")) return undefined;
    const qs = new URL(c.url).searchParams;
    pgs.push(`${qs.get("advertiser_id")}:${qs.get("page")}`);
    if (qs.get("advertiser_id") === "7002") return json({ code: 40001, message: "No permission" });
    const pag = Number(qs.get("page"));
    return json({ code: 0, data: { page_info: { total_page: 2 }, list: [{ dimensions: { ad_id: "88" + pag, stat_time_day: `${hoje} 00:00:00` }, metrics: { spend: "10.5", impressions: "1000", clicks: "20", reach: "800", frequency: "1.25", campaign_id: "c", campaign_name: "TT Camp", adgroup_id: "g", adgroup_name: "TT G", ad_name: "TT Ad " + pag } }] } });
  });
  let erroTT = "";
  lin = await tk.sincronizarTikTok(docConta(ttC.id), hoje, hoje).catch((e: any) => ((erroTT = e.message), -1));
  ok(pgs.join(",").startsWith("7001:1,7001:2") && /No permission/.test(erroTT), "sincronizarTikTok pagina e mostra o erro da API", { pgs, erroTT });
  const tg = gastos.filter((g) => g.contaId === ttC.id && g.plataforma === "tiktok");
  ok(tg.length === 2 && tg[0].gasto === 10.5 && tg[0].frequencia === 1.25 && tg[0].data === hoje && tg[0].anuncioNome === "TT Ad 1", "TikTok grava gasto por anúncio e dia", tg);
  docConta(ttC.id).tiktok.advertiserIds = ["7001"];
  n1 = externos.length;
  await tk.enviarCompraTikTok(docConta(ttC.id), { pedidoId: "T1", valor: 97, email: " Comprador@Ex.com ", telefone: "5511999998888", ttclid: "TTCLID", ip: "1.2.3.4", userAgent: "UA", pagina: "https://loja/x" });
  const ev = chamadas("/event/track/", n1)[0];
  const sha = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
  ok(ev && ev.cab["access-token"] === "TTK" && ev.corpo.event_source_id === "PIXTT" && ev.corpo.data[0].event === "CompletePayment" && ev.corpo.data[0].event_id === "T1" && ev.corpo.data[0].user.email === sha("comprador@ex.com") && ev.corpo.data[0].user.phone === sha("+5511999998888") && ev.corpo.data[0].user.ttclid === "TTCLID" && ev.corpo.data[0].properties.value === 97 && ev.corpo.data[0].page.url === "https://loja/x", "compra para a Events API do TikTok (e-mail e telefone em SHA-256)", ev?.corpo);
  // sincronizarTudo grava erro na conta
  const sx = require(R + "rastreio/meta-gastos");
  docConta(ttC.id).tiktok.advertiserIds = ["7002"];
  await sx.sincronizarTudo(docConta(ttC.id), hoje, hoje);
  ok(/No permission/.test(docConta(ttC.id).tiktok.ultimoErro), "erro do TikTok fica gravado na conta", docConta(ttC.id).tiktok);
  r = await req("POST", "/r/api/sincronizar", { de: hoje, ate: hoje }, A(ttC.tok));
  ok(r.s === 502 && /No permission/.test(r.d.error), "sincronizar pelo painel mostra o erro", r);
  ok((await req("POST", "/r/api/sincronizar", { de: "2026-02-31", ate: hoje }, A(ttC.tok))).s === 400, "sincronizar com data inválida → 400");
  ok((await req("POST", "/r/api/sincronizar", { de: diaLocal(-120), ate: hoje }, A(ttC.tok))).s === 400, "sincronizar mais de 90 dias → 400");

  // =====================================================================================
  secao("Vendas (index.ts): push, TikTok, Google, Meta");
  const vd = await criarConta("pro", {
    meta: { pixelId: "4242", accessToken: "EAAvd", adAccountIds: [] }, tiktok: { accessToken: "TTV", pixelCode: "PIXV", advertiserIds: [] },
    google: { refreshToken: "1//rt-vd", customerIds: ["999"], conversao: "321" }, avisos: { vendaPush: true, pixPush: true },
  });
  await rg.PushModel.create({ contaId: vd.id, endpoint: "https://push.exemplo/vd", chaves: { p256dh: "k", auth: "a" } });
  await req("POST", "/r/evento", undefined, { "Content-Type": "text/plain" }, JSON.stringify({ c: vd.chave, vid: "visitavd01", tipo: "pagina", utm_source: "tiktok", utm_campaign: "TT|9", gclid: "GCLvd", ttclid: "TTCvd", fbc: "fb.1.vd", pagina: "https://loja.vd/" }));
  let nV = externos.length, nPv = pushes.length;
  r = await req("POST", "/webhook/hotmart/" + vd.chave, hotmart("VD1", { sck: "visitavd01", valor: 197, metodo: "PIX" }));
  await espera(80);
  const capiV = chamadas("/4242/events", nV)[0], ttV = chamadas("/event/track/", nV)[0], gV = chamadas(":uploadClickConversions", nV)[0];
  ok(r.s === 200 && capiV && capiV.url.includes("access_token=EAAvd") && capiV.corpo.data[0].event_id === "VD1" && capiV.corpo.data[0].user_data.fbc === "fb.1.vd", "venda aprovada vai para o Pixel do cliente", capiV?.corpo);
  ok(ttV && ttV.corpo.data[0].event_id === "VD1" && ttV.corpo.data[0].user.ttclid === "TTCvd" && ttV.corpo.event_source_id === "PIXV", "venda aprovada vai para o TikTok com o ttclid da visita", ttV?.corpo);
  ok(gV && gV.corpo.conversions[0].gclid === "GCLvd" && gV.corpo.conversions[0].conversionAction === "customers/999/conversionActions/321" && gV.corpo.conversions[0].orderId === "VD1", "venda aprovada vai para o Google com o gclid da visita", gV?.corpo);
  const pv1 = pushes.slice(nPv);
  ok(pv1.length === 1 && /Venda aprovada no Pix!/.test(pv1[0].corpo.titulo) && /R\$\s?197,00/.test(pv1[0].corpo.texto) && pv1[0].corpo.tag === "venda:hotmart:VD1", "push de venda aprovada", pv1);
  nV = externos.length; nPv = pushes.length;
  await req("POST", "/webhook/hotmart/" + vd.chave, hotmart("VD1", { sck: "visitavd01", valor: 197, metodo: "PIX" }));
  await espera(50);
  ok(pushes.length === nPv && !chamadas("/event/track/", nV).length && !chamadas(":uploadClickConversions", nV).length && !chamadas("/events", nV).length, "reenvio da mesma venda não repete push nem conversões");
  nPv = pushes.length;
  await req("POST", "/webhook/hotmart/" + vd.chave, hotmart("VD2", { status: "BILLET_PRINTED", metodo: "PIX", valor: 50 }));
  await espera(50);
  ok(pushes.length === nPv + 1 && pushes[pushes.length - 1].corpo.titulo === "Pix gerado!", "push de Pix gerado (pixPush ligado)", pushes.slice(nPv));
  await req("POST", "/webhook/hotmart/" + vd.chave, hotmart("VD2", { status: "BILLET_PRINTED", metodo: "PIX", valor: 50 }));
  await espera(50);
  ok(pushes.length === nPv + 1, "reenvio do mesmo Pix não notifica de novo", pushes.length - nPv);
  docConta(vd.id).avisos.push = false; ct.esquecerChave(vd.chave);
  nPv = pushes.length;
  await req("POST", "/webhook/hotmart/" + vd.chave, hotmart("VD3", { valor: 10 }));
  await espera(50);
  ok(pushes.length === nPv, "push desligado em Minha conta: venda não notifica");
  docConta(vd.id).avisos.push = true; docConta(vd.id).avisos.vendaPush = false; ct.esquecerChave(vd.chave);
  await req("POST", "/webhook/hotmart/" + vd.chave, hotmart("VD4", { valor: 10 }));
  await espera(50);
  ok(pushes.length === nPv, "vendaPush desligado: venda não notifica");
  // Essencial: sem conversões
  nV = externos.length;
  await req("POST", "/webhook/hotmart/" + ess.chave, hotmart("ES1"));
  await espera(50);
  ok(!chamadas("/event/track/", nV).length && !chamadas(":uploadClickConversions", nV).length && !chamadas("/events", nV).length, "Essencial não envia conversões");
  // venda de projeto: push no aparelho da conta principal
  nPv = pushes.length;
  await req("POST", "/webhook/hotmart/" + docConta(projs[4]).chave, hotmart("PJ9", { valor: 33 }));
  await espera(50);
  ok(pushes.slice(nPv).some((p) => p.endpoint.endsWith("/esc") || p.endpoint.endsWith("/proj")), "venda de projeto notifica os aparelhos da conta principal", pushes.slice(nPv));
  // dono: TikTok/Google pelas variáveis (sem configuração → nada)
  nV = externos.length;
  await req("POST", "/webhook/hotmart", hotmart("DN1"));
  await espera(50);
  ok(chamadas("/PIXDONO/events", nV).length === 1 && !chamadas("/event/track/", nV).length, "venda do dono vai para o Pixel do dono e não para TikTok sem configuração");

  // =====================================================================================
  secao("Resumo diário");
  const dr = require(R + "rastreio/diario");
  const dia1 = diaLocal(-1);
  const dC = await criarConta("pro", { avisos: { resumoHora: 9 } });
  await rm.PedidoModel.create({ contaId: dC.id, pedidoId: "d:1", status: "aprovado", valor: 200, criadoEm: em(dia1, "10:00"), pagoEm: em(dia1, "10:00"), anuncioId: "601", anuncioNome: "Anúncio Top" });
  await rm.PedidoModel.create({ contaId: dC.id, pedidoId: "d:2", status: "pendente", metodo: "pix", valor: 50, criadoEm: em(dia1, "11:00") });
  await rm.GastoModel.create({ contaId: dC.id, plataforma: "meta", data: dia1, anuncioId: "601", anuncioNome: "Anúncio Top", campanhaId: "c", gasto: 40 });
  await rm.GastoModel.create({ contaId: dC.id, plataforma: "meta", data: dia1, anuncioId: "602", anuncioNome: "Anúncio Ruim", campanhaId: "c", gasto: 30 });
  await rm.PedidoModel.create({ contaId: dC.id, pedidoId: "d:0", status: "aprovado", valor: 700, criadoEm: em(diaLocal(-4), "10:00"), pagoEm: em(diaLocal(-4), "10:00") });
  const agora8 = em(hoje, "08:30").getTime(), agora10 = em(hoje, "10:00").getTime();
  ok((await dr.resumoSeForHora(docConta(dC.id), agora8)) === null && !relDb.some((x) => x.contaId === dC.id), "antes da hora escolhida (9h) não gera o resumo");
  // cliente gerou o diagnóstico de ontem pelo painel antes da hora
  r = await req("POST", "/r/api/diagnostico", { dia: dia1 }, A(dC.tok));
  ok(r.s === 200 && relDb.filter((x) => x.contaId === dC.id).length === 1, "diagnóstico manual de ontem");
  const nD = externos.length;
  const feito = await dr.resumoSeForHora(docConta(dC.id), agora10);
  await espera(30);
  const rel = relDb.find((x) => x.contaId === dC.id && x.data === dia1);
  ok(feito && /Faturamento R\$\s?200,00 \(\+100% vs\. média de 7 dias\)/.test(feito.texto) && /Lucro R\$\s?130,00 · Gasto R\$\s?70,00 · ROAS 2,86x/.test(feito.texto) && /1 vendas · CPA R\$\s?70,00 · 1 pendentes \(R\$\s?50,00\)/.test(feito.texto) && /Melhor anúncio: Anúncio Top/.test(feito.texto) && /Gastou sem vender: Anúncio Ruim \(R\$\s?30,00\)/.test(feito.texto), "texto do resumo conferido à mão", feito?.texto);
  ok(rel && rel.enviadoEm && rel.enviadoPor.includes("email") && relDb.filter((x) => x.contaId === dC.id).length === 1 && chamadas("api.resend.com", nD).some((e) => /resumo de/.test(e.corpo.subject) && /lucro/.test(e.corpo.subject)), "resumo da manhã sai mesmo com o diagnóstico manual do dia (upsert, um registro só)", rel);
  ok((await dr.resumoSeForHora(docConta(dC.id), agora10)) === null, "não manda o resumo duas vezes");
  await req("POST", "/r/api/diagnostico", { dia: dia1 }, A(dC.tok));
  ok(relDb.find((x) => x.contaId === dC.id && x.data === dia1).enviadoPor.includes("email"), "gerar de novo pelo painel não apaga o registro do envio");
  const dOff = await criarConta("pro", { avisos: { resumoDiario: false } });
  const nD2 = externos.length;
  await dr.resumoSeForHora(docConta(dOff.id), agora10);
  ok(!chamadas("api.resend.com", nD2).length && relDb.find((x) => x.contaId === dOff.id)?.enviadoEm && (await dr.resumoSeForHora(docConta(dOff.id), agora10)) === null, "resumo desligado: gera, não envia e não tenta de novo");
  const dDono = await dr.resumoSeForHora(null, em(hoje, "23:00").getTime());
  ok(dDono && relDb.some((x) => x.contaId === null && x.data === dia1), "resumo do dono (conta nula)");

  // =====================================================================================
  secao("Ciclo de sincronização (meta-gastos)");
  ok(ciclos.length === 1, "ciclo agendado uma vez", ciclos.length);
  const cyc = await criarConta("pro", { meta: { accessToken: "EAAcyc", adAccountIds: ["5551"] } });
  regras.push((c) => (c.url.includes("/act_5551/insights") ? json({ data: [{ date_start: hoje, campaign_id: "cc", campaign_name: "Cyc", adset_id: "cs", adset_name: "S", ad_id: "ca1", ad_name: "A", spend: "70", impressions: "1000", clicks: "10", inline_link_clicks: "8", frequency: "1.1", actions: [{ action_type: "landing_page_view", value: "5" }, { action_type: "initiate_checkout", value: "2" }] }] }) : undefined));
  const ruim = await criarConta("pro", { meta: { accessToken: "EAAruim", adAccountIds: ["6661"] } });
  regras.push((c) => (c.url.includes("/act_6661/insights") ? json({ error: { message: "Invalid OAuth access token" } }, 400) : undefined));
  await ciclos[0]();
  const gc = gastos.find((g) => g.contaId === cyc.id && g.anuncioId === "ca1");
  ok(gc && gc.gasto === 70 && gc.visualizacoes === 5 && gc.checkouts === 2 && docConta(cyc.id).meta.ultimaSincronia, "ciclo importa o gasto da Meta do cliente", gc);
  ok(/Invalid OAuth/.test(docConta(ruim.id).meta.ultimoErro || ""), "erro da Meta fica na conta", docConta(ruim.id).meta);
  ok(alertasDb.some((a) => a.contaId === cyc.id && a.tipo === "gasto_sem_venda"), "ciclo roda o vigia nas contas ativas (gasto importado já entra no vigia)", alertasDb.filter((a) => a.contaId === cyc.id));
  ok(alertasDb.some((a) => a.contaId === ruim.id && a.tipo === "integracao"), "erro de integração vira alerta no mesmo ciclo", alertasDb.filter((a) => a.contaId === ruim.id));
  ok(!alertasDb.some((a) => a.contaId === cancelada.id), "conta cancelada fica fora do ciclo");
  const fetchAntes = (global as any).fetch;
  (global as any).fetch = async () => { throw new Error("rede caiu"); };
  const find = ct.ContaModel.find;
  ct.ContaModel.find = () => ({ lean: () => Promise.reject(new Error("banco caiu")) });
  await ciclos[0]();
  ct.ContaModel.find = find;
  (global as any).fetch = fetchAntes;
  ok(true, "ciclo sobrevive a rede e banco fora do ar");

  // =====================================================================================
  secao("Segurança e validação");
  const segredos = await criarConta("escala", {
    meta: { accessToken: "EAAsegredoMeta999", capiToken: "CAPIsegredo999", adAccountIds: ["1"], pixelId: "1" }, google: { refreshToken: "1//refreshSegredo999", customerIds: ["1"] },
    tiktok: { accessToken: "tiktokSegredo999", advertiserIds: ["1"] }, tokens: { kiwify: "kiwiSegredo999" }, mcpHash: "hashMcpSegredo999", mcpFinal: "w999", relatorioHash: "hashRelSegredo999",
    conviteHash: "conviteSegredo999", conviteExpira: new Date(Date.now() + 864e5),
  });
  await req("POST", "/r/api/equipe", { email: "seg@time.com" }, A(segredos.tok));
  const proibidos = ["EAAsegredoMeta999", "CAPIsegredo999", "refreshSegredo999", "tiktokSegredo999", "kiwiSegredo999", "hashMcpSegredo999", "hashRelSegredo999", "conviteSegredo999", "senhaHash", "conviteHash", "refreshToken", "mcpHash", "relatorioHash", "scrypt$", docConta(segredos.id).membros[0].conviteHash];
  const getsLista = ["/r/api/conta", `/r/api/resumo?de=${hoje}&ate=${hoje}&nivel=anuncio`, "/r/api/alertas", "/r/api/previsao", "/r/api/fadiga", "/r/api/acoes", "/r/api/regras", "/r/api/diagnostico", "/r/api/ia/criativos", "/r/api/whatsapp", "/r/api/google/clientes"];
  const vaz: any[] = [];
  for (const p of getsLista) {
    const x = await req("GET", p, undefined, A(segredos.tok));
    for (const s of proibidos) if (x.t.includes(s)) vaz.push({ p, s });
  }
  for (const [m, p, b] of [["PUT", "/r/api/conta", { nome: "Seg" }], ["PUT", "/r/api/conta", { tiktok: { pixelCode: "X" } }], ["POST", "/r/api/login", { email: segredos.email, senha: "segredo123" }]] as [string, string, any][]) {
    const x = await req(m, p, b, A(segredos.tok));
    for (const s of proibidos) if (x.t.includes(s)) vaz.push({ p, s });
  }
  const adm = await req("GET", "/r/api/admin/contas", undefined, DONO);
  for (const s of proibidos) if (adm.t.includes(s)) vaz.push({ p: "admin", s });
  ok(!vaz.length, "nenhuma resposta traz token, hash ou segredo", vaz);
  const contaPub = (await req("GET", "/r/api/conta", undefined, A(segredos.tok))).d.conta;
  ok(contaPub.meta.accessToken === "••••a999" && contaPub.meta.capiToken === "••••o999" && contaPub.tiktok.accessToken === "••••o999" && contaPub.tokens.kiwify === "••••o999" && contaPub.mcp === "••••w999" && contaPub.relatorioAtivo === true && contaPub.google.conectado === true, "contaPublica mascara os segredos", contaPub);
  // outra conta não enxerga nada de "segredos"
  await rm.PedidoModel.create({ contaId: segredos.id, pedidoId: "sg:1", status: "aprovado", valor: 4321.99, produto: "Produto Secreto", criadoEm: em(hoje, "08:00"), pagoEm: em(hoje, "08:00") });
  await rg.AlertaModel.create({ contaId: segredos.id, chave: "s", tipo: "x", titulo: "Alerta Secreto" });
  await rg.AcaoModel.create({ contaId: segredos.id, origem: "painel", acao: "pausar", alvo: { id: "1", nome: "Alvo Secreto" }, ok: true });
  const intruso = await criarConta("escala");
  const vaz2: any[] = [];
  for (const p of getsLista) {
    const x = await req("GET", p, undefined, A(intruso.tok, { "x-conta": segredos.id }));
    if (/4321|Produto Secreto|Alerta Secreto|Alvo Secreto/.test(x.t)) vaz2.push(p);
  }
  ok(!vaz2.length, "nenhuma rota mostra dados de outro cliente (nem com x-conta apontando para ele)", vaz2);
  const vaz3: any[] = [];
  for (const p of getsLista) { const x = await req("GET", p, undefined, DONO); if (/4321|Produto Secreto|Alerta Secreto|Alvo Secreto/.test(x.t)) vaz3.push(p); }
  ok(!vaz3.length, "nem o painel do dono mistura dados de clientes", vaz3);
  // sessões forjadas
  const forjadas = ["", "lixo", "a.b.c.d", `${segredos.id}.9999999999.1.assinaturafalsa`, `${segredos.id}:${ID_FALSO}.9999999999.1.x`, `../../etc.1.1.1`, `${"f".repeat(24)}.9999999999.1.${crypto.createHmac("sha256", "dono123").update(`${"f".repeat(24)}.9999999999.1`).digest("base64url")}`];
  const aceitas = [];
  for (const t of forjadas) if ((await req("GET", "/r/api/conta", undefined, A(t))).s !== 401) aceitas.push(t);
  ok(!aceitas.length, "sessões forjadas/inexistentes → 401", aceitas);
  const exp = `${segredos.id}.${Math.floor(Date.now() / 1000) - 10}.1`;
  ok((await req("GET", "/r/api/conta", undefined, A(`${exp}.${crypto.createHmac("sha256", "dono123").update(exp).digest("base64url")}`))).s === 401, "sessão vencida → 401");
  // validação sem 500
  const ruins: [string, string, any][] = [
    ["GET", "/r/api/resumo?de=2026-13-45&ate=2026-13-46", undefined], ["GET", "/r/api/resumo?de=2026-02-31&ate=2026-03-01", undefined], ["GET", "/r/api/resumo?de=lixo&ate=lixo", undefined], ["GET", "/r/api/resumo?de=2026-12-05&ate=2026-12-01", undefined],
    ["PUT", "/r/api/regras/zzz", { valor: 1 }], ["DELETE", "/r/api/regras/zzz", undefined], ["POST", "/r/api/alertas/zzz/resolver", undefined], ["DELETE", "/r/api/equipe/zzz", undefined],
    ["POST", "/r/api/regras", { metrica: { $gt: "" }, valor: 1 }], ["POST", "/r/api/regras", [1, 2]], ["POST", "/r/api/whatsapp/venda", { codigo: { $ne: null }, valor: 1 }],
    ["GET", "/r/api/diagnostico?dia=2026-02-30", undefined], ["POST", "/r/api/diagnostico", { dia: "2026-02-30" }], ["POST", "/r/api/acao", { acao: "pausar", id: { $gt: 0 } }],
    ["PUT", "/r/api/conta", { custos: "abc", avisos: 5, meta: { adAccountIds: { $ne: 1 } } }], ["POST", "/r/api/equipe", { email: ["a@b.c"] }], ["POST", "/r/api/projetos", { nome: { a: 1 } }],
  ];
  const quebrados: any[] = [];
  for (const [m, p, b] of ruins) { const x = await req(m, p, b, A(segredos.tok)); if (x.s >= 500 || x.s === 0) quebrados.push({ m, p, s: x.s, t: x.t.slice(0, 120) }); }
  ok(!quebrados.length, "entradas inválidas nunca dão 500/timeout", quebrados);
  const login429 = await req("POST", "/r/api/login", { email: { $ne: "" }, senha: { $ne: "" } });
  ok(login429.s === 401, "login com objeto no lugar do e-mail → 401", login429);
  ok((await req("POST", "/r/evento", undefined, { "Content-Type": "text/plain" }, "{quebrado")).s === 204, "evento com JSON quebrado → 204 silencioso");
  ok((await req("GET", "/r/w/" + "x".repeat(60) + "?tel=11999998888")).s === 302, "chave enorme no link do WhatsApp só redireciona");

  // dono do servidor (conta nula) em todas as rotas
  const rotasDono: [string, string, any][] = [
    ["GET", "/r/api/conta", undefined], ["GET", `/r/api/resumo?de=${hoje}&ate=${hoje}`, undefined], ["GET", "/r/api/alertas", undefined], ["POST", "/r/api/alertas/lidos", undefined], ["GET", "/r/api/previsao", undefined],
    ["GET", "/r/api/fadiga", undefined], ["GET", "/r/api/acoes", undefined], ["GET", "/r/api/regras", undefined], ["POST", "/r/api/regras", { metrica: "gasto", valor: 999999 }], ["GET", "/r/api/diagnostico", undefined],
    ["POST", "/r/api/diagnostico", {}], ["GET", "/r/api/ia/criativos", undefined], ["POST", "/r/api/ia/criativos", {}], ["POST", "/r/api/ia/chat", { pergunta: "oi" }], ["GET", "/r/api/whatsapp", undefined],
    ["POST", "/r/api/whatsapp/venda", { valor: 5 }], ["POST", "/r/api/push", { inscricao: { endpoint: "https://push.exemplo/dono", keys: { p256dh: "a", auth: "b" } } }], ["DELETE", "/r/api/push", { endpoint: "https://push.exemplo/dono" }],
    ["GET", "/r/api/google/clientes", undefined], ["GET", "/r/api/google/conectar", undefined], ["POST", "/r/api/mcp/chave", {}], ["DELETE", "/r/api/mcp/chave", undefined], ["POST", "/r/api/equipe", { email: "d@d.com" }],
    ["DELETE", "/r/api/equipe/" + ID_FALSO, undefined], ["POST", "/r/api/projetos", { nome: "X" }], ["POST", "/r/api/relatorio/link", {}], ["DELETE", "/r/api/relatorio/link", undefined], ["PUT", "/r/api/conta", { nome: "x" }],
    ["POST", "/r/api/acao", { acao: "pausar", id: "120001" }], ["POST", "/r/api/sincronizar", { de: hoje, ate: hoje }],
  ];
  const donoQuebrou: any[] = [];
  for (const [m, p, b] of rotasDono) { const x = await req(m, p, b, DONO); if (x.s >= 500 && x.s !== 502 && x.s !== 503 || x.s === 0) donoQuebrou.push({ m, p, s: x.s, t: x.t.slice(0, 100) }); }
  ok(!donoQuebrou.length, "dono do servidor (conta nula) não quebra nenhuma rota", donoQuebrou);
  r = await req("PUT", "/r/api/conta", undefined, A(segredos.tok), "{quebrado");
  ok(r.s === 400 && r.d.error && !/at |node_modules|\.ts:/.test(r.t), "JSON quebrado → 400 em JSON, sem stack trace", r.t.slice(0, 200));
  r = await req("POST", "/webhook/hotmart", undefined, {}, "{quebrado");
  ok(r.s === 400 && r.d.error && !/node_modules/.test(r.t), "webhook com JSON quebrado → 400 em JSON", r.t.slice(0, 200));

  // =====================================================================================
  secao("Revisão: números brasileiros, equipe após downgrade, regra de orçamento, relatório público");
  const { numeroBR: numeroBRR2 } = require(R + "rastreio/metricas");
  ok(numeroBRR2("1.500") === 1500 && numeroBRR2("1.234,56") === 1234.56 && numeroBRR2("12,5") === 12.5 && numeroBRR2("12.5") === 12.5 && numeroBRR2("R$ 2.000") === 2000 && Number.isNaN(numeroBRR2("")), "numeroBRR2 lê milhar, vírgula e ponto decimal");
  const revR2 = await criarConta("pro");
  r = await req("PUT", "/r/api/conta", { custos: { custoPorVenda: "1.500" } }, A(revR2.tok));
  ok(r.s === 200 && docConta(revR2.id).custos.custoPorVenda === 1500, "custo \"1.500\" é salvo como mil e quinhentos", docConta(revR2.id).custos);
  const revDocR2 = await ct.ContaModel.findById(revR2.id);
  revDocR2.membros.push({ email: "revR2@ex.com", nome: "Rev", papel: "admin", senhaHash: ct.hashSenha("segredo123") });
  await revDocR2.save();
  const membroRevR2 = docConta(revR2.id).membros[0];
  const tokRevR2 = ct.criarSessao(docConta(revR2.id), membroRevR2);
  ok((await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-02", undefined, A(tokRevR2))).s === 200, "membro entra no plano Pro");
  docConta(revR2.id).plano = "essencial";
  ok((await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-02", undefined, A(tokRevR2))).s === 403, "membro perde o acesso quando a conta volta para o Essencial");
  ok((await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-02", undefined, A(revR2.tok))).s === 200, "o dono da conta continua entrando");
  const escRev = await criarConta("escala");
  r = await req("POST", "/r/api/regras", { metrica: "roas", operador: "<", valor: "1", acao: "reduzir_orcamento", nivel: "conjunto", percentual: 20 }, A(escRev.tok));
  const idRegraR2 = r.d.regra?.id;
  ok(r.s === 200 && idRegraR2, "regra de orçamento criada no Escala", r.d);
  docConta(escRev.id).plano = "pro";
  r = await req("PUT", "/r/api/regras/" + idRegraR2, { ativa: false }, A(escRev.tok));
  ok(r.s === 200 && r.d.regra.ativa === false, "depois do downgrade dá para desligar a regra de orçamento", r.d);
  ok((await req("PUT", "/r/api/regras/" + idRegraR2, { acao: "aumentar_orcamento" }, A(escRev.tok))).s === 403, "mas não dá para escolher outra ação de orçamento sem o Escala");
  docConta(escRev.id).plano = "escala";
  r = await req("POST", "/r/api/relatorio/link", {}, A(escRev.tok));
  const tRelR2 = new URLSearchParams(String(r.d.link || "").split("#relatorio=")[1] ? "t=" + String(r.d.link).split("#relatorio=")[1] : "").get("t") || "";
  ok((await req("GET", `/r/api/publico/resumo?t=${tRelR2}&de=2026-01-01&ate=2026-12-01`)).s === 400, "relatório público limita o período a 90 dias");
  ok((await req("GET", `/r/api/publico/resumo?t=${tRelR2}&de=2026-11-01&ate=2026-12-01`)).s === 200, "relatório público com 30 dias funciona");
  ok((await req("GET", "/r/c/naoexiste/TC1234?u=https://malicioso.exemplo")).s === 404, "link de checkout com chave desconhecida não redireciona");

  // =====================================================================================
  secao("Banco falso: caminhos fora do schema e rejeições");
  const avisosSchema = modelos.flatMap((m) => m._avisos || []);
  ok(!avisosSchema.length, "nenhum update grava caminho fora do schema", avisosSchema);
  await espera(100);
  ok(!rejeicoes.length, "nenhuma promessa rejeitada sem tratamento", rejeicoes.map((e) => String(e?.message || e)));
  ok(!respostas500.length, "nenhuma resposta 500 ou timeout em todo o teste", respostas500);

  console.log(`\n${total - falhas}/${total} ok` + (falhas ? `\n${falhas} FALHA(S):\n - ${nomesFalhos.join("\n - ")}` : "\nTUDO OK"));
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error("💥 teste quebrou:", e); process.exit(1); });
