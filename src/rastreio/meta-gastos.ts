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
      "date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,reach,frequency,actions",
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
            alcance: Number(r.reach || 0),
            frequencia: Number(r.frequency || 0),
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

// Hoje e ontem a cada 15 min (as plataformas ainda ajustam o gasto de ontem por algumas horas).
// Depois de importar o gasto, roda o vigia (alertas), as regras automáticas e o resumo diário.
export function iniciarSincronizacaoGastos() {
  if (!metaConfigurada()) {
    console.warn("⚠️ Rastreio: META_ACCESS_TOKEN/META_AD_ACCOUNT_ID ausentes — gasto de anúncios do dono não será importado.");
  }
  const tz = config.relatorio.timezone;
  let rodando = false;
  const ciclo = async () => {
    if (rodando) return; // ciclo anterior ainda não terminou
    rodando = true;
    try {
      const de = hojeEm(tz, -1), ate = hojeEm(tz);
      await sincronizarTudo(null, de, ate);
      await inteligencia(null);
      // Clientes: uma conta por vez para não estourar o limite das APIs.
      const contas = await ContaModel.find({ status: { $ne: "cancelada" } }).lean().catch(() => [] as any[]);
      for (const conta of contas) {
        await sincronizarTudo(conta, de, ate);
        // Relê a conta: o erro/sucesso da sincronização que acabou de rodar já entra no vigia.
        const atual: any = (await ContaModel.findById(conta._id).lean().catch(() => null)) || conta;
        if (atual.status === "ativa") await inteligencia(atual);
      }
    } catch (err: any) {
      // Erro solto aqui derrubaria o processo (rejeição sem tratamento no setInterval).
      console.error("❌ Rastreio: ciclo de sincronização:", err?.message || err);
    } finally {
      rodando = false;
    }
  };
  setTimeout(ciclo, 10_000);
  setInterval(ciclo, 15 * 60_000);
}

async function inteligencia(conta: Conta | null) {
  const nome = conta ? `conta ${conta._id}` : "dono";
  const { verificarConta } = await import("./alertas");
  const { avaliarRegras } = await import("./regras");
  const { resumoSeForHora } = await import("./diario");
  await avaliarRegras(conta).catch((err) => console.error(`❌ Regras (${nome}):`, err.message));
  await verificarConta(conta).catch((err) => console.error(`❌ Alertas (${nome}):`, err.message));
  await resumoSeForHora(conta).catch((err) => console.error(`❌ Resumo diário (${nome}):`, err.message));
}

// Meta, Google e TikTok de uma conta (ou do dono). Erros ficam gravados na conta para o painel mostrar.
export async function sincronizarTudo(conta: Conta | null, de: string, ate: string) {
  const { sincronizarGoogle, googleConfigurado } = await import("./google-ads");
  const { sincronizarTikTok, tiktokConfigurado } = await import("./tiktok-ads");
  const r = recursosDe(conta);
  let linhas = 0;
  if (conta) {
    if (metaConfigurada(conta)) linhas += await sincronizarCliente(conta, de, ate).catch(() => 0);
    for (const [campo, ligado, fn] of [
      ["google", r.google && googleConfigurado(conta), () => sincronizarGoogle({ ...conta, google: { ...conta.google, customerIds: (conta.google?.customerIds || []).slice(0, r.contasAnuncio) } }, de, ate)],
      ["tiktok", r.tiktok && tiktokConfigurado(conta), () => sincronizarTikTok(conta, de, ate, r.contasAnuncio)],
    ] as [string, boolean, () => Promise<number>][]) {
      if (!ligado) continue;
      try {
        linhas += await fn();
        await ContaModel.updateOne({ _id: conta._id }, { $set: { [`${campo}.ultimaSincronia`]: new Date(), [`${campo}.ultimoErro`]: "" } });
      } catch (err: any) {
        await ContaModel.updateOne({ _id: conta._id }, { $set: { [`${campo}.ultimoErro`]: String(err.message).slice(0, 300) } }).catch(() => undefined);
      }
    }
    return linhas;
  }
  if (metaConfigurada()) {
    linhas += await sincronizarGastos(de, ate).catch((err) => {
      console.error("❌ Rastreio: falha ao sincronizar gastos da Meta:", err.message);
      return 0;
    });
  }
  if (googleConfigurado(null)) linhas += await sincronizarGoogle(null, de, ate).catch((err) => (console.error("❌ Google Ads:", err.message), 0));
  if (tiktokConfigurado(null)) linhas += await sincronizarTikTok(null, de, ate).catch((err) => (console.error("❌ TikTok Ads:", err.message), 0));
  return linhas;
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
