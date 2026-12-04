import crypto from "crypto";
import { model, Schema } from "mongoose";
import { config } from "../jarvis/config";

// Contas dos clientes que assinam o Trackcash. O dono do servidor não tem conta:
// entra com o JARVIS_API_TOKEN e vê os dados com contaId nulo.

export const PLANOS = ["essencial", "pro", "escala"] as const;
export type Plano = (typeof PLANOS)[number];
export const STATUS_CONTA = ["ativa", "atrasada", "cancelada"] as const;
export type StatusConta = (typeof STATUS_CONTA)[number];

export type Recursos = {
  contasAnuncio: number; // contas de anúncio por plataforma
  globo: boolean;
  funil: boolean;
  capi: boolean; // devolve as vendas para o Pixel (Meta), Google e TikTok
  ia: boolean; // assistente, diagnóstico do dia e análise de criativos
  regras: boolean; // regras automáticas (avisar e pausar)
  copiloto: boolean; // mexer no orçamento (regras e sugestões da IA)
  fadiga: boolean;
  whatsapp: boolean; // rastreio de vendas pelo WhatsApp
  google: boolean;
  tiktok: boolean;
  mcp: boolean; // conectar ChatGPT/Claude do cliente
  membros: number;
  projetos: number;
  relatorioCliente: boolean;
};

export const RECURSOS: Record<Plano, Recursos> = {
  essencial: {
    contasAnuncio: 1, globo: false, funil: false, capi: false, ia: false, regras: false, copiloto: false, fadiga: false,
    whatsapp: false, google: false, tiktok: false, mcp: false, membros: 0, projetos: 0, relatorioCliente: false,
  },
  pro: {
    contasAnuncio: 5, globo: true, funil: true, capi: true, ia: true, regras: true, copiloto: false, fadiga: true,
    whatsapp: true, google: true, tiktok: true, mcp: true, membros: 2, projetos: 0, relatorioCliente: false,
  },
  escala: {
    contasAnuncio: 20, globo: true, funil: true, capi: true, ia: true, regras: true, copiloto: true, fadiga: true,
    whatsapp: true, google: true, tiktok: true, mcp: true, membros: 10, projetos: 5, relatorioCliente: true,
  },
};
export const RECURSOS_DONO: Recursos = { ...RECURSOS.escala, contasAnuncio: Infinity, membros: 0, projetos: 0 };

