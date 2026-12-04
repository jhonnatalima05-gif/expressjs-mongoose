// Webhooks das principais plataformas de venda do Brasil, traduzidos para VendaNormalizada.
//
// Cada plataforma tem o seu endereço: POST /webhook/<plataforma> (hotmart, kiwify, eduzz,
// monetizze, braip, perfectpay, ticto, cakto). O POST /webhook sem nome também funciona:
// a plataforma é reconhecida pelo formato do corpo.
//
// Os formatos mudam com o tempo e cada plataforma tem variações (JSON ou formulário, versões
// antigas e novas). Por isso cada tradutor tenta os caminhos conhecidos primeiro e, se não achar,
// procura o campo pelo nome em qualquer lugar do corpo.
//
// Status sai em um vocabulário único, entendido pelo painel e pela recuperação de PIX:
//   paid | waiting_payment | refused | canceled | refund_requested | refunded | chargeback
// Método sai como pix | credit_card | boleto (ou o texto original, se for outro).

import crypto from "crypto";
import type { Origem } from "../rastreio/atribuicao";
import type { VendaNormalizada } from "./webhook-vendas";

export const PLATAFORMAS = ["hotmart", "kiwify", "eduzz", "monetizze", "braip", "perfectpay", "ticto", "cakto"] as const;
export type Plataforma = (typeof PLATAFORMAS)[number];

export const NOMES: Record<Plataforma, string> = {
  hotmart: "Hotmart",
  kiwify: "Kiwify",
  eduzz: "Eduzz",
  monetizze: "Monetizze",
  braip: "Braip",
  perfectpay: "Perfect Pay",
  ticto: "Ticto",
  cakto: "Cakto",
};

// ---------- Ajudantes ----------

const vazio = (v: any) => v === undefined || v === null || v === "" || v === "null";

// Primeiro caminho ("a.b.c") que tiver valor.
function pega(obj: any, ...caminhos: string[]): any {
  for (const c of caminhos) {
    let v = obj;
    for (const parte of c.split(".")) v = v == null ? undefined : v[parte];
    if (!vazio(v)) return v;
  }
  return undefined;
}

// Procura uma chave pelo nome (sem diferenciar maiúsculas) em qualquer nível do objeto.
function acha(obj: any, nomes: string[], nivel = 0): any {
  if (!obj || typeof obj !== "object" || nivel > 5) return undefined;
  const alvo = nomes.map((n) => n.toLowerCase());
  for (const [k, v] of Object.entries(obj)) {
    if (alvo.includes(k.toLowerCase()) && !vazio(v) && typeof v !== "object") return v;
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object") {
      const r = acha(v, nomes, nivel + 1);
      if (!vazio(r)) return r;
    }
  }
  return undefined;
}

const texto = (v: any) => (vazio(v) ? undefined : String(v).trim() || undefined);

// 97 | "97.00" | "97,00" | "1.997,00" -> 97 / 1997
function numero(v: any): number {
  if (typeof v === "number") return v;
  const s = String(v ?? "").trim().replace(/[^\d.,-]/g, "");
  if (!s) return 0;
  return Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;
}
const deCentavos = (v: any) => Math.round(numero(v)) / 100;

// Aceita milissegundos, segundos, ISO e "dd/mm/aaaa hh:mm:ss".
function data(v: any): Date | undefined {
  if (vazio(v)) return undefined;
  if (typeof v === "number" || /^\d{10,13}$/.test(String(v))) {
    const n = Number(v);
    return new Date(n < 1e12 ? n * 1000 : n);
  }
  const br = String(v).match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (br) return new Date(`${br[3]}-${br[2]}-${br[1]}T${br[4] || "00"}:${br[5] || "00"}:${br[6] || "00"}-03:00`);
  const d = new Date(String(v).replace(" ", "T"));
  return isNaN(d.getTime()) ? undefined : d;
}

