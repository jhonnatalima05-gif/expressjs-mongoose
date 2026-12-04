// Descobre de onde é a venda: endereço do checkout (quando existe) ou DDD do telefone.

const UFS = ["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"];

const NOMES: Record<string, string> = {
  acre: "AC", alagoas: "AL", amapa: "AP", amazonas: "AM", bahia: "BA", ceara: "CE", "distrito federal": "DF",
  "espirito santo": "ES", goias: "GO", maranhao: "MA", "mato grosso": "MT", "mato grosso do sul": "MS",
  "minas gerais": "MG", para: "PA", paraiba: "PB", parana: "PR", pernambuco: "PE", piaui: "PI",
  "rio de janeiro": "RJ", "rio grande do norte": "RN", "rio grande do sul": "RS", rondonia: "RO", roraima: "RR",
  "santa catarina": "SC", "sao paulo": "SP", sergipe: "SE", tocantins: "TO",
};

// DDD -> UF (Anatel).
const DDD: Record<string, string> = {};
const FAIXAS: [string, number[]][] = [
  ["SP", [11, 12, 13, 14, 15, 16, 17, 18, 19]], ["RJ", [21, 22, 24]], ["ES", [27, 28]],
  ["MG", [31, 32, 33, 34, 35, 37, 38]], ["PR", [41, 42, 43, 44, 45, 46]], ["SC", [47, 48, 49]],
  ["RS", [51, 53, 54, 55]], ["DF", [61]], ["GO", [62, 64]], ["TO", [63]], ["MT", [65, 66]], ["MS", [67]],
  ["AC", [68]], ["RO", [69]], ["BA", [71, 73, 74, 75, 77]], ["SE", [79]], ["PE", [81, 87]], ["AL", [82]],
  ["PB", [83]], ["RN", [84]], ["CE", [85, 88]], ["PI", [86, 89]], ["PA", [91, 93, 94]], ["AM", [92, 97]],
  ["RR", [95]], ["AP", [96]], ["MA", [98, 99]],
];
for (const [uf, ddds] of FAIXAS) for (const d of ddds) DDD[String(d)] = uf;

function semAcento(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export function ufDe(estado?: string): string | undefined {
  if (!estado) return undefined;
  const s = String(estado).trim();
  if (UFS.includes(s.toUpperCase())) return s.toUpperCase();
  return NOMES[semAcento(s)];
}

export function ufPeloTelefone(telefone?: string): string | undefined {
  const d = String(telefone || "").replace(/\D/g, "");
  // Formatos: 55 + DDD + número (12-13 dígitos) ou DDD + número (10-11 dígitos)
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return DDD[d.slice(2, 4)];
  if (d.length === 10 || d.length === 11) return DDD[d.slice(0, 2)];
  return undefined;
}

function paisDe(v?: string): string | undefined {
  if (!v) return undefined;
  const s = semAcento(String(v));
  if (/^[a-z]{2}$/.test(s)) return s.toUpperCase();
  if (s === "brasil" || s === "brazil" || s === "bra") return "BR";
  if (s === "portugal" || s === "prt") return "PT";
  if (s.includes("estados unidos") || s === "usa" || s === "united states") return "US";
  return undefined;
}

export function localDaVenda(raw: any, cliente: { estado?: string; cidade?: string; telefone?: string }) {
  const end = raw?.address || raw?.customer?.address || {};
  const pais = paisDe(end.country || raw?.country);
  const uf = ufDe(cliente.estado || end.state);
  if (uf) return { pais: "BR", estado: uf, cidade: cliente.cidade || end.city || undefined, localPor: "endereco" };
  if (pais && pais !== "BR") return { pais, estado: undefined, cidade: cliente.cidade || end.city || undefined, localPor: "endereco" };
  const tel = cliente.telefone || raw?.customer?.phone;
  const pelaLinha = ufPeloTelefone(tel);
  if (pelaLinha) return { pais: "BR", estado: pelaLinha, cidade: undefined, localPor: "ddd" };
  // Telefone internacional (+351, +1...) ajuda a separar quem não é do Brasil.
  const d = String(tel || "").replace(/\D/g, "");
  if (d.startsWith("351")) return { pais: "PT", localPor: "ddi" };
  return pais ? { pais, localPor: "endereco" } : {};
}
