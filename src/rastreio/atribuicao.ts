// Extrai a origem (UTMs) de um webhook de venda e liga o pedido à campanha/conjunto/anúncio.
//
// Padrão recomendado de UTMs no Gerenciador de Anúncios da Meta (parâmetros de URL):
//   utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_medium={{adset.name}}|{{adset.id}}
//   &utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}
// Com o "|id" no final, a venda casa com o gasto mesmo se você renomear a campanha.

export type Origem = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  sck?: string;
  src?: string;
  fbc?: string;
  fbp?: string;
};

const CHAVES: (keyof Origem)[] = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "sck", "src", "fbc", "fbp"];

function limpo(v: any): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s && s !== "null" && s !== "undefined" ? s.slice(0, 500) : undefined;
}

// Procura as chaves de rastreio em qualquer lugar do payload (até 4 níveis).
// Cobre Cakto (na raiz de data), Kiwify (TrackingParameters), Ticto (tracking / query_params) e outras.
export function extrairOrigem(raw: any): Origem {
  const achado: Origem = {};
  const visitar = (obj: any, nivel: number) => {
    if (!obj || typeof obj !== "object" || nivel > 4) return;
    for (const [k, v] of Object.entries(obj)) {
      const chave = k.toLowerCase().replace(/^utm(?=[a-z])/, "utm_") as keyof Origem;
      if (CHAVES.includes(chave) && typeof v !== "object" && !achado[chave]) {
        const s = limpo(v);
        if (s) achado[chave] = s;
      } else if (typeof v === "object") {
        visitar(v, nivel + 1);
      }
    }
    // Algumas plataformas mandam a URL do checkout com a query string.
    for (const campo of ["checkoutUrl", "checkout_url", "url", "query_params", "queryString"]) {
      const val = obj[campo];
      if (typeof val === "string" && val.includes("utm_")) {
        try {
          const qs = new URLSearchParams(val.includes("?") ? val.split("?")[1] : val);
          for (const c of CHAVES) if (!achado[c] && qs.get(c)) achado[c] = limpo(qs.get(c));
        } catch {
          /* ignora */
        }
      }
    }
  };
  visitar(raw, 0);
  return achado;
}

// "Campanha X|1202..." -> { nome: "Campanha X", id: "1202..." }
export function nomeEId(v?: string): { nome?: string; id?: string } {
  if (!v) return {};
  const partes = v.split("|");
  if (partes.length >= 2) {
    const id = partes[partes.length - 1].trim();
    const nome = partes.slice(0, -1).join("|").trim();
    if (/^\d{6,}$/.test(id)) return { nome: nome || undefined, id };
  }
  return /^\d{10,}$/.test(v.trim()) ? { id: v.trim() } : { nome: v.trim() };
}

export function destrinchar(o: Origem) {
  const campanha = nomeEId(o.utm_campaign);
  const conjunto = nomeEId(o.utm_medium);
  const anuncio = nomeEId(o.utm_content);
  return {
    campanhaId: campanha.id,
    campanhaNome: campanha.nome,
    conjuntoId: conjunto.id,
    conjuntoNome: conjunto.nome,
    anuncioId: anuncio.id,
    anuncioNome: anuncio.nome,
    posicionamento: o.utm_term,
  };
}

// Status do gateway -> status do painel.
export function statusDoPedido(status: string, evento?: string): import("./models").StatusPedido {
  const s = `${status} ${evento || ""}`.toLowerCase();
  if (/charge ?back|chargedback|\bmed\b|dispute/.test(s)) return "chargeback";
  if (/refund|reembols|estorn/.test(s) && !/refund_requested/.test(s)) return "reembolsado";
  if (/paid|approved|aprovad|pago|complete|authorized|purchase_approved|refund_requested/.test(s)) return "aprovado";
  if (/refused|recusad|declined|denied|failed/.test(s)) return "recusado";
  if (/cancel|expired|expirad/.test(s)) return "cancelado";
  return "pendente";
}

// Um evento mais "fraco" não desfaz um mais forte que chegou antes (ex.: pix_gerado atrasado após a aprovação).
const PESO: Record<string, number> = { pendente: 0, recusado: 1, cancelado: 1, aprovado: 2, reembolsado: 3, chargeback: 4 };
export function podeTrocarStatus(atual: string | undefined, novo: string) {
  if (!atual) return true;
  // Pix que expira e depois é pago (banco confirmou atrasado) precisa virar aprovado.
  return PESO[novo] >= PESO[atual];
}