// Texto de status de qualquer plataforma -> vocabulário único. A ordem das regras importa.
export function statusPadrao(...partes: any[]): string {
  const s = partes.filter((p) => !vazio(p)).join(" ").toLowerCase();
  if (!s) return "";
  if (/charge ?back|chargedback|disput|contesta|media[cç][aã]o|mediation/.test(s)) return "chargeback";
  if (/aguardando (o )?reembolso|refund_requested|reembolso solicitado|estorno pendente|protest/.test(s)) return "refund_requested";
  if (/refund|reembols|devolvid|estornad|estorno/.test(s)) return "refunded";
  if (/approved|aprovad|\bpaid\b|_paid\b|\bpago\b|\bpaga\b|complet|finaliz|authorized|autorizad|concluid|realizad/.test(s)) return "paid";
  if (/refused|recusad|declin|negad|rejected|rejeitad|bloquead|failed|falh/.test(s)) return "refused";
  if (/cancel|expired|expirad|vencid|abandon|out_of_shopping_cart|duplicad/.test(s)) return "canceled";
  if (/wait|aguard|pend|printed|impress|gerad|generated|created|aberta|open|process|analis|review|atrasad|delayed|billet/.test(s)) return "waiting_payment";
  return s.split(" ")[0];
}

export function metodoPadrao(v: any): string {
  const s = String(v ?? "").toLowerCase();
  if (!s) return "";
  if (/pix/.test(s)) return "pix";
  if (/billet|boleto|bank_slip|slip|ticket/.test(s)) return "boleto";
  if (/credit|cr[eé]dito|card|cart[aã]o/.test(s)) return "credit_card";
  return s;
}

function telefone(...partes: any[]) {
  const d = partes.filter((p) => !vazio(p)).map(String).join("").replace(/\D/g, "");
  return d.length >= 8 ? d : undefined;
}

function origemDe(o: Partial<Record<keyof Origem, any>>): Origem {
  const r: Origem = {};
  for (const [k, v] of Object.entries(o)) {
    const t = texto(v);
    if (t) (r as any)[k] = t.slice(0, 500);
  }
  return r;
}

type Base = Omit<VendaNormalizada, "pedidoId" | "plataforma"> & { plataforma: Plataforma; id?: string };

function finalizar(b: Base): VendaNormalizada {
  const id = texto(b.id);
  return {
    ...b,
    orderId: id ? `${b.plataforma}:${id}` : undefined,
    pedidoId: id ? `${b.plataforma}:${id}:${b.evento || b.status}` : undefined,
  };
}

// ---------- Hotmart (webhook 2.0) ----------
// { id, event: "PURCHASE_APPROVED", version: "2.0.0", data: { product, buyer, purchase, commissions } }
function hotmart(body: any): VendaNormalizada {
  const d = body.data || body;
  const p = d.purchase || {};
  const b = d.buyer || {};
  const produtor = (d.commissions || []).find((c: any) => /producer|produtor/i.test(c?.source || ""));
  return finalizar({
    plataforma: "hotmart",
    id: p.transaction || acha(body, ["transaction"]),
    evento: texto(body.event),
    status: statusPadrao(p.status, body.event),
    metodo: metodoPadrao(pega(p, "payment.type")),
    valorReais: numero(pega(p, "price.value", "full_price.value", "original_offer_price.value")),
    produto: pega(d, "product.name"),
    cliente: {
      nome: b.name,
      email: b.email,
      telefone: telefone(b.checkout_phone_code, b.checkout_phone) || telefone(b.phone),
      cidade: pega(b, "address.city"),
      estado: pega(b, "address.state"),
    },
    pixCodigo: texto(pega(p, "payment.pix_code", "payment.pix_qrcode")),
    pixLink: texto(pega(p, "payment.billet_url", "payment.pix_url")),
    // A Hotmart devolve o sck/src do link do checkout em purchase.origin.
    origem: origemDe({ sck: pega(p, "origin.sck"), src: pega(p, "origin.src") }),
    criadoEm: data(p.order_date),
    pagoEm: data(p.approved_date),
    comissao: produtor ? numero(produtor.value) : undefined,
    tipoOferta: p.is_order_bump ? "orderbump" : undefined,
    raw: body,
  });
}

