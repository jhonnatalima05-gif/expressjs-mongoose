"""
Voz própria do JARVIS: servidor de texto→fala que clona a voz de uma amostra sua.

Não depende de ElevenLabs nem de nenhum serviço pago: usa o modelo aberto
Chatterbox Multilingual (licença MIT), que roda na sua máquina ou num servidor seu.

Uso:
  python servidor.py               (porta 8765)

Variáveis (opcionais):
  VOZ_TOKEN         senha exigida no header x-voz-token (recomendado fora do seu PC)
  VOZ_REFERENCIA    caminho da amostra de voz (padrão: referencia.mp3 ao lado deste arquivo)
  VOZ_DISPOSITIVO   cuda | mps | cpu (padrão: detecta sozinho)
  VOZ_MODELO        v3 (padrão) ou v2
  VOZ_IDIOMA        pt (padrão)
  VOZ_EXAGERO       0.0–1.0, expressividade (padrão 0.5)
  VOZ_CFG           0.0–1.0, ritmo/aderência (padrão 0.5)
  VOZ_PORTA         padrão 8765
"""

from __future__ import annotations

import hashlib
import io
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import FastAPI, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response

AQUI = Path(__file__).resolve().parent
TOKEN = os.getenv("VOZ_TOKEN", "")
REFERENCIA = Path(os.getenv("VOZ_REFERENCIA", AQUI / "referencia.mp3"))
IDIOMA = os.getenv("VOZ_IDIOMA", "pt")
MODELO = os.getenv("VOZ_MODELO", "v3")
EXAGERO = float(os.getenv("VOZ_EXAGERO", "0.5"))
CFG = float(os.getenv("VOZ_CFG", "0.5"))
CACHE = AQUI / "cache"
CACHE.mkdir(exist_ok=True)
MAX_CARACTERES = 1200

# Frases que o JARVIS fala o tempo todo: ficam prontas no cache ao ligar (resposta instantânea).
FRASES_FIXAS = [
    "Pois não, Senhor?",
    "Um momento, Senhor.",
    "Online e à disposição, Senhor.",
    "Ainda estou cuidando disso, Senhor.",
    "Perdi a conexão com o servidor, Senhor.",
]


def escolher_dispositivo() -> str:
    pedido = os.getenv("VOZ_DISPOSITIVO")
    if pedido:
        return pedido
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


class Voz:
    """Carrega o modelo uma vez, prepara a voz da amostra uma vez e gera as falas."""

    def __init__(self) -> None:
        self.modelo = None
        self.dispositivo = None
        self.pronto = False
        self.erro: str | None = None
        self.trava = threading.Lock()  # o modelo atende uma fala por vez

    def carregar(self) -> None:
        try:
            from chatterbox.mtl_tts import ChatterboxMultilingualTTS

            self.dispositivo = escolher_dispositivo()
            print(f"🔊 Carregando o modelo de voz ({MODELO}) em {self.dispositivo}…", flush=True)
            self.modelo = ChatterboxMultilingualTTS.from_pretrained(device=self.dispositivo, t3_model=MODELO)
            self.preparar_amostra()
            self.pronto = True
            print("✅ Voz do JARVIS pronta.", flush=True)
            for frase in FRASES_FIXAS:  # aquece o cache
                self.falar(frase)
        except Exception as erro:  # noqa: BLE001 — o servidor continua de pé e mostra o erro em /saude
            self.erro = f"{type(erro).__name__}: {erro}"
            print(f"❌ Não consegui carregar a voz: {self.erro}", flush=True)

    def preparar_amostra(self) -> None:
        if not REFERENCIA.exists():
            raise FileNotFoundError(
                f"Amostra de voz não encontrada em {REFERENCIA}. Coloque o arquivo da voz do JARVIS com esse nome."
            )
        self.modelo.prepare_conditionals(str(REFERENCIA), exaggeration=EXAGERO)
        self.assinatura_amostra = hashlib.sha256(REFERENCIA.read_bytes()).hexdigest()[:12]

    def chave(self, texto: str) -> Path:
        base = f"{self.assinatura_amostra}|{MODELO}|{IDIOMA}|{EXAGERO}|{CFG}|{texto}"
        return CACHE / (hashlib.sha256(base.encode()).hexdigest() + ".wav")

    def falar(self, texto: str) -> bytes:
        texto = re.sub(r"\s+", " ", texto).strip()[:MAX_CARACTERES]
        arquivo = self.chave(texto)
        if arquivo.exists():
            return arquivo.read_bytes()

        # Frases curtas soam mais naturais e o modelo erra menos: gera por frase e junta.
        frases = [f for f in re.split(r"(?<=[.!?…])\s+", texto) if f.strip()] or [texto]
        pedacos = []
        with self.trava:
            for frase in frases:
                onda = self.modelo.generate(frase, language_id=IDIOMA, exaggeration=EXAGERO, cfg_weight=CFG)
                pedacos.append(onda.squeeze(0).detach().cpu().numpy())
                pedacos.append(np.zeros(int(self.modelo.sr * 0.18), dtype=np.float32))  # respiro entre frases
        audio = np.concatenate(pedacos)
        buffer = io.BytesIO()
        sf.write(buffer, audio, self.modelo.sr, format="WAV", subtype="PCM_16")
        dados = buffer.getvalue()
        arquivo.write_bytes(dados)
        return dados


