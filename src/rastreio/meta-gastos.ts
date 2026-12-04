import { config } from "../jarvis/config";
import { GastoModel } from "./models";
import { ContaModel, recursosDe, type Conta } from "./contas";

// Puxa o gasto diário por ANÚNCIO da Marketing API e grava (upsert) no banco.

// Sem conta: o dono do servidor (variáveis META_*). Com conta: o token e as contas de anúncio do cliente.
export function metaConfigurada(conta?: Conta | null) {
  if (conta) return Boolean(conta.meta?.accessToken && conta.meta?.adAccountIds?.length);
  return Boolean(config.meta.accessToken && config.meta.adAccountId);
}

type Alvo = { accessToken: string; adAccountId: string; contaId: string | null };

function alvosDe(conta?: Conta | null): Alvo[] {
  if (!conta) return metaConfigurada() ? [{ accessToken: config.meta.accessToken, adAccountId: config.meta.adAccountId, contaId: null }] : [];
  if (!metaConfigurada(conta)) return [];
  const limite = recursosDe(conta).contasAnuncio;
  return (conta.meta.adAccountIds as string[]).slice(0, limite).map((id) => ({ accessToken: conta.meta.accessToken, adAccountId: id, contaId: String(conta._id) }));
}

function acao(lista: any[] | undefined, tipos: string[]) {
  return Number((lista || []).find((a: any) => tipos.includes(a.action_type))?.value || 0);
}

export async function sincronizarGastos(de: string, ate: string, conta?: Conta | null): Promise<number> {
  let total = 0;
  for (const alvo of alvosDe(conta)) total += await sincronizarConta(de, ate, alvo);
  return total;
}

async function sincronizarConta(de: string, ate: string, { accessToken, adAccountId, contaId }: Alvo): Promise<number> {
  const { apiVersion } = config.meta;
  const params = new URLSearchParams({
    level: "ad",
    time_increment: "1",
    time_range: JSON.stringify({ since: de, until: ate }),
    fields:
      "date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,actions",
    limit: "500",
    access_token: accessToken,
  });
  let url: string | undefined = `https://graph.facebook.com/${apiVersion}/act_${adAccountId}/insights?${params}`;
  let total = 0;
  while (url) {
    const resp = await fetch(url);
    const json: any = await resp.json();
    if (!resp.ok || json.error) throw new Error(`Meta API: ${JSON.stringify(json.error || json).slice(0, 400)}`);
    const ops = (json.data || []).map((r: any) => ({
      updateOne: {
        filter: { contaId, plataforma: "meta", data: r.date_start, anuncioId: r.ad_id },
        update: {
          $set: {
            contaAnuncio: adAccountId,
            campanhaId: r.campaign_id,
            campanhaNome: r.campaign_name,
            conjuntoId: r.adset_id,
            conjuntoNome: r.adset_name,
            anuncioNome: r.ad_name,
            gasto: Number(r.spend || 0),
            impressoes: Number(r.impressions || 0),
            cliques: Number(r.clicks || 0),
            cliquesLink: Number(r.inline_link_clicks || 0),
            visualizacoes: acao(r.actions, ["landing_page_view", "omni_landing_page_view"]),
            checkouts: acao(r.actions, ["initiate_checkout", "omni_initiated_checkout", "offsite_conversion.fb_pixel_initiate_checkout"]),
          },
        },
        upsert: true,
      },
    }));
    if (ops.length) await GastoModel.bulkWrite(ops, { ordered: false });
    total += ops.length;
    url = json.paging?.next;
  }
  return total;
}

function hojeEm(tz: string, deslocDias = 0) {
  const d = new Date(Date.now() + deslocDias * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// Hoje e ontem a cada 15 min (a Meta ainda ajusta o gasto de ontem por algumas horas).
export function iniciarSincronizacaoGastos() {
  if (!metaConfigurada()) {
    console.warn("⚠️ Rastreio: META_ACCESS_TOKEN/META_AD_ACCOUNT_ID ausentes — gasto de anúncios do dono não será importado.");
  }
  const tz = config.relatorio.timezone;
  const ciclo = async () => {
    const de = hojeEm(tz, -1), ate = hojeEm(tz);
    if (metaConfigurada()) {
      await sincronizarGastos(de, ate)
        .then((n) => console.log(`📊 Rastreio: ${n} linhas de gasto sincronizadas.`))
        .catch((err) => console.error("❌ Rastreio: falha ao sincronizar gastos:", err.message));
    }
    // Clientes: uma conta por vez para não estourar o limite da Marketing API.
    const contas = await ContaModel.find({
      status: { $ne: "cancelada" },
      "meta.accessToken": { $nin: [null, ""] },
      "meta.adAccountIds.0": { $exists: true },
    })
      .lean()
      .catch(() => [] as any[]);
    for (const conta of contas) await sincronizarCliente(conta, de, ate).catch(() => undefined);
  };
  setTimeout(ciclo, 10_000);
  setInterval(ciclo, 15 * 60_000);
}

export async function sincronizarCliente(conta: Conta, de: string, ate: string) {
  try {
    const n = await sincronizarGastos(de, ate, conta);
    await ContaModel.updateOne({ _id: conta._id }, { $set: { "meta.ultimaSincronia": new Date(), "meta.ultimoErro": "" } });
    return n;
  } catch (err: any) {
    await ContaModel.updateOne({ _id: conta._id }, { $set: { "meta.ultimoErro": String(err.message).slice(0, 300) } }).catch(() => undefined);
    throw err;
  }
}