const ContaSchema = new Schema(
  {
    // Projetos (plano Escala) não têm e-mail: quem entra é o dono da conta principal (donoId).
    email: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    donoId: { type: String, index: true },
    nomeProjeto: String,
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
    google: {
      refreshToken: String,
      customerIds: { type: [String], default: [] },
      conversao: String, // conversionActions/123 que recebe as compras (opcional)
      ultimaSincronia: Date,
      ultimoErro: String,
    },
    tiktok: {
      accessToken: String,
      advertiserIds: { type: [String], default: [] },
      pixelCode: String, // recebe as compras pela Events API (opcional)
      ultimaSincronia: Date,
      ultimoErro: String,
    },
    // Token/segredo que cada plataforma de vendas mostra na tela do webhook (opcional).
    tokens: { type: Schema.Types.Mixed, default: {} },
    // Custos que entram no lucro (substituem as variáveis RASTREIO_* do dono).
    custos: {
      impostoPct: { type: Number, default: 0 },
      taxaGatewayPct: { type: Number, default: 0 }, // quando a plataforma não informa a taxa
      custoPorVenda: { type: Number, default: 0 },
      coproducaoPct: { type: Number, default: 0 }, // comissão de coprodutor/afiliado sobre o valor
      produtos: { type: Schema.Types.Mixed, default: {} }, // { "Nome do produto": custo em R$ }
    },
    // Como o cliente quer ser avisado.
    avisos: {
      telefone: String, // WhatsApp (55 + DDD + número)
      email: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: true },
      push: { type: Boolean, default: true },
      resumoDiario: { type: Boolean, default: true },
      resumoHora: { type: Number, default: 8 },
      cpaMaximo: Number, // alerta quando um anúncio passar disso
      vendaPush: { type: Boolean, default: true }, // notificação a cada venda aprovada
      pixPush: { type: Boolean, default: false }, // notificação a cada Pix gerado
    },
    mcpHash: String, // sha256 da chave da API/MCP
    mcpFinal: String, // últimos 4 caracteres, para mostrar no painel
    relatorioHash: String, // link de relatório só leitura (plano Escala)
    membros: {
      type: [
        new Schema({
          email: { type: String, lowercase: true, trim: true },
          nome: String,
          papel: { type: String, enum: ["admin", "leitura"], default: "leitura" },
          senhaHash: String,
          sessaoVersao: { type: Number, default: 1 },
          conviteHash: String,
          conviteExpira: Date,
        }),
      ],
      default: [],
    },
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

// Token: "<contaId>[:<membroId>].<expira>.<versão>.<assinatura>". Membro da equipe entra com a própria senha.
export function criarSessao(conta: Conta, membro?: any) {
  const segredo = segredoSessao();
  if (!segredo) throw new Error("Defina SESSAO_SEGREDO (ou JARVIS_API_TOKEN) no servidor.");
  const exp = Math.floor(Date.now() / 1000) + DIAS_SESSAO * 86400;
  const id = membro ? `${conta._id}:${membro._id}` : String(conta._id);
  const corpo = `${id}.${exp}.${(membro || conta).sessaoVersao || 1}`;
  const assinatura = crypto.createHmac("sha256", segredo).update(corpo).digest("base64url");
  return `${corpo}.${assinatura}`;
}

export async function sessaoValida(token: string): Promise<{ conta: Conta; membro: any } | null> {
  const segredo = segredoSessao();
  const partes = String(token || "").split(".");
  if (!segredo || partes.length !== 4) return null;
  const [id, exp, versao, assinatura] = partes;
  const certa = crypto.createHmac("sha256", segredo).update(`${id}.${exp}.${versao}`).digest("base64url");
  if (assinatura.length !== certa.length || !crypto.timingSafeEqual(Buffer.from(assinatura), Buffer.from(certa))) return null;
  const [contaId, membroId] = id.split(":");
  if (Number(exp) < Date.now() / 1000 || !/^[a-f0-9]{24}$/.test(contaId)) return null;
  const conta: any = await ContaModel.findById(contaId).lean();
  if (!conta) return null;
  if (membroId) {
    const membro = (conta.membros || []).find((m: any) => String(m._id) === membroId);
    if (!membro || String(membro.sessaoVersao || 1) !== versao) return null;
    return { conta, membro };
  }
  if (String(conta.sessaoVersao || 1) !== versao) return null;
  return { conta, membro: null };
}

// Estado assinado para fluxos OAuth (Google): "<contaId>.<expira>.<assinatura>".
export function assinarEstado(contaId: string) {
  if (!segredoSessao()) throw new Error("Configure SESSAO_SEGREDO no servidor.");
  const exp = Math.floor(Date.now() / 1000) + 900;
  const corpo = `${contaId}.${exp}`;
  return `${corpo}.${crypto.createHmac("sha256", segredoSessao()).update("oauth:" + corpo).digest("base64url")}`;
}
export function lerEstado(estado: string): string | null {
  const [id, exp, sig] = String(estado || "").split(".");
  if (!id || !exp || !sig || Number(exp) < Date.now() / 1000) return null;
  const certa = crypto.createHmac("sha256", segredoSessao()).update(`oauth:${id}.${exp}`).digest("base64url");
  return sig.length === certa.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(certa)) ? id : null;
}