// ---------- Kiwify ----------
// { order_id, order_status, webhook_event_type, payment_method, Product, Customer, Commissions (centavos), TrackingParameters }
function kiwify(body: any): VendaNormalizada {
  const c = body.Customer || {};
  const com = body.Commissions || {};
  const t = body.TrackingParameters || {};
  return finalizar({
    plataforma: "kiwify",
    id: body.order_id || body.order_ref,
    evento: texto(body.webhook_event_type),
    status: statusPadrao(body.order_status, body.webhook_event_type),
    metodo: metodoPadrao(body.payment_method),
    valorReais: deCentavos(pega(com, "charge_amount", "product_base_price")),
    taxas: com.kiwify_fee !== undefined ? deCentavos(com.kiwify_fee) : undefined,
    comissao: com.my_commission !== undefined ? deCentavos(com.my_commission) : undefined,
    produto: pega(body, "Product.product_name"),
    cliente: { nome: c.full_name || c.first_name, email: c.email, telefone: telefone(c.mobile), cidade: c.city, estado: c.state },
    pixCodigo: texto(body.pix_code),
    pixLink: texto(body.boleto_URL),
    origem: origemDe(t),
    criadoEm: data(body.created_at),
    pagoEm: data(body.approved_date),
    raw: body,
  });
}

// ---------- Eduzz ----------
// Webhook novo: { id, event: "myeduzz.invoice_paid", data: { id, status, buyer, items, price, paymentMethod, utm } }
// Postback antigo (formulário): trans_cod, trans_status (número), trans_value, cus_*, product_name, utm_*
const EDUZZ_STATUS: Record<string, string> = {
  "1": "waiting_payment", "3": "paid", "4": "canceled", "6": "refund_requested", "7": "refunded",
  "9": "canceled", "10": "canceled", "11": "waiting_payment", "15": "waiting_payment",
};
function eduzz(body: any): VendaNormalizada {
  if (body.trans_cod !== undefined) {
    const st = String(body.trans_status ?? "");
    return finalizar({
      plataforma: "eduzz",
      id: body.trans_cod,
      evento: texto(body.event_name || body.trans_status_name),
      status: EDUZZ_STATUS[st] || statusPadrao(body.trans_status_name, st),
      metodo: metodoPadrao(body.trans_paymentmethod_name || body.trans_paymentmethod),
      valorReais: numero(body.trans_paid || body.trans_value),
      produto: texto(body.product_name || body.trans_items?.[0]?.name),
      cliente: {
        nome: body.cus_name,
        email: body.cus_email,
        telefone: telefone(body.cus_cel || body.cus_tel),
        cidade: body.cus_address_city,
        estado: body.cus_address_state,
      },
      pixLink: texto(body.trans_bankslip || body.billet_url),
      origem: origemDe({
        utm_source: body.utm_source, utm_medium: body.utm_medium, utm_campaign: body.utm_campaign,
        utm_content: body.utm_content, utm_term: body.utm_term, sck: body.sck || body.tracker, src: body.src,
      }),
      criadoEm: data(body.trans_createdate),
      pagoEm: data(body.trans_paiddate),
      raw: body,
    });
  }
  const d = body.data || body;
  const b = d.buyer || d.customer || {};
  const utm = d.utm || d.tracking || {};
  return finalizar({
    plataforma: "eduzz",
    id: d.id || body.id,
    evento: texto(body.event),
    status: statusPadrao(d.status, body.event),
    metodo: metodoPadrao(d.paymentMethod || d.payment_method || pega(d, "payment.method")),
    valorReais: numero(pega(d, "paid.value", "price.value", "total.value", "amount")),
    produto: texto(pega(d, "items.0.name", "product.name")),
    cliente: {
      nome: b.name,
      email: b.email,
      telefone: telefone(b.cellphone || b.phone),
      cidade: pega(b, "address.city"),
      estado: pega(b, "address.state"),
    },
    origem: origemDe({
      utm_source: utm.source || utm.utm_source, utm_medium: utm.medium || utm.utm_medium,
      utm_campaign: utm.campaign || utm.utm_campaign, utm_content: utm.content || utm.utm_content,
      utm_term: utm.term || utm.utm_term, sck: utm.sck, src: utm.src,
    }),
    criadoEm: data(d.createdAt || d.created_at),
    pagoEm: data(d.paidAt || d.paid_at),
    raw: body,
  });
}

