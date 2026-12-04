import { Request, Response } from "express";
import { caktoAutentico } from "../jarvis/webhook-vendas";
import { enviarEmail } from "../jarvis/integrations/email";
import { ContaModel, esquecerChave, gerarConvite, linkConvite, novaChave, Plano, sincronizarProjetos, StatusConta, urlPublica } from "./contas";

// Cobrança das assinaturas do Trackcash pela Cakto.
// Cadastre na Cakto um webhook SÓ dos produtos do Trackcash apontando para POST /assinatura/cakto,
// com os eventos de compra e de assinatura, e salve o segredo em TRACKCASH_CAKTO_SECRET.

const ATIVA = ["purchase_approved", "subscription_created", "subscription_renewed", "subscription_late_recovered", "subscription_resumed"];
const ATRASADA = ["subscription_late", "subscription_renewal_refused"];
const CANCELADA = ["subscription_paused", "subscription_canceled", "refund", "chargeback"];

export function statusDoEvento(evento: string): StatusConta | null {
  if (ATIVA.includes(evento)) return "ativa";
  if (ATRASADA.includes(evento)) return "atrasada";
  if (CANCELADA.includes(evento)) return "cancelada";
  return null;
}

const lista = (v?: string) => (v || "").split(",").map((s) => s.trim()).filter(Boolean);

// Descobre o plano pelos ids configurados (produto, short_id ou oferta). Sem ids configurados,
// aceita só produto com "trackcash" no nome, para não confundir com outras vendas da mesma conta Cakto.
export function planoDaVenda(d: any): Plano | null {
  const ids = [d?.product?.id, d?.product?.short_id, d?.offer?.id, d?.offer?.short_id].filter(Boolean).map(String);
  const escala = lista(process.env.TRACKCASH_PRODUTO_ESCALA);
  const pro = lista(process.env.TRACKCASH_PRODUTO_PRO);
  const essencial = lista(process.env.TRACKCASH_PRODUTO_ESSENCIAL);
  if (ids.some((i) => escala.includes(i))) return "escala";
  if (ids.some((i) => pro.includes(i))) return "pro";
  if (ids.some((i) => essencial.includes(i))) return "essencial";
  if (escala.length || pro.length || essencial.length) return null;
  const nome = `${d?.product?.name || ""} ${d?.offer?.name || ""}`;
  if (!/trackcash/i.test(nome)) return null;
  return /\bescala\b/i.test(nome) ? "escala" : /\bpro\b/i.test(nome) ? "pro" : "essencial";
}

function idDaAssinatura(d: any): string | undefined {
  const s = d?.subscription;
  if (s && typeof s === "object") return s.id ? String(s.id) : undefined;
  if (s) return String(s);
  return undefined;
}

async function enviarConvite(conta: any, base: string, motivo: "nova" | "voltou") {
  const token = await gerarConvite(conta._id);
  const link = linkConvite(base, token);
  const nome = (conta.nome || "").split(" ")[0];
  const texto =
    (motivo === "nova"
      ? `Olá${nome ? " " + nome : ""}! Sua assinatura do Trackcash está ativa` +
        (conta.testeAte ? ` — você tem teste grátis até ${new Date(conta.testeAte).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.\n\n` : ".\n\n")
      : `Olá${nome ? " " + nome : ""}! Sua assinatura do Trackcash foi reativada.\n\n`) +
    `Crie sua senha e entre no painel por este link (vale 7 dias):\n${link}\n\n` +
    `Depois é só seguir a aba "Minha conta" para instalar o script e ligar os webhooks.`;
  // Sem esperar o e-mail: a Cakto quer resposta em até 8 s.
  enviarEmail(conta.email, "Seu acesso ao Trackcash", texto)
    .then(() => console.log(`📧 Trackcash: convite enviado para a conta ${conta._id}.`))
    // Sem e-mail configurado o dono ainda pega o link no painel (Clientes → gerar link).
    .catch((err) => console.warn(`⚠️ Trackcash: convite da conta ${conta._id} não foi enviado (${err.message}).`));
}

// Teste grátis configurado na oferta da Cakto: a assinatura chega com status "trial" e trial_days.
// Devolve o fim do teste, ou undefined quando a venda já é paga.
export function fimDoTeste(d: any): Date | undefined {
  const sub = d?.subscription && typeof d.subscription === "object" ? d.subscription : {};
  const emTeste = String(sub.status || d?.subscription_status || "").toLowerCase() === "trial";
  const dias = Number(sub.trial_days ?? d?.trial_days ?? d?.offer?.trial_days ?? 0);
  if (!emTeste && !(dias > 0 && Number(sub.paid_payments_quantity || 0) === 0 && !d?.paidAt)) return undefined;
  const proximo = sub.next_payment_date ? new Date(sub.next_payment_date) : undefined;
  if (proximo && !isNaN(proximo.getTime())) return proximo;
  const inicio = new Date(sub.createdAt || d?.createdAt || Date.now());
  return new Date((isNaN(inicio.getTime()) ? Date.now() : inicio.getTime()) + (dias || 7) * 86_400_000);
}