export async function contaDaSessao(token: string): Promise<Conta | null> {
  return (await sessaoValida(token))?.conta || null;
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

// Convite de membro da equipe: devolve a conta e o membro.
export async function gerarConviteMembro(contaId: any, membroId: any, dias = 7) {
  const token = crypto.randomBytes(24).toString("base64url");
  const conta: any = await ContaModel.findById(contaId);
  const m = conta?.membros?.find((x: any) => String(x._id) === String(membroId));
  if (!m) throw new Error("Membro não encontrado.");
  m.conviteHash = sha256(token);
  m.conviteExpira = new Date(Date.now() + dias * 86_400_000);
  await conta.save();
  return token;
}

export async function membroDoConvite(token: string) {
  if (!token || token.length < 20) return null;
  const hash = sha256(token);
  const conta: any = await ContaModel.findOne({ "membros.conviteHash": hash });
  const membro = conta?.membros?.find((m: any) => m.conviteHash === hash && m.conviteExpira && new Date(m.conviteExpira) > new Date());
  return membro ? { conta, membro } : null;
}

export const hashChave = sha256;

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

// Projetos (plano Escala) seguem o plano e a situação da conta principal. Fora do Escala eles param
// (ficam como cancelados: não coletam nem entram no painel) e voltam sozinhos se a conta voltar ao Escala.
export async function sincronizarProjetos(principal: Conta) {
  const plano = (principal.plano as Plano) || "essencial";
  const status = RECURSOS[plano]?.projetos ? principal.status : "cancelada";
  const projetos: any[] = await ContaModel.find({ donoId: String(principal._id) }).select("chave").lean();
  if (!projetos.length) return;
  await ContaModel.updateMany({ donoId: String(principal._id) }, { $set: { plano, status } });
  for (const p of projetos) esquecerChave(p.chave);
}

export function recursosDe(conta: Conta | null): Recursos {
  return conta ? RECURSOS[(conta.plano as Plano) || "essencial"] || RECURSOS.essencial : RECURSOS_DONO;
}

export const mascara = (v?: string) => (v ? "••••" + String(v).slice(-4) : "");

// O que o painel mostra da conta (sem segredos por inteiro).
export function contaPublica(conta: Conta, membro?: any) {
  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(conta.tokens || {})) if (v) tokens[k] = mascara(String(v));
  const recursos = recursosDe(conta);
  const av = conta.avisos || {};
  const cu = conta.custos || {};
  return {
    id: String(conta._id),
    email: conta.email || "",
    nome: conta.nome || "",
    nomeProjeto: conta.nomeProjeto || "",
    projeto: Boolean(conta.donoId),
    plano: conta.plano,
    status: conta.status,
    testeAte: conta.testeAte && new Date(conta.testeAte) > new Date() ? conta.testeAte : null,
    chave: conta.chave,
    recursos: { ...recursos, contasAnuncio: recursos.contasAnuncio },
    membro: membro ? { id: String(membro._id), email: membro.email, nome: membro.nome || "", papel: membro.papel } : null,
    meta: {
      accessToken: mascara(conta.meta?.accessToken),
      adAccountIds: conta.meta?.adAccountIds || [],
      pixelId: conta.meta?.pixelId || "",
      capiToken: mascara(conta.meta?.capiToken),
      ultimaSincronia: conta.meta?.ultimaSincronia || null,
      ultimoErro: conta.meta?.ultimoErro || "",
      ultimoErroCapi: conta.meta?.ultimoErroCapi || "",
    },
    google: {
      conectado: Boolean(conta.google?.refreshToken),
      customerIds: conta.google?.customerIds || [],
      conversao: conta.google?.conversao || "",
      ultimaSincronia: conta.google?.ultimaSincronia || null,
      ultimoErro: conta.google?.ultimoErro || "",
    },
    tiktok: {
      accessToken: mascara(conta.tiktok?.accessToken),
      advertiserIds: conta.tiktok?.advertiserIds || [],
      pixelCode: conta.tiktok?.pixelCode || "",
      ultimaSincronia: conta.tiktok?.ultimaSincronia || null,
      ultimoErro: conta.tiktok?.ultimoErro || "",
    },
    custos: {
      impostoPct: cu.impostoPct || 0,
      taxaGatewayPct: cu.taxaGatewayPct || 0,
      custoPorVenda: cu.custoPorVenda || 0,
      coproducaoPct: cu.coproducaoPct || 0,
      produtos: cu.produtos || {},
    },
    avisos: {
      telefone: av.telefone || "",
      email: av.email !== false,
      whatsapp: av.whatsapp !== false,
      push: av.push !== false,
      resumoDiario: av.resumoDiario !== false,
      resumoHora: av.resumoHora ?? 8,
      cpaMaximo: av.cpaMaximo || null,
      vendaPush: av.vendaPush !== false,
      pixPush: Boolean(av.pixPush),
    },
    mcp: conta.mcpHash ? mascara(conta.mcpFinal || "") : "",
    relatorioAtivo: Boolean(conta.relatorioHash),
    membros: (conta.membros || []).map((m: any) => ({
      id: String(m._id), email: m.email, nome: m.nome || "", papel: m.papel, ativo: Boolean(m.senhaHash),
    })),
    tokens,
  };
}