// ---------- Monetizze (postback) ----------
// { chave_unica, tipoPostback: { codigo, descricao }, venda: { codigo, status, formaPagamento, valor, ... }, produto, comprador }
function monetizze(body: any): VendaNormalizada {
  const v = body.venda || {};
  const c = body.comprador || {};
  return finalizar({
    plataforma: "monetizze",
    id: v.codigo || body.codigo_venda,
    evento: texto(pega(body, "tipoPostback.descricao", "tipoPostback.codigo")),
    status: statusPadrao(v.status, pega(body, "tipoPostback.descricao")),
    metodo: metodoPadrao(v.formaPagamento || v.forma_pagamento),
    valorReais: numero(v.valorRecebido || v.valor),
    produto: texto(pega(body, "produto.nome")),
    cliente: { nome: c.nome, email: c.email, telefone: telefone(c.telefone), cidade: c.cidade, estado: c.estado },
    pixLink: texto(v.linkBoleto || v.link_boleto),
    origem: origemDe({
      utm_source: v.utm_source, utm_medium: v.utm_medium, utm_campaign: v.utm_campaign, utm_content: v.utm_content,
      utm_term: v.utm_term, src: v.src, sck: v.sck,
    }),
    criadoEm: data(v.dataInicio),
    pagoEm: data(v.dataFinalizada),
    comissao: numero(pega(body, "comissoes.0.comissao")) || undefined,
    raw: body,
  });
}

// ---------- Braip (postback) ----------
// { basic_authentication, type, trans_key, trans_status, trans_value (centavos), trans_payment, product_name, client_*, meta }
function braip(body: any): VendaNormalizada {
  const valor = pega(body, "trans_total_value", "trans_value");
  return finalizar({
    plataforma: "braip",
    id: body.trans_key,
    evento: texto(body.type),
    status: statusPadrao(body.trans_status),
    metodo: metodoPadrao(body.trans_payment_name || body.trans_payment),
    // A Braip manda inteiro em centavos (9700 = R$ 97,00); se vier com casas decimais, já está em reais.
    valorReais: /[.,]/.test(String(valor ?? "")) ? numero(valor) : deCentavos(valor),
    produto: texto(body.product_name),
    cliente: {
      nome: body.client_name,
      email: body.client_email,
      telefone: telefone(body.client_cel),
      cidade: body.client_address_city,
      estado: body.client_address_state,
    },
    pixCodigo: texto(body.pix_code || body.trans_pix_code),
    pixLink: texto(body.billet_url || body.trans_billet_url),
    origem: origemDe({
      utm_source: acha(body, ["utm_source"]), utm_medium: acha(body, ["utm_medium"]), utm_campaign: acha(body, ["utm_campaign"]),
      utm_content: acha(body, ["utm_content"]), utm_term: acha(body, ["utm_term"]), src: acha(body, ["src"]), sck: acha(body, ["sck"]),
    }),
    criadoEm: data(body.trans_createdate),
    pagoEm: data(body.trans_updatedate),
    comissao: body.commission !== undefined ? deCentavos(body.commission) : undefined,
    raw: body,
  });
}

