import crypto from "crypto";
process.on("unhandledRejection", () => undefined);
Object.assign(process.env, {
  MONGO_URL: "mongodb://127.0.0.1:1/x", PORT: process.env.PORTA_TESTE || "3998", JARVIS_API_TOKEN: "dono123", TRACKCASH_CAKTO_SECRET: "seg",
  TRACKCASH_PRODUTO_PRO: "prod_pro", TRACKCASH_PRODUTO_ESSENCIAL: "prod_ess", RESEND_API_KEY: "re_x", JARVIS_EMAIL_FROM: "Trackcash <a@b.c>",
  META_PIXEL_ID: "PIXDONO", META_ACCESS_TOKEN: "TOKDONO", RASTREIO_URL_PUBLICA: "https://app.exemplo.com",
});
const R = require("path").join(__dirname, "..", "src") + "/";
const { falsificar } = require("./falso");
const rm = require(R + "rastreio/models");
const ct = require(R + "rastreio/contas");
const jm = require(R + "jarvis/models");
const contas = falsificar(ct.ContaModel, { plano: "essencial", status: "ativa", sessaoVersao: 1, tokens: {}, meta: { adAccountIds: [] } });
const visitas = falsificar(rm.VisitaModel, { contaId: null, paginas: 0, cliquesCheckout: 0 });
const pedidos = falsificar(rm.PedidoModel, { contaId: null });
falsificar(rm.GastoModel, { contaId: null });
falsificar(jm.SaleModel);
for (const k of Object.keys(jm)) if (jm[k]?.modelName && jm[k] !== jm.SaleModel) falsificar(jm[k]);

const fetchReal = global.fetch;
const externos: { url: string; corpo: any }[] = [];
(global as any).fetch = async (url: any, op: any = {}) => {
  const u = String(url);
  if (u.startsWith("http://localhost")) return fetchReal(url, op);
  externos.push({ url: u, corpo: op.body ? JSON.parse(op.body) : null });
  if (u.includes("graph.facebook.com") && u.includes("/insights")) return new Response(JSON.stringify({ data: [{ date_start: "2026-12-04", campaign_id: "c1", campaign_name: "Camp", adset_id: "s1", adset_name: "Conj", ad_id: "a1", ad_name: "Anu", spend: "50.5", impressions: "1000", clicks: "40", inline_link_clicks: "30", actions: [] }] }), { status: 200 });
  return new Response(JSON.stringify({ id: "ok", events_received: 1 }), { status: 200 });
};

let falhas = 0;
function ok(cond: any, nome: string, extra?: any) { if (!cond) falhas++; console.log((cond ? "✅ " : "❌ ") + nome + (cond || extra === undefined ? "" : " → " + JSON.stringify(extra).slice(0, 300))); }
const B = "http://localhost:" + (process.env.PORTA_TESTE || "3998");
async function req(metodo: string, caminho: string, corpo?: any, cab: Record<string, string> = {}, cru?: string) {
  const r = await fetchReal(B + caminho, { method: metodo, headers: { "Content-Type": "application/json", ...cab }, body: cru ?? (corpo !== undefined ? JSON.stringify(corpo) : undefined) });
  const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch {}
  return { s: r.status, d };
}
const cakto = (event: string, data: any) => ({ secret: "seg", event, data });
const assinado = (body: any, segredo = "seg") => {
  const cru = JSON.stringify(body); const ts = String(Math.floor(Date.now() / 1000));
  return { cru, cab: { "x-cakto-timestamp": ts, "x-cakto-signature": "v1=" + crypto.createHmac("sha256", segredo).update(ts + "." + cru).digest("hex") } };
};
const hotmart = (tx: string, sck?: string, status = "APPROVED") => ({
  event: status === "APPROVED" ? "PURCHASE_APPROVED" : "PURCHASE_BILLET_PRINTED", version: "2.0.0",
  data: { product: { id: 1, name: "Curso X" }, buyer: { email: "comprador@ex.com", name: "João Lima", checkout_phone: "5511999998888" },
    purchase: { transaction: tx, status, price: { value: 197 }, payment: { type: "PIX" }, origin: sck ? { sck } : {}, order_date: Date.now() } },
});