export async function aplicarEventoAssinatura(evento: string, d: any, base: string) {
  const status = statusDoEvento(evento);
  if (!status) return { ignorado: "evento_sem_efeito", evento };
  const plano = planoDaVenda(d);
  if (!plano) return { ignorado: "produto_nao_e_do_trackcash", evento };
  const email = String(d?.customer?.email || "").toLowerCase().trim();
  const assinaturaId = idDaAssinatura(d);
  if (!email && !assinaturaId) return { ignorado: "sem_email", evento };

  let conta: any =
    (assinaturaId && (await ContaModel.findOne({ assinaturaId }))) || (email ? await ContaModel.findOne({ email }) : null);

  if (!conta) {
    // Só cria conta quando o pagamento entra; atraso/cancelamento de quem não existe não faz nada.
    if (status !== "ativa") return { ignorado: "conta_inexistente", evento };
    conta = await ContaModel.create({
      email,
      nome: d?.customer?.name,
      plano,
      status,
      chave: novaChave(),
      assinaturaId,
      testeAte: fimDoTeste(d),
      ultimoEvento: evento,
      ultimoEventoEm: new Date(),
    });
    await enviarConvite(conta, base, "nova");
    return { ok: true, conta: String(conta._id), criada: true, status, plano };
  }

  // Upgrade/downgrade costuma ser uma assinatura NOVA. Atraso ou cancelamento da assinatura antiga
  // (ex.: o cliente cancelou o Essencial depois de assinar o Pro) não pode bloquear a conta.
  const outraAssinatura = Boolean(assinaturaId && conta.assinaturaId && assinaturaId !== conta.assinaturaId);
  if (outraAssinatura && status !== "ativa") return { ignorado: "assinatura_antiga", evento, conta: String(conta._id) };

  const estavaParada = conta.status === "cancelada";
  const set: Record<string, any> = { status, ultimoEvento: evento, ultimoEventoEm: new Date() };
  if (status === "ativa") {
    set.plano = plano; // troca de plano vale a partir do pagamento
    // Teste em andamento guarda a data; a 1ª cobrança paga encerra o teste.
    const teste = fimDoTeste(d);
    if (teste) set.testeAte = teste;
    else if (["subscription_renewed", "subscription_late_recovered"].includes(evento)) set.testeAte = null;
  }
  if (assinaturaId) set.assinaturaId = assinaturaId;
  if (!conta.nome && d?.customer?.name) set.nome = d.customer.name;
  await ContaModel.updateOne({ _id: conta._id }, { $set: set });
  esquecerChave(conta.chave);
  // Projetos (plano Escala) seguem a situação e o plano da assinatura principal.
  await sincronizarProjetos({ _id: conta._id, plano: set.plano || conta.plano, status }).catch((err) => console.error("❌ Trackcash: projetos:", err.message));
  // purchase_approved e subscription_created chegam juntos: não troca um convite ainda válido.
  const conviteValido = conta.conviteExpira && conta.conviteExpira > new Date();
  if (status === "ativa" && !conviteValido && (estavaParada || !conta.senhaHash)) {
    await enviarConvite(conta, base, estavaParada ? "voltou" : "nova");
  }
  return { ok: true, conta: String(conta._id), status, plano: set.plano || conta.plano };
}

export async function webhookAssinatura(req: Request, res: Response) {
  const segredo = process.env.TRACKCASH_CAKTO_SECRET;
  if (!segredo) {
    // Sem segredo qualquer um criaria contas: recusa.
    console.error("❌ Trackcash: TRACKCASH_CAKTO_SECRET não configurado — webhook de assinatura recusado.");
    return res.status(503).json({ ok: false, error: "TRACKCASH_CAKTO_SECRET ausente" });
  }
  const body = req.body || {};
  if (!caktoAutentico((req as any).rawBody, req.headers, body, segredo)) {
    return res.status(401).json({ ok: false, error: "invalid_signature" });
  }
  const evento = String(body.event || "");
  const itens = Array.isArray(body.data) ? body.data : [body.data || {}];
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol).split(",")[0];
  const base = urlPublica(`${proto}://${req.get("host")}`);
  const resultados = [];
  for (const d of itens) {
    try {
      resultados.push(await aplicarEventoAssinatura(evento, d, base));
    } catch (err: any) {
      console.error("❌ Trackcash: evento de assinatura:", err);
      resultados.push({ ok: false, error: err.message });
    }
  }
  console.log(`💳 Trackcash: ${evento} →`, JSON.stringify(resultados));
  // A Cakto não reenvia em caso de erro: responde 200 e deixa o erro no log.
  res.json({ ok: true, evento, resultados });
}
