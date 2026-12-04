import path from "path";
import express, { Router, Request, Response, NextFunction } from "express";
import { config } from "../jarvis/config";
import { VisitaModel } from "./models";
import { gerarScript } from "./script";
import { resumo, Nivel } from "./metricas";
import { metaConfigurada, sincronizarGastos } from "./meta-gastos";

const routes = Router();

function baseUrl(req: Request) {
  if (process.env.RASTREIO_URL_PUBLICA) return process.env.RASTREIO_URL_PUBLICA.replace(/\/$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol).split(",")[0];
  return `${proto}://${req.get("host")}`;
}

function ipDe(req: Request) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

const str = (v: any, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

// ---------- Público: script e coleta ----------

routes.get("/t.js", (req, res) => {
  res.type("application/javascript").set("Cache-Control", "public, max-age=300").send(gerarScript(baseUrl(req)));
});

routes.options("/evento", (_req, res) => {
  res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" }).sendStatus(204);
});

routes.post("/evento", express.text({ type: "text/plain", limit: "16kb" }), async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  try {
    const d = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const vid = str(d.vid, 40);
    if (!vid || !/^[a-z0-9]{6,40}$/i.test(vid)) return res.sendStatus(204);

    const set: Record<string, any> = { ultimaPagina: str(d.pagina, 1000), ip: ipDe(req), userAgent: str(req.get("user-agent")) };
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "gclid", "ttclid", "fbc", "fbp"]) {
      const v = str(d[k]);
      if (v) set[k] = v;
    }
    await VisitaModel.updateOne(
      { vid },
      {
        $set: set,
        $setOnInsert: { primeiraPagina: str(d.pagina, 1000), referrer: str(d.referrer, 1000) },
        $inc: d.tipo === "checkout" ? { cliquesCheckout: 1 } : { paginas: 1 },
      },
      { upsert: true }
    );
  } catch (err) {
    console.error("❌ Rastreio: evento inválido:", (err as Error).message);
  }
  res.sendStatus(204);
});

// Pontos dos continentes para o globo do painel (Natural Earth, domínio público).
routes.get("/terra.json", (_req, res) => {
  res.set("Cache-Control", "public, max-age=86400").sendFile(path.resolve("rastreio/web/terra.json"));
});

// Painel: a página é pública, os dados exigem o token (o mesmo do JARVIS).
routes.get("/painel", (_req, res) => res.sendFile(path.resolve("rastreio/web/painel.html")));

// ---------- Protegido ----------

function exigirToken(req: Request, res: Response, next: NextFunction) {
  if (!config.apiToken) return res.status(503).json({ error: "Defina JARVIS_API_TOKEN para acessar o painel de rastreio." });
  if (req.header("x-jarvis-token") !== config.apiToken) return res.status(401).json({ error: "Token inválido" });
  next();
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;

routes.get("/api/resumo", exigirToken, async (req, res) => {
  const de = String(req.query.de || "");
  const ate = String(req.query.ate || "");
  const nivel = (["campanha", "conjunto", "anuncio"].includes(String(req.query.nivel)) ? req.query.nivel : "campanha") as Nivel;
  if (!DATA.test(de) || !DATA.test(ate) || de > ate) return res.status(400).json({ error: "Use ?de=AAAA-MM-DD&ate=AAAA-MM-DD" });
  try {
    res.json({ ...(await resumo(de, ate, nivel)), metaConfigurada: metaConfigurada() });
  } catch (err: any) {
    console.error("❌ Rastreio: resumo:", err);
    res.status(500).json({ error: err.message });
  }
});

routes.post("/api/sincronizar", exigirToken, express.json(), async (req, res) => {
  const de = String(req.body?.de || req.query.de || "");
  const ate = String(req.body?.ate || req.query.ate || "");
  if (!DATA.test(de) || !DATA.test(ate) || de > ate) return res.status(400).json({ error: "Informe de/ate no formato AAAA-MM-DD" });
  if (!metaConfigurada()) return res.status(400).json({ error: "Configure META_ACCESS_TOKEN e META_AD_ACCOUNT_ID." });
  try {
    res.json({ ok: true, linhas: await sincronizarGastos(de, ate) });
  } catch (err: any) {
    res.status(502).json({ error: err.message });
  }
});

export default routes;