// ---------- Perfect Pay ----------
// { token, code, sale_amount, sale_status_enum, sale_status_detail, payment_type_enum, product, customer, metadata }
const PERFECTPAY_STATUS: Record<string, string> = {
  "1": "waiting_payment", "2": "paid", "3": "waiting_payment", "4": "chargeback", "5": "refused", "6": "canceled",
  "7": "refunded", "8": "paid", "9": "chargeback", "10": "paid", "11": "refused", "12": "waiting_payment", "13": "canceled",
};
const PERFECTPAY_METODO: Record<string, string> = { "1": "credit_card", "2": "boleto", "4": "credit_card", "6": "credit_card", "7": "pix" };
function perfectpay(body: any): VendaNormalizada {
  const c = body.customer || {};
  const m = body.metadata || {};
  const st = String(body.sale_status_enum ?? "");
  return finalizar({
    plataforma: "perfectpay",
    id: body.code,
    evento: texto(body.sale_status_detail || body.sale_status_enum_key),
    status: statusPadrao(body.sale_status_detail, body.sale_status_enum_key) || PERFECTPAY_STATUS[st] || "",
    metodo: metodoPadrao(body.payment_type_enum_key) || PERFECTPAY_METODO[String(body.payment_type_enum ?? "")] || "",
    valorReais: numero(body.sale_amount),
    produto: texto(pega(body, "product.name", "plan.name")),
    cliente: {
      nome: c.full_name,
      email: c.email,
      telefone: telefone(c.phone_area_code, c.phone_number),
      cidade: c.city,
      estado: c.state,
    },
    pixCodigo: texto(body.pix_code || pega(body, "pix.qr_code")),
    pixLink: texto(body.billet_url),
    origem: origemDe({
      utm_source: m.utm_source, utm_medium: m.utm_medium, utm_campaign: m.utm_campaign, utm_content: m.utm_content,
      utm_term: m.utm_term, src: m.src, sck: m.sck || m.utm_perfect,
    }),
    criadoEm: data(body.date_created),
    pagoEm: data(body.date_approved),
    comissao: body.commission !== undefined ? numero(pega(body, "commission.0.commission_amount", "commission")) || undefined : undefined,
    raw: body,
  });
}

// ---------- Ticto ----------
// { status, token, payment_method, order: { hash, paid_amount (centavos) }, item, customer, tracking / query_params }
function ticto(body: any): VendaNormalizada {
  const c = body.customer || {};
  const o = body.order || {};
  const tel = c.phone || {};
  const tr = body.tracking || {};
  return finalizar({
    plataforma: "ticto",
    id: o.hash || o.transaction_hash || body.transaction_hash,
    evento: texto(body.status),
    status: statusPadrao(body.status),
    metodo: metodoPadrao(body.payment_method),
    valorReais: deCentavos(pega(o, "paid_amount", "amount") ?? body.amount),
    produto: texto(pega(body, "item.product_name", "product.name", "item.offer_name")),
    cliente: {
      nome: c.name,
      email: c.email,
      telefone: typeof tel === "object" ? telefone(tel.ddi, tel.ddd, tel.number) : telefone(tel),
      cidade: pega(c, "address.city"),
      estado: pega(c, "address.state"),
    },
    pixCodigo: texto(pega(body, "pix_qr_code", "pix_code", "order.pix_qr_code")),
    pixLink: texto(pega(body, "pix_url", "bank_slip_url")),
    origem: origemDe({
      utm_source: tr.utm_source, utm_medium: tr.utm_medium, utm_campaign: tr.utm_campaign, utm_content: tr.utm_content,
      utm_term: tr.utm_term, src: tr.src, sck: tr.sck,
    }),
    criadoEm: data(o.created_at),
    pagoEm: data(o.paid_at),
    raw: body,
  });
}