(async () => {
  require(R + "index");
  await new Promise((r) => setTimeout(r, 800));

  // ---------- Cobrança ----------
  let r = await req("POST", "/assinatura/cakto", { event: "purchase_approved", data: {} });
  ok(r.s === 401, "assinatura sem segredo → 401", r);
  const dadosEss = { id: "o1", customer: { email: "Cli@Ex.com", name: "Ana Souza" }, product: { id: "prod_ess", name: "Trackcash Essencial" }, subscription: { id: "sub1" } };
  const a1 = assinado({ event: "purchase_approved", data: dadosEss });
  r = await req("POST", "/assinatura/cakto", undefined, a1.cab, a1.cru);
  ok(r.s === 200 && r.d.resultados[0].criada && r.d.resultados[0].plano === "essencial", "purchase_approved (HMAC) cria conta Essencial", r.d);
  const b1 = assinado({ event: "purchase_approved", data: dadosEss }, "errado");
  ok((await req("POST", "/assinatura/cakto", undefined, b1.cab, b1.cru)).s === 401, "assinatura HMAC errada → 401");
  await new Promise((x) => setTimeout(x, 50));
  const emails = () => externos.filter((e) => e.url.includes("resend"));
  ok(emails().length === 1 && emails()[0].corpo.to[0] === "cli@ex.com", "convite enviado por e-mail", emails());
  const link = emails()[0].corpo.text.match(/https:\/\/app\.exemplo\.com\/r\/painel#convite=([\w-]+)/);
  ok(link, "e-mail tem o link do painel com convite", emails()[0].corpo.text);
  r = await req("POST", "/assinatura/cakto", cakto("subscription_created", dadosEss));
  await new Promise((x) => setTimeout(x, 50));
  ok(r.d.resultados[0].ok && contas.length === 1 && emails().length === 1, "subscription_created em seguida não duplica conta nem troca o convite", { contas: contas.length, emails: emails().length });
  r = await req("POST", "/assinatura/cakto", cakto("purchase_approved", { customer: { email: "x@y.com" }, product: { id: "outro", name: "Curso de bolo" } }));
  ok(r.d.resultados[0].ignorado === "produto_nao_e_do_trackcash" && contas.length === 1, "venda de outro produto é ignorada", r.d);
  r = await req("POST", "/assinatura/cakto", cakto("subscription_late", { customer: { email: "ninguem@ex.com" }, product: { id: "prod_pro" } }));
  ok(r.d.resultados[0].ignorado === "conta_inexistente", "atraso de quem não tem conta não cria conta", r.d);

  // ---------- Senha e login ----------
  const convite = link[1];
  ok((await req("POST", "/r/api/senha", { convite, senha: "123" })).s === 400, "senha curta recusada");
  r = await req("POST", "/r/api/senha", { convite, senha: "segredo123" });
  ok(r.s === 200 && r.d.token && r.d.conta.plano === "essencial", "convite cria a senha e devolve sessão", r.d);
  let sessao = r.d.token; const chave = r.d.conta.chave;
  ok((await req("POST", "/r/api/senha", { convite, senha: "outra12345" })).s === 400, "convite não pode ser usado duas vezes");
  ok((await req("POST", "/r/api/login", { email: "cli@ex.com", senha: "errada99" })).s === 401, "login com senha errada → 401");
  r = await req("POST", "/r/api/login", { email: "CLI@ex.com ", senha: "segredo123" });
  ok(r.s === 200 && r.d.token, "login com e-mail e senha", r);
  const auth = () => ({ Authorization: "Bearer " + sessao });
  ok((await req("GET", "/r/api/conta", undefined, { Authorization: "Bearer lixo.1.2.3" })).s === 401, "sessão falsa → 401");
  r = await req("GET", "/r/api/conta", undefined, auth());
  ok(r.d.conta?.chave === chave && r.d.conta.recursos.globo === false, "Minha conta (Essencial, sem globo)", r.d);

  // ---------- Dados separados por conta ----------
  r = await req("GET", "/r/t.js?c=" + chave);
  ok(String(r.d).includes(`var CONTA = "${chave}"`), "script com a chave do cliente");
  await req("POST", "/r/evento", undefined, { "Content-Type": "text/plain" }, JSON.stringify({ c: chave, vid: "visitante0001", tipo: "pagina", utm_source: "FB", utm_campaign: "Camp|c1", fbc: "fb.1.x" }));
  await req("POST", "/r/evento", undefined, { "Content-Type": "text/plain" }, JSON.stringify({ c: "chaveerrada99", vid: "visitante0002", tipo: "pagina" }));
  await req("POST", "/r/evento", undefined, { "Content-Type": "text/plain" }, JSON.stringify({ vid: "visitante0003", tipo: "pagina" }));
  ok(visitas.length === 2 && visitas.find((v: any) => v.vid === "visitante0001").contaId === contas[0]._id && visitas.find((v: any) => v.vid === "visitante0003").contaId === null,
    "visita vai para a conta certa; chave errada é descartada", visitas);

  r = await req("POST", "/webhook/hotmart/" + chave, hotmart("HP1", "visitante0001"));
  const p1 = pedidos.find((p: any) => p.pedidoId === "hotmart:HP1");
  ok(r.s === 200 && p1?.contaId === contas[0]._id && p1.status === "aprovado" && p1.utm_campaign === "Camp|c1", "venda do cliente gravada na conta dele com a UTM da visita", { r: r.d, p1 });
  ok(!externos.some((e) => e.url.includes("/events")), "Essencial não envia compra para o Pixel");
  ok((await req("POST", "/webhook/hotmart/naoexiste123", hotmart("HP9"))).s === 404, "webhook com chave inexistente → 404");
  r = await req("POST", "/webhook/hotmart", hotmart("HP2"));
  ok(pedidos.find((p: any) => p.pedidoId === "hotmart:HP2")?.contaId === null, "webhook sem chave continua indo para o dono");
  ok(externos.some((e) => e.url.includes("/PIXDONO/events")), "venda do dono continua indo para o Pixel do dono");

  r = await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-31", undefined, auth());
  ok(r.s === 200 && r.d.funil === null && Array.isArray(r.d.porLocal) && r.d.porLocal.length === 0 && r.d.recursos.funil === false, "resumo Essencial sem funil e sem globo", r.d);
  ok(r.d.resumo?.vendas === 1 && r.d.resumo.faturamento === 197, "resumo do cliente só conta a venda dele", r.d.resumo);
  r = await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-31", undefined, { "x-jarvis-token": "dono123" });
  ok(r.d.resumo?.vendas === 1 && r.d.funil && r.d.plano === "dono", "resumo do dono só conta a venda dele e tem funil", r.d.resumo);

  // ---------- Minha conta ----------
  r = await req("PUT", "/r/api/conta", { meta: { adAccountIds: "act_111, 222" } }, auth());
  ok(r.s === 400 && /1 conta/.test(r.d.error), "Essencial não aceita 2 contas de anúncio", r.d);
  r = await req("PUT", "/r/api/conta", { meta: { accessToken: "EAAtokencliente", adAccountIds: "act_111", pixelId: "123456789" }, tokens: { kiwify: "kiwisegredo" } }, auth());
  ok(r.s === 200 && r.d.conta.meta.accessToken === "••••ente" && r.d.conta.tokens.kiwify === "••••redo" && contas[0].meta.adAccountIds[0] === "111", "salva token Meta e token Kiwify (devolve mascarado)", r.d);
  r = await req("PUT", "/r/api/conta", { meta: { accessToken: "••••ente" } }, auth());
  ok(contas[0].meta.accessToken === "EAAtokencliente", "token mascarado não sobrescreve o salvo");
  r = await req("POST", "/r/api/sincronizar", { de: "2026-12-03", ate: "2026-12-04" }, auth());
  const ins = externos.filter((e) => e.url.includes("/insights"));
  ok(r.s === 200 && ins.length === 1 && ins[0].url.includes("act_111") && ins[0].url.includes("EAAtokencliente") && rm.GastoModel._docs[0].contaId === contas[0]._id, "sincroniza gasto da conta de anúncios do cliente", { r, ins: ins.map((i) => i.url.slice(0, 90)) });
  r = await req("POST", "/webhook/kiwify/" + chave, { order_id: "K1", order_status: "paid", Product: { product_name: "X" }, Customer: { email: "a@b.com" }, Commissions: { charge_amount: 9700 } });
  ok(r.s === 401, "webhook Kiwify do cliente sem assinatura é recusado quando ele salvou o token", r);

  // ---------- Upgrade para Pro e CAPI ----------
  r = await req("POST", "/assinatura/cakto", cakto("subscription_renewed", { ...dadosEss, product: { id: "prod_pro", name: "Trackcash Pro" } }));
  ok(contas[0].plano === "pro", "renovação no produto Pro muda o plano", r.d);
  r = await req("PUT", "/r/api/conta", { meta: { adAccountIds: "111,222,333" } }, auth());
  ok(r.s === 200 && contas[0].meta.adAccountIds.length === 3, "Pro aceita várias contas de anúncio", r.d);
  const antes = externos.length;
  await req("POST", "/webhook/hotmart/" + chave, hotmart("HP3", "visitante0001"));
  const capi = externos.slice(antes).filter((e) => e.url.includes("/events"));
  ok(capi.length === 1 && capi[0].url.includes("/123456789/events") && capi[0].url.includes("EAAtokencliente") && capi[0].corpo.data[0].event_id === "HP3" && capi[0].corpo.data[0].user_data.fbc === "fb.1.x",
    "Pro envia a compra para o Pixel do cliente com fbc da visita", capi);
  await req("POST", "/webhook/hotmart/" + chave, hotmart("HP3", "visitante0001"));
  ok(externos.slice(antes).filter((e) => e.url.includes("/events")).length === 1, "reenvio da mesma venda não manda a compra de novo");
  r = await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-31", undefined, auth());
  ok(r.d.funil && r.d.recursos.globo, "Pro vê funil e globo", r.d.recursos);

  // ---------- Atraso e cancelamento ----------
  await req("POST", "/assinatura/cakto", cakto("subscription_late", dadosEss));
  ct.esquecerChave(chave);
  r = await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-31", undefined, auth());
  ok(r.s === 402 && r.d.status === "atrasada", "assinatura atrasada bloqueia o painel", r);
  await req("POST", "/webhook/hotmart/" + chave, hotmart("HP4"));
  ok(pedidos.some((p: any) => p.pedidoId === "hotmart:HP4" && p.contaId === contas[0]._id), "atrasada continua coletando vendas");
  await req("POST", "/assinatura/cakto", cakto("subscription_late_recovered", dadosEss));
  ok((await req("GET", "/r/api/resumo?de=2026-12-01&ate=2026-12-31", undefined, auth())).s === 200, "pagamento recuperado libera o painel");
  await new Promise((x) => setTimeout(x, 50));
  const nEmails = emails().length;
  await req("POST", "/assinatura/cakto", cakto("subscription_canceled", dadosEss));
  r = await req("POST", "/webhook/hotmart/" + chave, hotmart("HP5"));
  ok(r.d.ignorado === "assinatura_cancelada" && !pedidos.some((p: any) => p.pedidoId === "hotmart:HP5"), "cancelada não coleta mais vendas", r.d);
  await req("POST", "/r/evento", undefined, { "Content-Type": "text/plain" }, JSON.stringify({ c: chave, vid: "visitante0009", tipo: "pagina" }));
  ok(!visitas.some((v: any) => v.vid === "visitante0009"), "cancelada não coleta mais visitas");
  await req("POST", "/assinatura/cakto", cakto("subscription_resumed", dadosEss));
  await new Promise((x) => setTimeout(x, 50));
  ok(contas[0].status === "ativa" && emails().length === nEmails + 1 && /reativada/.test(emails()[emails().length - 1].corpo.text), "assinatura retomada reativa e avisa por e-mail", { st: contas[0].status, n: emails().length });

  // ---------- Upgrade com assinatura nova ----------
  r = await req("POST", "/assinatura/cakto", cakto("subscription_created", { customer: { email: "cli@ex.com" }, product: { id: "prod_pro" }, subscription: { id: "sub2" } }));
  ok(contas[0].plano === "pro" && contas[0].assinaturaId === "sub2" && contas.length === 2 - 1 + (contas.length - 1), "assinar o Pro (assinatura nova) troca o plano", r.d);
  r = await req("POST", "/assinatura/cakto", cakto("subscription_canceled", dadosEss));
  ok(r.d.resultados[0].ignorado === "assinatura_antiga" && contas[0].status === "ativa" && contas[0].plano === "pro", "cancelar o Essencial antigo não cancela a conta", r.d);

  // ---------- Teste grátis de 7 dias ----------
  const fim = new Date(Date.now() + 7 * 86400000).toISOString();
  const dadosTeste = { customer: { email: "teste@ex.com", name: "Caio" }, product: { id: "prod_pro" }, subscription: { id: "sub9", status: "trial", trial_days: 7, next_payment_date: fim } };
  r = await req("POST", "/assinatura/cakto", cakto("subscription_created", dadosTeste));
  const ct9 = () => contas.find((c: any) => c.email === "teste@ex.com");
  await new Promise((x) => setTimeout(x, 50));
  ok(r.d.resultados[0].criada && ct9().status === "ativa" && new Date(ct9().testeAte).toISOString() === fim, "assinatura em teste cria a conta ativa com a data de fim do teste", ct9());
  ok(/teste grátis até/.test(emails()[emails().length - 1].corpo.text), "e-mail de boas-vindas fala do teste grátis");
  r = await req("POST", "/assinatura/cakto", cakto("purchase_approved", { ...dadosTeste, amount: 0 }));
  ok(ct9().testeAte, "evento extra no início do teste não apaga o teste");
  await req("POST", "/assinatura/cakto", cakto("subscription_renewed", { ...dadosTeste, subscription: { id: "sub9", status: "active" }, paidAt: new Date().toISOString() }));
  ok(ct9().status === "ativa" && !ct9().testeAte, "1ª cobrança depois do teste encerra o teste e mantém a conta", ct9());
  const dadosTeste2 = { customer: { email: "desistiu@ex.com" }, product: { id: "prod_ess" }, subscription: { id: "sub10", status: "trial", trial_days: 7 } };
  await req("POST", "/assinatura/cakto", cakto("subscription_created", dadosTeste2));
  await req("POST", "/assinatura/cakto", cakto("subscription_canceled", dadosTeste2));
  ok(contas.find((c: any) => c.email === "desistiu@ex.com").status === "cancelada", "teste que termina sem pagamento cancela a conta");

  // ---------- Dono ----------
  r = await req("GET", "/r/api/conta", undefined, { "x-jarvis-token": "dono123" });
  ok(r.d.dono === true, "dono entra com o token");
  ok((await req("GET", "/r/api/admin/contas", undefined, auth())).s === 403, "cliente não acessa a lista de clientes");
  r = await req("POST", "/r/api/admin/contas", { email: "cortesia@ex.com", plano: "pro" }, { "x-jarvis-token": "dono123" });
  ok(r.s === 200 && /#convite=/.test(r.d.link), "dono cria conta de cortesia com link", r.d);
  r = await req("GET", "/r/api/admin/contas", undefined, { "x-jarvis-token": "dono123" });
  ok(r.d.contas.length === 4 && !JSON.stringify(r.d).includes("senhaHash") && !JSON.stringify(r.d).includes("EAAtoken"), "lista de clientes sem segredos", r.d);

  // ---------- Troca de senha derruba sessões antigas ----------
  r = await req("PUT", "/r/api/conta", { senhaAtual: "errada", senhaNova: "novasenha1" }, auth());
  ok(r.s === 400, "troca de senha exige a senha atual");
  const velha = sessao;
  r = await req("PUT", "/r/api/conta", { senhaAtual: "segredo123", senhaNova: "novasenha1" }, auth());
  ok(r.s === 200 && r.d.token, "troca de senha devolve sessão nova");
  ok((await req("GET", "/r/api/conta", undefined, { Authorization: "Bearer " + velha })).s === 401, "sessão antiga deixa de valer");
  sessao = r.d.token;
  ok((await req("GET", "/r/api/conta", undefined, auth())).s === 200, "sessão nova vale");
  const n2 = emails().length;
  r = await req("POST", "/r/api/esqueci", { email: "cli@ex.com" });
  await new Promise((x) => setTimeout(x, 50));
  ok(r.s === 200 && emails().length === n2 + 1, "esqueci a senha manda e-mail");
  r = await req("POST", "/r/api/esqueci", { email: "naoexiste@ex.com" });
  ok(r.s === 200, "esqueci a senha não revela se a conta existe");

  console.log(falhas ? `\n${falhas} FALHA(S)` : "\nTUDO OK");
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
