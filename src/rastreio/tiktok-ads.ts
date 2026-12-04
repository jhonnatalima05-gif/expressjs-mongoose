import crypto from "crypto";
import { GastoModel } from "./models";
import type { Conta } from "./contas";

// TikTok Ads: gasto diário por anúncio (Reporting API) e compras pela Events API.
// O cliente cola o token de acesso do app TikTok for Business e os ids das contas (advertiser_id).
// O dono usa TIKTOK_ACCESS_TOKEN, TIKTOK_ADVERTISER_IDS e TIKTOK_PIXEL_CODE.

const BASE = () => process.env.TIKTOK_API_BASE || "https://business-api.tiktok.com/open_api/v1.3";
const sha = (v: string) => crypto.createHash("sha256").update(v.trim().toLowerCase()).digest("hex");

export function alvoTikTok(conta: Conta | null) {
  if (conta) return { token: conta.tiktok?.accessToken || "", contas: (conta.tiktok?.advertiserIds || []) as string[], pixel: conta.tiktok?.pixelCode || "" };
  return {
    token: process.env.TIKTOK_ACCESS_TOKEN || "",
    contas: (process.env.TIKTOK_ADVERTISER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
    pixel: process.env.TIKTOK_PIXEL_CODE || "",
  };
}
export const tiktokConfigurado = (conta: Conta | null) => {
  const a = alvoTikTok(conta);
  return Boolean(a.token && a.contas.length);
};

export async function sincronizarTikTok(conta: Conta | null, de: string, ate: string, limite = Infinity) {
  const alvo = alvoTikTok(conta);
  if (!tiktokConfigurado(conta)) return 0;
  const contaId = conta ? String(conta._id) : null;
  let total = 0;
  for (const adv of alvo.contas.slice(0, limite)) {
    for (let pagina = 1, paginas = 1; pagina <= paginas && pagina <= 20; pagina++) {
      const qs = new URLSearchParams({
        advertiser_id: adv,
        report_type: "BASIC",
        data_level: "AUCTION_AD",
        dimensions: JSON.stringify(["ad_id", "stat_time_day"]),
        metrics: JSON.stringify(["spend", "impressions", "clicks", "reach", "frequency", "campaign_id", "campaign_name", "adgroup_id", "adgroup_name", "ad_name"]),
        start_date: de,
        end_date: ate,
        page: String(pagina),
        page_size: "1000",
      });
      const resp = await fetch(`${BASE()}/report/integrated/get/?${qs}`, { headers: { "Access-Token": alvo.token } });
      const json: any = await resp.json().catch(() => ({}));
      if (!resp.ok || json.code !== 0) throw new Error(`TikTok API: ${json.message || resp.status}`);
      paginas = Number(json.data?.page_info?.total_page || 1);
      const ops = (json.data?.list || []).map((r: any) => {
        const m = r.metrics || {};
        return {
          updateOne: {
            filter: { contaId, plataforma: "tiktok", data: String(r.dimensions?.stat_time_day || "").slice(0, 10), anuncioId: String(r.dimensions?.ad_id) },
            update: {
              $set: {
                contaAnuncio: adv,
                campanhaId: String(m.campaign_id || ""),
                campanhaNome: m.campaign_name,
                conjuntoId: String(m.adgroup_id || ""),
                conjuntoNome: m.adgroup_name,
                anuncioNome: m.ad_name,
                gasto: Number(m.spend || 0),
                impressoes: Number(m.impressions || 0),
                cliques: Number(m.clicks || 0),
                cliquesLink: Number(m.clicks || 0),
                alcance: Number(m.reach || 0),
                frequencia: Number(m.frequency || 0),
              },
            },
            upsert: true,
          },
        };
      });
      if (ops.length) await GastoModel.bulkWrite(ops, { ordered: false });
      total += ops.length;
    }
  }
  return total;
}

// Compra para o Pixel do TikTok (Events API), com o ttclid guardado pelo script.
export async function enviarCompraTikTok(
  conta: Conta | null,
  c: { pedidoId: string; valor: number; email?: string; telefone?: string; ttclid?: string; ip?: string; userAgent?: string; pagina?: string }
) {
  const alvo = alvoTikTok(conta);
  if (!alvo.token || !alvo.pixel) return null;
  const resp = await fetch(`${BASE()}/event/track/`, {
    method: "POST",
    headers: { "Access-Token": alvo.token, "Content-Type": "application/json" },
    body: JSON.stringify({
      event_source: "web",
      event_source_id: alvo.pixel,
      data: [
        {
          event: "CompletePayment",
          event_time: Math.floor(Date.now() / 1000),
          event_id: c.pedidoId,
          user: {
            email: c.email ? sha(c.email) : undefined,
            phone: c.telefone ? sha("+" + c.telefone.replace(/\D/g, "")) : undefined,
            ttclid: c.ttclid,
            ip: c.ip,
            user_agent: c.userAgent,
          },
          page: c.pagina ? { url: c.pagina } : undefined,
          properties: { currency: "BRL", value: c.valor, content_type: "product" },
        },
      ],
    }),
  });
  const json: any = await resp.json().catch(() => ({}));
  if (!resp.ok || json.code !== 0) throw new Error(`TikTok Events API: ${json.message || resp.status}`);
  return json;
}
