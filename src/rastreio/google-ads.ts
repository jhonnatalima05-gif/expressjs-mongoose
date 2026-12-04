import crypto from "crypto";
import { GastoModel } from "./models";
import type { Conta } from "./contas";

// Google Ads: gasto diário por anúncio (Google Ads API) e envio das compras pelo gclid (conversões offline).
// O servidor precisa de um app OAuth do Google e de um developer token da Google Ads API:
//   GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_DEVELOPER_TOKEN
//   GOOGLE_ADS_LOGIN_CUSTOMER_ID (opcional: id da MCC sem traços), GOOGLE_ADS_API_VERSION (padrão v22)
// O dono pode usar GOOGLE_ADS_REFRESH_TOKEN + GOOGLE_ADS_CUSTOMER_IDS; os clientes conectam pelo botão do painel.

const env = () => ({
  clientId: process.env.GOOGLE_ADS_CLIENT_ID || "",
  clientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET || "",
  devToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "",
  versao: process.env.GOOGLE_ADS_API_VERSION || "v22",
  mcc: (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || "").replace(/\D/g, ""),
});

export const googleDisponivel = () => {
  const e = env();
  return Boolean(e.clientId && e.clientSecret && e.devToken);
};

export function alvoGoogle(conta: Conta | null) {
  if (conta) return { refresh: conta.google?.refreshToken || "", clientes: (conta.google?.customerIds || []) as string[], conversao: conta.google?.conversao || "" };
  return {
    refresh: process.env.GOOGLE_ADS_REFRESH_TOKEN || "",
    clientes: (process.env.GOOGLE_ADS_CUSTOMER_IDS || "").split(",").map((s) => s.replace(/\D/g, "")).filter(Boolean),
    conversao: process.env.GOOGLE_ADS_CONVERSAO || "",
  };
}
export const googleConfigurado = (conta: Conta | null) => {
  const a = alvoGoogle(conta);
  return googleDisponivel() && Boolean(a.refresh && a.clientes.length);
};

export function urlAutorizacao(estado: string, retorno: string) {
  const qs = new URLSearchParams({
    client_id: env().clientId,
    redirect_uri: retorno,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/adwords",
    access_type: "offline",
    prompt: "consent",
    state: estado,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${qs}`;
}

export async function trocarCodigo(codigo: string, retorno: string) {
  const e = env();
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: codigo, client_id: e.clientId, client_secret: e.clientSecret, redirect_uri: retorno, grant_type: "authorization_code" }),
  });
  const json: any = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.refresh_token) throw new Error(json.error_description || json.error || "O Google não devolveu o acesso. Tente de novo.");
  return json.refresh_token as string;
}

const tokens = new Map<string, { token: string; ate: number }>();
async function acesso(refresh: string) {
  const k = crypto.createHash("sha256").update(refresh).digest("hex");
  const c = tokens.get(k);
  if (c && c.ate > Date.now()) return c.token;
  const e = env();
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refresh, client_id: e.clientId, client_secret: e.clientSecret, grant_type: "refresh_token" }),
  });
  const json: any = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.access_token) throw new Error(`Google OAuth: ${json.error_description || json.error || resp.status}`);
  tokens.set(k, { token: json.access_token, ate: Date.now() + (Number(json.expires_in || 3600) - 300) * 1000 });
  return json.access_token as string;
}

async function api(refresh: string, caminho: string, corpo?: unknown) {
  const e = env();
  const cab: Record<string, string> = { Authorization: `Bearer ${await acesso(refresh)}`, "developer-token": e.devToken, "Content-Type": "application/json" };
  if (e.mcc) cab["login-customer-id"] = e.mcc;
  const resp = await fetch(`https://googleads.googleapis.com/${e.versao}/${caminho}`, { method: corpo ? "POST" : "GET", headers: cab, body: corpo ? JSON.stringify(corpo) : undefined });
  const json: any = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const erro = Array.isArray(json) ? json[0]?.error : json.error;
    throw new Error(`Google Ads API: ${erro?.message || resp.status}`);
  }
  return json;
}

export async function listarClientes(refresh: string): Promise<string[]> {
  const json = await api(refresh, "customers:listAccessibleCustomers");
  return (json.resourceNames || []).map((r: string) => r.split("/")[1]);
}

export async function sincronizarGoogle(conta: Conta | null, de: string, ate: string) {
  const alvo = alvoGoogle(conta);
  if (!googleConfigurado(conta)) return 0;
  const contaId = conta ? String(conta._id) : null;
  const query = `SELECT segments.date, campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, metrics.cost_micros, metrics.impressions, metrics.clicks FROM ad_group_ad WHERE segments.date BETWEEN '${de}' AND '${ate}' AND metrics.impressions > 0`;
  let total = 0;
  for (const cid of alvo.clientes) {
    const lotes = await api(alvo.refresh, `customers/${cid}/googleAds:searchStream`, { query });
    const ops: any[] = [];
    for (const lote of Array.isArray(lotes) ? lotes : [lotes]) {
      for (const r of lote.results || []) {
        const anuncioId = String(r.adGroupAd?.ad?.id || "");
        if (!anuncioId) continue;
        ops.push({
          updateOne: {
            filter: { contaId, plataforma: "google", data: r.segments.date, anuncioId },
            update: {
              $set: {
                contaAnuncio: cid,
                campanhaId: String(r.campaign?.id || ""),
                campanhaNome: r.campaign?.name,
                conjuntoId: String(r.adGroup?.id || ""),
                conjuntoNome: r.adGroup?.name,
                anuncioNome: r.adGroupAd?.ad?.name || `Anúncio ${anuncioId}`,
                gasto: Number(r.metrics?.costMicros || 0) / 1e6,
                impressoes: Number(r.metrics?.impressions || 0),
                cliques: Number(r.metrics?.clicks || 0),
                cliquesLink: Number(r.metrics?.clicks || 0),
              },
            },
            upsert: true,
          },
        });
      }
    }
    if (ops.length) await GastoModel.bulkWrite(ops, { ordered: false });
    total += ops.length;
  }
  return total;
}

// Conversão offline pelo gclid (o clique do anúncio guardado pelo script na visita).
export async function enviarConversaoGoogle(conta: Conta | null, c: { gclid: string; valor: number; quando: Date; pedidoId: string }) {
  const alvo = alvoGoogle(conta);
  if (!googleConfigurado(conta) || !alvo.conversao || !c.gclid) return null;
  // Aceita o nome completo (customers/1/conversionActions/2), "conversionActions/2" ou só o id da ação.
  const acao = /^customers\/\d+\/conversionActions\/\d+$/.test(alvo.conversao)
    ? alvo.conversao
    : `customers/${alvo.clientes[0]}/conversionActions/${(alvo.conversao.split("/").pop() || "").replace(/\D/g, "")}`;
  const cid = acao.split("/")[1];
  const quando = new Date(c.quando.getTime() - 3 * 3_600_000).toISOString().replace("T", " ").slice(0, 19) + "-03:00";
  return api(alvo.refresh, `customers/${cid}:uploadClickConversions`, {
    conversions: [{ gclid: c.gclid, conversionAction: acao, conversionDateTime: quando, conversionValue: c.valor, currencyCode: "BRL", orderId: c.pedidoId }],
    partialFailure: true,
  });
}
