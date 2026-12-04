import { model, Schema } from "mongoose";

// Coleções de apoio do Trackcash: alertas, notificações push, resumos diários, regras e histórico de ações.
// contaId nulo = dono do servidor (mesma convenção de Visita/Pedido/Gasto).

const AlertaSchema = new Schema(
  {
    contaId: { type: String, default: null },
    chave: String, // estável por problema (ex.: "gasto-sem-venda:2026-12-04"); não repete enquanto aberto
    tipo: String, // gasto_sem_venda, webhook_parado, script_parado, pix_queda, cpa_limite, reembolso_alto, meta_erro, fadiga, regra
    nivel: { type: String, enum: ["info", "atencao", "critico"], default: "atencao" },
    titulo: String,
    detalhe: String,
    alvo: { plataforma: String, nivel: String, id: String, nome: String },
    resolvidoEm: Date,
    lidoEm: Date,
    silenciado: Boolean, // fechado pelo cliente com o problema ainda ativo: não reabre até o problema sumir
  },
  { timestamps: true }
);
AlertaSchema.index({ contaId: 1, chave: 1, resolvidoEm: 1 });
AlertaSchema.index({ contaId: 1, createdAt: -1 });
export const AlertaModel = model("TrackcashAlerta", AlertaSchema);

// Inscrição de Web Push de um navegador/celular.
const PushSchema = new Schema(
  {
    contaId: { type: String, default: null },
    endpoint: { type: String, unique: true },
    chaves: { p256dh: String, auth: String },
    userAgent: String,
  },
  { timestamps: true }
);
export const PushModel = model("TrackcashPush", PushSchema);

// Resumo do dia (com o diagnóstico da IA quando o plano tem).
const RelatorioSchema = new Schema(
  {
    contaId: { type: String, default: null },
    data: String, // AAAA-MM-DD do dia resumido
    texto: String,
    numeros: Schema.Types.Mixed,
    ia: Schema.Types.Mixed, // { resumo, destaques[], sugestoes[] }
    enviadoPor: [String],
    enviadoEm: Date, // resumo da manhã já processado (enviado ou desligado pelo cliente)
  },
  { timestamps: true }
);
RelatorioSchema.index({ contaId: 1, data: 1 }, { unique: true });
export const RelatorioModel = model("TrackcashRelatorio", RelatorioSchema);

// Regra automática: "se <métrica> <operador> <valor> na <janela>, então <ação>".
const RegraSchema = new Schema(
  {
    contaId: { type: String, default: null },
    nome: String,
    ativa: { type: Boolean, default: true },
    nivel: { type: String, enum: ["campanha", "conjunto", "anuncio"], default: "anuncio" },
    metrica: { type: String, enum: ["cpa", "roas", "gasto", "vendas", "lucro", "ctr"] },
    operador: { type: String, enum: [">", ">=", "<", "<="] },
    valor: Number,
    janela: { type: String, enum: ["hoje", "3d", "7d"], default: "hoje" },
    gastoMinimo: { type: Number, default: 0 }, // só julga depois de gastar isto
    acao: { type: String, enum: ["avisar", "pausar", "aumentar_orcamento", "reduzir_orcamento"], default: "avisar" },
    percentual: { type: Number, default: 20 }, // para as ações de orçamento
    disparos: { type: Schema.Types.Mixed, default: {} }, // { "<alvoId>": "AAAA-MM-DD" } — uma vez por dia por alvo
    ultimaExecucao: Date,
  },
  { timestamps: true, minimize: false }
);
export const RegraModel = model("TrackcashRegra", RegraSchema);

// Tudo o que o Trackcash fez nas contas de anúncio (regra, sugestão aplicada ou clique no painel).
const AcaoSchema = new Schema(
  {
    contaId: { type: String, default: null },
    origem: { type: String, enum: ["regra", "sugestao", "painel"] },
    acao: String,
    plataforma: { type: String, default: "meta" },
    alvo: { nivel: String, id: String, nome: String },
    detalhe: String,
    ok: Boolean,
    erro: String,
  },
  { timestamps: true }
);
AcaoSchema.index({ contaId: 1, createdAt: -1 });
export const AcaoModel = model("TrackcashAcao", AcaoSchema);

// Uso da IA por conta e dia (limite diário do assistente) e respostas guardadas (análise de criativos).
const UsoIASchema = new Schema(
  {
    contaId: { type: String, default: null },
    data: String,
    mensagens: { type: Number, default: 0 },
    cache: Schema.Types.Mixed, // { criativos: {...} }
  },
  { timestamps: true }
);
UsoIASchema.index({ contaId: 1, data: 1 }, { unique: true });
export const UsoIAModel = model("TrackcashUsoIA", UsoIASchema);

// Configuração do servidor que precisa persistir (ex.: chaves VAPID geradas no primeiro uso).
const ConfigSchema = new Schema({ chave: { type: String, unique: true }, valor: Schema.Types.Mixed }, { timestamps: true });
export const ConfigModel = model("TrackcashConfig", ConfigSchema);
