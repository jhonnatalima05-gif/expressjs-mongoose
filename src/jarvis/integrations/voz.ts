// Voz do JARVIS (texto → fala). Ordem de preferência:
// 1. Voz própria: o seu servidor de voz (pasta voz-jarvis/, modelo aberto que clona a sua amostra),
//    em VOZ_PROPRIA_URL. Não depende de nenhum serviço de voz pago.
// 2. ElevenLabs (opcional): ELEVENLABS_API_KEY + ELEVENLABS_VOICE_ID.
// Sem nenhuma das duas, a central usa a voz do próprio aparelho.

export type Fala = { dados: Buffer; tipo: string };

const vozPropriaConfigurada = () => Boolean(process.env.VOZ_PROPRIA_URL);
const elevenLabsConfigurada = () => Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID);

export function vozConfigurada() {
  return vozPropriaConfigurada() || elevenLabsConfigurada();
}

export function fonteDaVoz(): "propria" | "elevenlabs" | "aparelho" {
  return vozPropriaConfigurada() ? "propria" : elevenLabsConfigurada() ? "elevenlabs" : "aparelho";
}

async function vozPropria(texto: string): Promise<Fala> {
  const url = String(process.env.VOZ_PROPRIA_URL).replace(/\/+$/, "");
  const resp = await fetch(`${url}/falar`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-voz-token": process.env.VOZ_PROPRIA_TOKEN || "" },
    body: JSON.stringify({ texto }),
    signal: AbortSignal.timeout(Number(process.env.VOZ_PROPRIA_TIMEOUT_MS || 45_000)),
  });
  if (!resp.ok) throw new Error(`Voz própria ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  return { dados: Buffer.from(await resp.arrayBuffer()), tipo: resp.headers.get("content-type") || "audio/wav" };
}

async function elevenLabs(texto: string): Promise<Fala> {
  const voz = process.env.ELEVENLABS_VOICE_ID;
  const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voz}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY || "", "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({
      text: texto.slice(0, 2500),
      model_id: process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2",
      voice_settings: { stability: 0.55, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true },
    }),
  });
  if (!resp.ok) throw new Error(`ElevenLabs ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  return { dados: Buffer.from(await resp.arrayBuffer()), tipo: "audio/mpeg" };
}

export async function sintetizarFala(texto: string): Promise<Fala> {
  if (vozPropriaConfigurada()) {
    try {
      return await vozPropria(texto);
    } catch (err) {
      if (!elevenLabsConfigurada()) throw err;
      console.error("⚠️ Voz própria falhou, usando ElevenLabs:", err);
    }
  }
  return elevenLabs(texto);
}