const TRADUTORES: Record<Exclude<Plataforma, "cakto">, (b: any) => VendaNormalizada> = {
  hotmart, kiwify, eduzz, monetizze, braip, perfectpay, ticto,
};

// Reconhece a plataforma pelo formato do corpo (para quem usa só /webhook).
export function detectarPlataforma(body: any): Plataforma | undefined {
  if (!body || typeof body !== "object") return undefined;
  if (typeof body.event === "string" && body.data !== undefined && "secret" in body) return "cakto";
  if (body.data?.purchase || /^PURCHASE_/.test(String(body.event || ""))) return "hotmart";
  if (body.order_id && (body.webhook_event_type || body.Customer || body.order_status)) return "kiwify";
  if (body.trans_cod !== undefined || /^myeduzz\./.test(String(body.event || ""))) return "eduzz";
  if (body.venda && (body.comprador || body.chave_unica)) return "monetizze";
  if (body.trans_key !== undefined) return "braip";
  if (body.sale_status_enum !== undefined) return "perfectpay";
  if (body.order?.hash || (body.token && body.item && body.customer)) return "ticto";
  return undefined;
}

export function traduzir(plataforma: Exclude<Plataforma, "cakto">, body: any): VendaNormalizada {
  return TRADUTORES[plataforma](body || {});
}

// ---------- Autenticação ----------
// Cada plataforma manda um token próprio. Configure <PLATAFORMA>_WEBHOOK_TOKEN no servidor
// (ex.: HOTMART_WEBHOOK_TOKEN = o "hottok"). Sem a variável, o webhook é aceito com aviso no log.

const CAMPOS_TOKEN: Record<Exclude<Plataforma, "cakto">, { headers: string[]; corpo: string[] }> = {
  hotmart: { headers: ["x-hotmart-hottok"], corpo: ["hottok"] },
  kiwify: { headers: [], corpo: [] }, // assinatura HMAC no ?signature=
  eduzz: { headers: ["x-signature", "x-eduzz-signature"], corpo: ["api_key", "edz_api_key", "key"] },
  monetizze: { headers: [], corpo: ["chave_unica"] },
  braip: { headers: [], corpo: ["basic_authentication"] },
  perfectpay: { headers: [], corpo: ["token"] },
  ticto: { headers: [], corpo: ["token"] },
};

const avisado = new Set<string>();
function iguais(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function variavelDoToken(p: Plataforma) {
  return p === "cakto" ? "CAKTO_WEBHOOK_SECRET" : `${p.toUpperCase()}_WEBHOOK_TOKEN`;
}

export function webhookAutentico(
  p: Exclude<Plataforma, "cakto">,
  req: { headers: Record<string, any>; query: Record<string, any>; body: any; rawBody?: Buffer },
  segredoInformado?: string | null // undefined = variável do servidor; ""/null = conta sem token (aceita)
): boolean {
  const segredo = segredoInformado === undefined ? process.env[variavelDoToken(p)] : segredoInformado;
  if (!segredo) {
    if (segredoInformado === undefined && !avisado.has(p)) {
      console.warn(`⚠️ ${variavelDoToken(p)} não configurado: webhook da ${NOMES[p]} aceito sem validar a origem.`);
      avisado.add(p);
    }
    return true;
  }
  if (p === "kiwify") {
    const assinatura = String(req.query.signature || "");
    if (!assinatura || !req.rawBody) return false;
    const esperado = crypto.createHmac("sha1", segredo).update(req.rawBody).digest("hex");
    return iguais(assinatura, esperado);
  }
  const campos = CAMPOS_TOKEN[p];
  const recebidos = [
    ...campos.headers.map((h) => req.headers[h]),
    ...campos.corpo.map((c) => acha(req.body, [c])),
    req.query.token,
  ].filter((v) => !vazio(v));
  return recebidos.some((v) => iguais(String(v), segredo));
}
