import { model, Schema } from "mongoose";

// Visita registrada pelo script de rastreio (t.js) instalado na página de vendas.
// O "vid" é o id do visitante; ele vai para o checkout no parâmetro sck e volta no webhook.
const VisitaSchema = new Schema(
  {
    vid: { type: String, index: true, unique: true },
    utm_source: String,
    utm_medium: String,
    utm_campaign: String,
    utm_content: String,
    utm_term: String,
    fbclid: String,
    gclid: String,
    ttclid: String,
    fbc: String,
    fbp: String,
    ip: String,
    userAgent: String,
    primeiraPagina: String,
    ultimaPagina: String,
    referrer: String,
    paginas: { type: Number, default: 0 },
    cliquesCheckout: { type: Number, default: 0 },
  },
  { timestamps: true }
);
export const VisitaModel = model("RastreioVisita", VisitaSchema);

export const STATUS_PEDIDO = ["pendente", "aprovado", "recusado", "cancelado", "reembolsado", "chargeback"] as const;
export type StatusPedido = (typeof STATUS_PEDIDO)[number];

// Um pedido por id do gateway, com o status mais recente e a origem (UTMs) da venda.
const PedidoSchema = new Schema(
  {
    pedidoId: { type: String, index: true, unique: true },
    plataforma: String,
    status: { type: String, enum: STATUS_PEDIDO, index: true },
    statusOriginal: String,
    metodo: String,
    valor: Number, // valor cobrado (R$)
    taxas: Number, // taxas do gateway (R$), quando o gateway informa
    produto: String,
    tipoOferta: String, // main, orderbump, upsell, downsell
    clienteEmail: String,
    // Origem
    utm_source: String,
    utm_medium: String,
    utm_campaign: String,
    utm_content: String,
    utm_term: String,
    sck: String,
    src: String,
    fbc: String,
    fbp: String,
    // Ids/nomes extraídos do padrão "nome|id" das UTMs dinâmicas da Meta
    campanhaId: { type: String, index: true },
    campanhaNome: String,
    conjuntoId: { type: String, index: true },
    conjuntoNome: String,
    anuncioId: { type: String, index: true },
    anuncioNome: String,
    posicionamento: String,
    // Localização (endereço do checkout ou DDD do telefone)
    pais: String,
    estado: String, // UF
    cidade: String,
    localPor: String, // endereco | ddd | ddi
    criadoEm: { type: Date, index: true },
    pagoEm: Date,
  },
  { timestamps: true }
);
export const PedidoModel = model("RastreioPedido", PedidoSchema);

// Gasto diário por anúncio, puxado da Marketing API da Meta.
const GastoSchema = new Schema(
  {
    data: { type: String, index: true }, // AAAA-MM-DD no fuso da conta de anúncios
    plataforma: { type: String, default: "meta" },
    campanhaId: String,
    campanhaNome: String,
    conjuntoId: String,
    conjuntoNome: String,
    anuncioId: String,
    anuncioNome: String,
    gasto: Number,
    impressoes: Number,
    cliques: Number,
    cliquesLink: Number,
    checkouts: Number, // initiate_checkout segundo a Meta
    visualizacoes: Number, // landing_page_view segundo a Meta
  },
  { timestamps: true }
);
GastoSchema.index({ plataforma: 1, data: 1, anuncioId: 1 }, { unique: true });
export const GastoModel = model("RastreioGasto", GastoSchema);
