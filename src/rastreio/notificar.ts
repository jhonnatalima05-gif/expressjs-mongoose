import webpush from "web-push";
import { ConfigModel, PushModel } from "./registros";
import { enviarEmail } from "../jarvis/integrations/email";
import { enviarTemplate, normalizarTelefone, whatsappConfigurado } from "../jarvis/integrations/whatsapp";
import { notificarDono } from "../jarvis/integrations/telegram";
import { ContaModel, urlPublica, type Conta } from "./contas";

// Avisos para o cliente (ou para o dono, quando conta = null):
// - push no celular/computador (Web Push, painel instalado como app);
// - e-mail (Resend);
// - WhatsApp (Cloud API com um template aprovado que tenha 1 parâmetro no corpo);
// - Telegram, só para o dono (o JARVIS já usa).

type Vapid = { publicKey: string; privateKey: string };
let vapid: Promise<Vapid> | null = null;

// Chaves VAPID: das variáveis, ou geradas uma vez e guardadas no banco (os navegadores inscritos dependem delas).
// A promessa é guardada para duas chamadas simultâneas não gerarem chaves diferentes.
export function chavesPush(): Promise<Vapid> {
  vapid ??= (async () => {
    let v: Vapid;
    if (process.env.TRACKCASH_VAPID_PUBLIC && process.env.TRACKCASH_VAPID_PRIVATE) {
      v = { publicKey: process.env.TRACKCASH_VAPID_PUBLIC, privateKey: process.env.TRACKCASH_VAPID_PRIVATE };
    } else {
      const salvo: any = await ConfigModel.findOne({ chave: "vapid" }).lean();
      if (salvo?.valor?.publicKey) v = salvo.valor;
      else {
        v = webpush.generateVAPIDKeys();
        await ConfigModel.updateOne({ chave: "vapid" }, { $set: { valor: v } }, { upsert: true });
      }
    }
    webpush.setVapidDetails(process.env.TRACKCASH_VAPID_CONTATO || "mailto:contato@usetrackcash.com.br", v.publicKey, v.privateKey);
    return v;
  })().catch((err) => {
    vapid = null; // banco fora do ar: tenta de novo na próxima
    throw err;
  });
  return vapid;
}

// As inscrições de push ficam na conta principal: avisos dos projetos e da equipe chegam nos mesmos aparelhos.
export const destinoPush = (conta: Conta | null | undefined): string | null => (conta ? String(conta.donoId || conta._id) : null);

export type Aviso = {
  titulo: string;
  texto: string;
  url?: string; // abre ao tocar na notificação (padrão: o painel)
  tag?: string; // notificações com a mesma tag se substituem
  canais?: ("push" | "email" | "whatsapp" | "telegram")[]; // padrão: todos que o cliente ligou
  assuntoEmail?: string;
};

export async function enviarPush(contaId: string | null, a: Pick<Aviso, "titulo" | "texto" | "url" | "tag">) {
  const inscricoes: any[] = await PushModel.find({ contaId }).lean();
  if (!inscricoes.length) return 0;
  await chavesPush();
  const corpo = JSON.stringify({ titulo: a.titulo, texto: a.texto, url: a.url || "/r/painel", tag: a.tag });
  let enviados = 0;
  for (const i of inscricoes) {
    try {
      await webpush.sendNotification({ endpoint: i.endpoint, keys: i.chaves }, corpo, { TTL: 3600 });
      enviados++;
    } catch (err: any) {
      // 404/410: o navegador cancelou a inscrição.
      if (err?.statusCode === 404 || err?.statusCode === 410) await PushModel.deleteOne({ endpoint: i.endpoint }).catch(() => undefined);
      else console.warn(`⚠️ Push: ${err?.statusCode || ""} ${err?.message || err}`);
    }
  }
  return enviados;
}

// WhatsApp exige template aprovado para a empresa iniciar a conversa. Crie na Meta um template
// (categoria "Utilidade") com o corpo "{{1}}" e informe o nome em TRACKCASH_WHATSAPP_TEMPLATE.
export async function enviarWhatsApp(telefone: string, texto: string) {
  const tel = normalizarTelefone(telefone);
  const template = process.env.TRACKCASH_WHATSAPP_TEMPLATE;
  if (!tel || !template || !whatsappConfigurado()) return false;
  await enviarTemplate(tel, template, [texto.replace(/\n+/g, " · ").slice(0, 1000)], process.env.TRACKCASH_WHATSAPP_IDIOMA || "pt_BR");
  return true;
}

// No e-mail o link precisa do endereço do servidor (no push o próprio app resolve o caminho).
const linkAbsoluto = (url: string) => (url.startsWith("/") && urlPublica() ? urlPublica() + url : url);

export async function avisar(conta: Conta | null, a: Aviso) {
  const usados: string[] = [];
  const quer = (c: string) => !a.canais || a.canais.includes(c as any);
  const av = conta?.avisos || {};
  const tarefas: Promise<unknown>[] = [];

  if (quer("push") && av.push !== false) {
    tarefas.push(enviarPush(destinoPush(conta), a).then((n) => n && usados.push("push")).catch(() => undefined));
  }
  if (conta) {
    // Projeto (plano Escala) avisa o e-mail da conta principal.
    const email =
      conta.email ||
      (conta.donoId ? ((await ContaModel.findById(conta.donoId).select("email").lean().catch(() => null)) as any)?.email : undefined);
    if (quer("email") && av.email !== false && email) {
      tarefas.push(
        enviarEmail(email, a.assuntoEmail || `Trackcash: ${a.titulo}`, `${a.texto}\n\n${a.url ? linkAbsoluto(a.url) : ""}`.trim())
          .then(() => usados.push("email"))
          .catch((err) => console.warn(`⚠️ Aviso por e-mail não enviado (${err.message}).`))
      );
    }
    if (quer("whatsapp") && av.whatsapp !== false && av.telefone) {
      tarefas.push(
        enviarWhatsApp(av.telefone, `${a.titulo}: ${a.texto}`)
          .then((ok) => ok && usados.push("whatsapp"))
          .catch((err) => console.warn(`⚠️ Aviso por WhatsApp não enviado (${err.message}).`))
      );
    }
  } else if (quer("telegram")) {
    tarefas.push(notificarDono(`${a.titulo}\n${a.texto}`).then((ok) => ok && usados.push("telegram")).catch(() => undefined));
  }
  await Promise.all(tarefas);
  return usados;
}
