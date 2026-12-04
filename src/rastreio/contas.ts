import crypto from "crypto";
import { model, Schema } from "mongoose";
import { config } from "../jarvis/config";

// Contas dos clientes que assinam o Trackcash. O dono do servidor não tem conta:
// entra com o JARVIS_API_TOKEN e vê os dados com contaId nulo.

export const PLANOS = ["essencial", "pro"] as const;
export type Plano = (typeof PLANOS)[number];
export const STATUS_CONTA = ["ativa", "atrasada", "cancelada"] as const;
export type StatusConta = (typeof STATUS_CONTA)[number];

export const RECURSOS: Record<Plano, { contasAnuncio: number; globo: boolean; funil: boolean; capi: boolean }> = {
  essencial: { contasAnuncio: 1, globo: false, funil: false, capi: false },
  pro: { contasAnuncio: 5, globo: true, funil: true, capi: true },
};
export const RECURSOS_DONO = { contasAnuncio: Infinity, globo: true, funil: true, capi: true };

const ContaSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    nome: String,
    senhaHash: String,
    sessaoVersao: { type: Number, default: 1 }, // muda ao trocar a senha: derruba as sessões antigas
    plano: { type: String, enum: PLANOS, default: "essencial" },
    status: { type: String, enum: STATUS_CONTA, default: "ativa", index: true },
    chave: { type: String, required: true, unique: true }, // vai no script e nos webhooks do cliente
    assinaturaId: { type: String, index: true },
    testeAte: Date, // fim do teste grátis (a Cakto cobra a 1ª mensalidade nesse dia)
    ultimoEvento: String, // último evento de cobrança recebido da Cakto
    ultimoEventoEm: Date,
    conviteHash: String, // sha256 do link de convite/redefinição de senha
    conviteExpira: Date,
    meta: {
      accessToken: String,
      adAccountIds: { type: [String], default: [] },
      pixelId: String,
      capiToken: String, // opcional: token da API de Conversões; sem ele usa o accessToken
      ultimaSincronia: Date,
      ultimoErro: String,
      ultimoErroCapi: String,
    },
    // Token/segredo que cada plataforma de vendas mostra na tela do webhook (opcional).
    tokens: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false }
);
export const ContaModel = model("TrackcashConta", ContaSchema);
export type Conta = any;

export const novaChave = () => crypto.randomBytes(12).toString("base64url").replace(/[-_]/g, "x").toLowerCase();
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

// ---------- Senha ----------

export function hashSenha(senha: string) {
  const sal = crypto.randomBytes(16).toString("hex");
  const h = crypto.scryptSync(senha, sal, 64).toString("hex");
  return `scrypt$${sal}$${h}`;
}

export function senhaConfere(senha: string, hash?: string | null) {
  if (!hash) return false;
  const [tipo, sal, h] = hash.split("$");
  if (tipo !== "scrypt" || !sal || !h) return false;
  const a = crypto.scryptSync(senha, sal, 64);
  const b = Buffer.from(h, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function senhaFraca(senha: any) {
  return typeof senha !== "string" || senha.length < 8 ? "A senha precisa ter pelo menos 8 caracteres." : null;
}

// ---------- Sessão (token assinado, sem tabela) ----------

function segredoSessao() {
  return process.env.SESSAO_SEGREDO || config.apiToken || "";
}

const DIAS_SESSAO = 30;

export function criarSessao(conta: Conta) {
  const segredo = segredoSessao();
  if (!segredo) throw new Error("Defina SESSAO_SEGREDO (ou JARVIS_API_TOKEN) no servidor.");
  const exp = Math.floor(Date.now() / 1000) + DIAS_SESSAO * 86400;
  const corpo = `${conta._id}.${exp}.${conta.sessaoVersao || 1}`;
  const assinatura = crypto.createHmac("sha256", segredo).update(corpo).digest("base64url");
  return `${corpo}.${assinatura}`;
}

export async function contaDaSessao(token: string): Promise<Conta | null> {
  const segredo = segredoSessao();
  const partes = String(token || "").split(".");
  if (!segredo || partes.length !== 4) return null;
  const [id, exp, versao, assinatura] = partes;
  const certa = crypto.createHmac("sha256", segredo).update(`${id}.${exp}.${versao}`).digest("base64url");
  if (assinatura.length !== certa.length || !crypto.timingSafeEqual(Buffer.from(assinatura), Buffer.from(certa))) return null;
  if (Number(exp) < Date.now() / 1000 || !/^[a-f0-9]{24}$/.test(id)) return null;
  const conta = await ContaModel.findById(id).lean();
  if (!conta || String(conta.sessaoVersao || 1) !== versao) return null;
  return conta;
}

// ---------- Convite / redefinição de senha ----------

export async function gerarConvite(contaId: any, dias = 7) {
  const token = crypto.randomBytes(24).toString("base64url");
  await ContaModel.updateOne({ _id: contaId }, { $set: { conviteHash: sha256(token), conviteExpira: new Date(Date.now() + dias * 86_400_000) } });
  return token;
}

export async function contaDoConvite(token: string) {
  if (!token || token.length < 20) return null;
  return ContaModel.findOne({ conviteHash: sha256(token), conviteExpira: { $gt: new Date() } });
}

export function urlPublica(fallback?: string) {
  return (process.env.RASTREIO_URL_PUBLICA || fallback || "").replace(/\/$/, "");
}

export const linkConvite = (base: string, token: string) => `${base}/r/painel#convite=${token}`;

// ---------- Busca pela chave (script e webhooks), com cache curto ----------

const cache = new Map<string, { conta: Conta | null; ate: number }>();

export async function contaDaChave(chave: string): Promise<Conta | null> {
  if (!chave || !/^[a-z0-9]{8,40}$/.test(chave)) return null;
  const c = cache.get(chave);
  if (c && c.ate > Date.now()) return c.conta;
  const conta = await ContaModel.findOne({ chave }).lean();
  cache.set(chave, { conta, ate: Date.now() + 60_000 });
  if (cache.size > 5000) cache.delete(cache.keys().next().value as string);
  return conta;
}

export function esquecerChave(chave?: string) {
  if (chave) cache.delete(chave);
}

export function recursosDe(conta: Conta | null) {
  return conta ? RECURSOS[(conta.plano as Plano) || "essencial"] : RECURSOS_DONO;
}

// O que o painel mostra da conta (sem segredos por inteiro).
export function contaPublica(conta: Conta) {
  const mascara = (v?: string) => (v ? "••••" + String(v).slice(-4) : "");
  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(conta.tokens || {})) if (v) tokens[k] = mascara(String(v));
  const recursos = recursosDe(conta);
  return {
    id: String(conta._id),
    email: conta.email,
    nome: conta.nome || "",
    plano: conta.plano,
    status: conta.status,
    testeAte: conta.testeAte && new Date(conta.testeAte) > new Date() ? conta.testeAte : null,
    chave: conta.chave,
    recursos: { ...recursos, contasAnuncio: recursos.contasAnuncio },
    meta: {
      accessToken: mascara(conta.meta?.accessToken),
      adAccountIds: conta.meta?.adAccountIds || [],
      pixelId: conta.meta?.pixelId || "",
      capiToken: mascara(conta.meta?.capiToken),
      ultimaSincronia: conta.meta?.ultimaSincronia || null,
      ultimoErro: conta.meta?.ultimoErro || "",
      ultimoErroCapi: conta.meta?.ultimoErroCapi || "",
    },
    tokens,
  };
}
