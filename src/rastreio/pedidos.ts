import { PedidoModel, VisitaModel } from "./models";
import { localDaVenda } from "./local";
import { destrinchar, extrairOrigem, podeTrocarStatus, statusDoPedido } from "./atribuicao";
import type { VendaNormalizada } from "../jarvis/webhook-vendas";

function data(v: any): Date | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  return isNaN(d.getTime()) ? undefined : d;
}

function numero(v: any): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
}

// Grava/atualiza o pedido no rastreio a partir de qualquer evento de venda.
// Retorna a visita ligada ao pedido (se houver) para enriquecer o evento de compra da Meta.
// contaId nulo = venda do dono do servidor; senão, do cliente Trackcash dono da chave do webhook.
export async function registrarPedido(v: VendaNormalizada, contaId: string | null = null) {
  if (!v.orderId || v.evento === "checkout_abandonment") return null;
  const raw = v.raw || {};
  // O que o tradutor da plataforma já achou vale mais que a busca genérica no payload.
  const origem = { ...extrairOrigem(raw), ...(v.origem || {}) };

  // O sck é o id do visitante que o script colocou no link do checkout: completa o que faltar.
  const visita = origem.sck ? await VisitaModel.findOne({ vid: origem.sck, contaId }).lean() : null;
  if (visita) {
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbc", "fbp"] as const) {
      if (!origem[k] && (visita as any)[k]) origem[k] = (visita as any)[k];
    }
  }

  const status = statusDoPedido(v.status, v.evento);
  const existente = await PedidoModel.findOne({ pedidoId: v.orderId, contaId }).lean();
  const trocar = podeTrocarStatus(existente?.status ?? undefined, status);

  const campos: Record<string, any> = {
    plataforma: v.plataforma,
    metodo: v.metodo || existente?.metodo,
    valor: v.valorReais || existente?.valor,
    taxas: v.taxas ?? numero(raw.fees) ?? existente?.taxas,
    produto: v.produto || existente?.produto,
    tipoOferta: v.tipoOferta || raw.offer_type || existente?.tipoOferta,
    clienteEmail: v.cliente.email ? String(v.cliente.email).toLowerCase().trim() : existente?.clienteEmail,
    criadoEm: existente?.criadoEm || v.criadoEm || data(raw.createdAt || raw.created_at) || new Date(),
    pagoEm: v.pagoEm || data(raw.paidAt || raw.paid_at || raw.approved_date) || existente?.pagoEm,
  };
  if (trocar) {
    campos.status = status;
    campos.statusOriginal = v.status || v.evento;
    if (status === "aprovado" && !campos.pagoEm) campos.pagoEm = new Date();
  }
  if (!existente?.pais) Object.assign(campos, localDaVenda(raw, v.cliente));
  if (visita?.canal === "whatsapp" && !existente?.canal) campos.canal = "whatsapp";
  // Origem: grava só o que ainda não existe (o primeiro evento com UTM manda).
  const temOrigem = Object.values(origem).some(Boolean);
  if (temOrigem && !existente?.utm_source && !existente?.utm_campaign) {
    Object.assign(campos, origem, destrinchar(origem));
  }

  await PedidoModel.updateOne({ pedidoId: v.orderId, contaId }, { $set: campos }, { upsert: true });
  return { origem, visita, jaAprovado: existente?.status === "aprovado", statusAnterior: existente?.status, novoStatus: trocar ? status : existente?.status, campanha: campos.campanhaNome || existente?.campanhaNome };
}
