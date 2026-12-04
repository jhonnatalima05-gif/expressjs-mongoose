import { Request, Response, NextFunction, Router } from "express";
import { config } from "../jarvis/config";
import { ContaModel, recursosDe, sessaoValida, type Recursos } from "./contas";

// Quem está usando o painel:
// - dono do servidor: header x-jarvis-token (vê os dados com contaId nulo);
// - cliente: Authorization: Bearer <sessão> (a sessão pode ser de um membro da equipe);
// - header x-conta: troca para um projeto da mesma assinatura (plano Escala).

export function baseUrl(req: Request) {
  if (process.env.RASTREIO_URL_PUBLICA) return process.env.RASTREIO_URL_PUBLICA.replace(/\/$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol).split(",")[0];
  return `${proto}://${req.get("host")}`;
}

export function ipDe(req: Request) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

export async function autenticar(req: Request, res: Response, next: NextFunction) {
  if (config.apiToken && req.header("x-jarvis-token") === config.apiToken) {
    res.locals.dono = true;
    res.locals.conta = null;
    res.locals.principal = null;
    res.locals.membro = null;
    return next();
  }
  const bearer = String(req.header("authorization") || "").replace(/^Bearer\s+/i, "");
  const sessao = bearer ? await sessaoValida(bearer).catch(() => null) : null;
  if (!sessao) return res.status(401).json({ error: "Sessão expirada. Entre de novo." });
  // Depois de um downgrade, só os primeiros membros que cabem no plano continuam entrando.
  if (sessao.membro) {
    const limite = recursosDe(sessao.conta).membros;
    const posicao = (sessao.conta.membros || []).findIndex((m: any) => String(m._id) === String(sessao.membro._id));
    if (posicao < 0 || posicao >= limite) return res.status(403).json({ error: "O acesso da equipe não faz parte do plano atual desta conta." });
  }
  res.locals.dono = false;
  res.locals.principal = sessao.conta;
  res.locals.membro = sessao.membro;
  res.locals.conta = sessao.conta;
  const alvo = String(req.header("x-conta") || "");
  // Só o plano com projetos troca de conta (depois de um downgrade os projetos ficam guardados, mas fora do painel).
  if (alvo && alvo !== String(sessao.conta._id) && /^[a-f0-9]{24}$/.test(alvo) && recursosDe(sessao.conta).projetos > 0) {
    const projeto: any = await ContaModel.findOne({ _id: alvo, donoId: String(sessao.conta._id) }).lean();
    if (projeto) {
      // O projeto segue o plano e a situação da assinatura principal.
      res.locals.conta = { ...projeto, plano: sessao.conta.plano, status: sessao.conta.status, testeAte: sessao.conta.testeAte };
    }
  }
  next();
}

// Assinatura atrasada ou cancelada: o painel fica bloqueado (os dados continuam chegando se atrasada).
export function exigirAtiva(_req: Request, res: Response, next: NextFunction) {
  const conta = res.locals.conta;
  if (conta && conta.status !== "ativa") {
    return res.status(402).json({
      error: conta.status === "atrasada" ? "Pagamento da assinatura pendente." : "Assinatura cancelada.",
      status: conta.status,
    });
  }
  next();
}

// Membro "leitura" vê tudo, mas não muda configurações nem mexe nos anúncios.
export function exigirEdicao(_req: Request, res: Response, next: NextFunction) {
  if (res.locals.membro && res.locals.membro.papel !== "admin") return res.status(403).json({ error: "Seu acesso é só de leitura. Peça ao dono da conta." });
  next();
}

export function soDono(_req: Request, res: Response, next: NextFunction) {
  if (!res.locals.dono) return res.status(403).json({ error: "Só o dono do servidor." });
  next();
}

const NOMES_RECURSO: Partial<Record<keyof Recursos, string>> = {
  ia: "A IA do Trackcash",
  regras: "Regras automáticas",
  copiloto: "Ajuste de orçamento automático",
  fadiga: "O detector de criativo cansado",
  whatsapp: "O rastreio de WhatsApp",
  google: "O Google Ads",
  tiktok: "O TikTok Ads",
  mcp: "A conexão com ChatGPT/Claude",
  membros: "A equipe",
  projetos: "Projetos",
  relatorioCliente: "O relatório para cliente",
};

// Bloqueia o recurso que o plano não tem, com a mensagem de upgrade.
export function exigirRecurso(r: keyof Recursos) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const recursos = recursosDe(res.locals.conta);
    if (!recursos[r]) {
      const plano = ["copiloto", "projetos", "relatorioCliente"].includes(r) ? "Escala" : "Pro";
      return res.status(403).json({ error: `${NOMES_RECURSO[r] || "Esse recurso"} faz parte do plano ${plano}.`, upgrade: plano.toLowerCase() });
    }
    next();
  };
}

export const contaIdDe = (res: Response): string | null => (res.locals.conta ? String(res.locals.conta._id) : null);

// Express 4 não repassa o erro de um handler async: sem isto a requisição fica pendurada até o timeout.
export function comErros(router: Router) {
  for (const metodo of ["get", "post", "put", "delete", "patch", "use"] as const) {
    const original = (router as any)[metodo].bind(router);
    (router as any)[metodo] = (...args: any[]) =>
      original(
        ...args.map((h) =>
          typeof h === "function" && h.length < 4
            ? (req: Request, res: Response, next: NextFunction) => {
                try {
                  const p = h(req, res, next);
                  if (p && typeof p.catch === "function") p.catch(next);
                } catch (err) {
                  next(err);
                }
              }
            : h
        )
      );
  }
  return router;
}

// Último tratador do /r: JSON curto (sem stack trace) para corpo inválido ou erro inesperado.
export function erroFinal(err: any, _req: Request, res: Response, _next: NextFunction) {
  const status = err?.type === "entity.parse.failed" || err?.type === "entity.too.large" ? (err.status || 400) : err?.name === "CastError" ? 400 : 500;
  if (status === 500) console.error("❌ Trackcash:", err);
  if (res.headersSent) return;
  res.status(status).json({ error: status === 500 ? "Erro interno. Tente de novo em instantes." : status === 413 ? "Requisição grande demais." : "Requisição inválida." });
}
