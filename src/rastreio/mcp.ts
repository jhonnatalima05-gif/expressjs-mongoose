import { Request, Response } from "express";
import { config } from "../jarvis/config";
import { ContaModel, hashChave, recursosDe } from "./contas";
import { resumo, custosDe, dataValida, type Nivel } from "./metricas";
import { previsao } from "./previsao";
import { analisarFadiga } from "./fadiga";
import { AlertaModel } from "./registros";
import { diaLocal } from "./alertas";

// Servidor MCP (Streamable HTTP, respostas JSON): o cliente conecta o ChatGPT, o Claude ou outro
// assistente aos próprios dados do Trackcash com a chave gerada em Minha conta (Authorization: Bearer tc_...).
// Só leitura: nenhuma ferramenta altera anúncios ou configurações.

const VERSOES = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DATA = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "AAAA-MM-DD (fuso de Brasília)" };

const FERRAMENTAS = [
  {
    name: "resumo_periodo",
    description: "Faturamento, lucro, gasto, ROAS, CPA, vendas, reembolsos, formas de pagamento, plataformas de anúncio e a tabela por campanha, conjunto ou anúncio num período.",
    inputSchema: { type: "object", properties: { de: DATA, ate: DATA, nivel: { type: "string", enum: ["campanha", "conjunto", "anuncio"] } }, required: ["de", "ate"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "previsao",
    description: "Projeção de faturamento, gasto e lucro para o fim de hoje e do mês.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "alertas",
    description: "Alertas abertos (gasto sem venda, webhook parado, Pix caindo, criativo cansado, regras que dispararam).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "criativos_cansados",
    description: "Anúncios com sinais de fadiga nos últimos 14 dias (CTR caindo, frequência alta, CPA subindo).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
];

const r2 = (n: any) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) / 100 : n ?? null);

async function chamar(nome: string, args: any, conta: any) {
  const contaId = conta ? String(conta._id) : null;
  switch (nome) {
    case "resumo_periodo": {
      const de = String(args?.de || ""), ate = String(args?.ate || "");
      if (!dataValida(de) || !dataValida(ate) || de > ate) throw new Error("Datas inválidas: use AAAA-MM-DD e de <= ate.");
      const nivel = (["campanha", "conjunto", "anuncio"].includes(args?.nivel) ? args.nivel : "campanha") as Nivel;
      const d: any = await resumo(de, ate, nivel, contaId, custosDe(conta));
      return {
        periodo: d.periodo, resumo: d.resumo, porMetodo: d.porMetodo, porPlataforma: d.porPlataforma, porProduto: d.porProduto.slice(0, 10), semOrigem: d.semOrigem,
        tabela: d.tabela.slice(0, 40).map((l: any) => ({ id: l.id, nome: l.nome, campanha: l.campanha, plataforma: l.plataforma, gasto: l.gasto, vendas: l.vendas, faturamento: l.faturamento, lucro: l.lucro, roas: r2(l.roas), cpa: r2(l.cpa), ctr: r2(l.ctr), taxaReembolso: r2(l.taxaReembolso) })),
      };
    }
    case "previsao":
      return previsao(conta);
    case "alertas": {
      const a: any[] = await AlertaModel.find({ contaId, resolvidoEm: null }).sort({ createdAt: -1 }).limit(20).lean();
      return a.map((x) => ({ titulo: x.titulo, detalhe: x.detalhe, nivel: x.nivel, quando: x.createdAt }));
    }
    case "criativos_cansados":
      if (!recursosDe(conta).fadiga) throw new Error("Recurso do plano Pro.");
      return (await analisarFadiga(contaId, diaLocal(0))).slice(0, 20);
    default:
      throw Object.assign(new Error(`Ferramenta desconhecida: ${nome}`), { codigo: -32602 });
  }
}

export async function tratarMcp(req: Request, res: Response) {
  // Autenticação: chave da conta (tc_...) ou o token do dono.
  const bearer = String(req.header("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  let conta: any = undefined;
  if (bearer && config.apiToken && bearer === config.apiToken) conta = null;
  else if (bearer.startsWith("tc_")) {
    conta = await ContaModel.findOne({ mcpHash: hashChave(bearer) }).lean();
    // Projeto segue o plano e a situação da assinatura principal (conferidos depois de juntar).
    if (conta?.donoId) {
      const principal: any = await ContaModel.findById(conta.donoId).select("plano status").lean();
      conta = principal && recursosDe(principal).projetos ? { ...conta, plano: principal.plano, status: principal.status } : undefined;
    }
    if (!conta || conta.status !== "ativa" || !recursosDe(conta).mcp) conta = undefined;
  }
  if (conta === undefined) {
    return res.status(401).set("WWW-Authenticate", 'Bearer realm="trackcash"').json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Chave inválida. Gere uma em Minha conta → Conectar IA." } });
  }

  const lote = Array.isArray(req.body);
  if (lote && !req.body.length) return res.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Lote vazio." } });
  const msgs: any[] = lote ? req.body : [req.body];
  const respostas: any[] = [];
  for (const m of msgs) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      respostas.push({ jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "Requisição inválida." } });
      continue;
    }
    if (m.id === undefined || m.id === null) continue; // notificação (ex.: notifications/initialized)
    try {
      let result: any;
      switch (m.method) {
        case "initialize": {
          const pedida = m.params?.protocolVersion;
          result = {
            protocolVersion: VERSOES.includes(pedida) ? pedida : VERSOES[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "trackcash", title: "Trackcash", version: "1.0.0" },
            instructions: "Dados de vendas e anúncios do Trackcash (fuso de Brasília, valores em R$). Lucro já desconta taxas, impostos, custos e o gasto com anúncios.",
          };
          break;
        }
        case "ping":
          result = {};
          break;
        case "tools/list":
          result = { tools: FERRAMENTAS };
          break;
        case "tools/call": {
          try {
            const dados = await chamar(String(m.params?.name || ""), m.params?.arguments || {}, conta);
            result = { content: [{ type: "text", text: JSON.stringify(dados) }], structuredContent: Array.isArray(dados) ? { itens: dados } : dados, isError: false };
          } catch (err: any) {
            if (err.codigo) throw err;
            result = { content: [{ type: "text", text: err.message }], isError: true };
          }
          break;
        }
        default:
          throw Object.assign(new Error(`Método não suportado: ${m.method}`), { codigo: -32601 });
      }
      respostas.push({ jsonrpc: "2.0", id: m.id, result });
    } catch (err: any) {
      respostas.push({ jsonrpc: "2.0", id: m.id, error: { code: err.codigo || -32603, message: err.message } });
    }
  }
  if (!respostas.length) return res.status(202).end();
  res.json(lote ? respostas : respostas[0]);
}