voz = Voz()


@asynccontextmanager
async def ciclo_de_vida(_app):
    # Carrega em segundo plano: o servidor já responde /saude enquanto o modelo baixa e carrega.
    threading.Thread(target=voz.carregar, daemon=True).start()
    yield


app = FastAPI(title="Voz do JARVIS", lifespan=ciclo_de_vida)


@app.middleware("http")
async def cors(request: Request, chamada):
    # A central (uma página https) pode chamar este servidor direto no seu PC (http://localhost).
    # O Chrome exige estes cabeçalhos para permitir isso.
    if request.method == "OPTIONS":
        resposta = Response(status_code=204)
    else:
        resposta = await chamada(request)
    resposta.headers["Access-Control-Allow-Origin"] = request.headers.get("origin", "*")
    resposta.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    resposta.headers["Access-Control-Allow-Headers"] = "Content-Type, x-voz-token"
    resposta.headers["Access-Control-Allow-Private-Network"] = "true"
    resposta.headers["Vary"] = "Origin"
    return resposta


def conferir_token(recebido: str | None) -> None:
    if TOKEN and recebido != TOKEN:
        raise HTTPException(status_code=401, detail="Token de voz inválido")


@app.get("/saude")
def saude():
    return {
        "pronto": voz.pronto,
        "erro": voz.erro,
        "dispositivo": voz.dispositivo,
        "modelo": MODELO,
        "idioma": IDIOMA,
        "amostra": REFERENCIA.exists(),
        "frases_em_cache": len(list(CACHE.glob("*.wav"))),
    }


@app.post("/falar")
async def falar(request: Request, x_voz_token: str | None = Header(default=None)):
    conferir_token(x_voz_token)
    if not voz.pronto:
        raise HTTPException(status_code=503, detail=voz.erro or "A voz ainda está carregando")
    corpo = await request.json()
    texto = str(corpo.get("texto", "")).strip()
    if not texto:
        raise HTTPException(status_code=400, detail="Envie { texto }")
    inicio = time.time()
    # Gera fora do laço de eventos para o servidor continuar respondendo /saude.
    import anyio

    dados = await anyio.to_thread.run_sync(voz.falar, texto)
    print(f"🗣️  {len(texto)} caracteres em {time.time() - inicio:.1f}s", flush=True)
    return Response(content=dados, media_type="audio/wav")


@app.get("/ouvir")
async def ouvir(texto: str = "Online e à disposição, Senhor.", token: str | None = None):
    """Para testar no navegador: http://localhost:8765/ouvir?texto=Olá, Senhor."""
    conferir_token(token)
    if not voz.pronto:
        raise HTTPException(status_code=503, detail=voz.erro or "A voz ainda está carregando. Aguarde e atualize a página.")
    import anyio

    dados = await anyio.to_thread.run_sync(voz.falar, texto[:MAX_CARACTERES])
    return Response(content=dados, media_type="audio/wav")


@app.post("/amostra")
async def trocar_amostra(arquivo: UploadFile, x_voz_token: str | None = Header(default=None)):
    """Troca a amostra de voz sem mexer em arquivos (útil quando o servidor roda na nuvem)."""
    conferir_token(x_voz_token)
    dados = await arquivo.read()
    if len(dados) < 20_000:
        raise HTTPException(status_code=400, detail="Amostra muito curta: envie de 10 segundos a 1 minuto de fala")
    REFERENCIA.write_bytes(dados)
    if voz.modelo is not None:
        with voz.trava:
            voz.preparar_amostra()
    return JSONResponse({"ok": True, "mensagem": "Amostra trocada. As próximas falas usam a voz nova."})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.getenv("VOZ_HOST", "0.0.0.0"), port=int(os.getenv("VOZ_PORTA", "8765")))
