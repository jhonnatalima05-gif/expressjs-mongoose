# Voz própria do JARVIS

A voz do JARVIS gerada por um **modelo aberto que roda numa máquina sua**: sem ElevenLabs, sem assinatura de voz, sem limite de caracteres. O modelo (Chatterbox Multilingual V3, licença MIT) **clona a voz a partir de uma amostra** de 10 segundos a 1 minuto e fala em português.

> O modelo foi publicado pela Resemble AI e, desde agosto de 2026, não recebe mais atualizações, mas continua público sob licença MIT. Depois de baixado, ele é seu e roda sem depender de ninguém.

## Onde rodar

| Opção | Velocidade | Custo | Quando escolher |
|---|---|---|---|
| **No seu PC com placa NVIDIA** | rápida (1–3 s por resposta) | grátis | a central fica aberta nesse PC |
| No seu PC sem placa NVIDIA | lenta (pode levar 10–40 s) | grátis | só para testar |
| Servidor com GPU na nuvem (Docker) | rápida | paga por hora/uso de GPU | voz 24h com o PC desligado, ou para o celular |

As frases que ele mais fala ("Pois não, Senhor?", "Um momento, Senhor."…) ficam prontas no cache e saem na hora. Respostas repetidas também.

## No seu PC (Windows)

1. Instale o **Python 3.11** (python.org, marque *Add python.exe to PATH*) e o **Git for Windows** (git-scm.com).
2. Baixe esta pasta `voz-jarvis` do GitHub para o seu PC.
3. Coloque a sua amostra de voz nela com o nome **`referencia.mp3`**.
4. Dê dois cliques em **`iniciar-voz-windows.cmd`**. Na primeira vez ele instala tudo e baixa o modelo (alguns GB, 10 a 30 minutos). Depois liga em segundos.
5. Na central do JARVIS, em **configurações** → *Voz própria no seu PC*, coloque `http://localhost:8765` → **testar voz**. Deve aparecer **"✅ voz própria pronta"**.

Deixe a janela preta do servidor aberta enquanto usa a central. Para ela abrir sozinha ao ligar o computador, coloque um atalho de `iniciar-voz-windows.cmd` na pasta `shell:startup` (Win+R).

## Na nuvem (Docker, máquina com GPU NVIDIA)

```bash
docker build -t voz-jarvis .
docker run --gpus all -p 8765:8765 -e VOZ_TOKEN=uma-senha-longa -v voz-modelo:/root/.cache voz-jarvis
# envie a amostra uma vez (ela não vai dentro da imagem):
curl -X POST https://SEU-SERVIDOR:8765/amostra -H "x-voz-token: uma-senha-longa" -F "arquivo=@referencia.mp3"
```

No Railway do JARVIS: `VOZ_PROPRIA_URL=https://SEU-SERVIDOR:8765` e `VOZ_PROPRIA_TOKEN=uma-senha-longa`.

## Conferir

- `http://localhost:8765/ouvir` toca a voz do JARVIS no navegador; troque a frase com `?texto=...`.
- `http://localhost:8765/saude` mostra se a voz está pronta, em que hardware roda e quantas frases estão no cache.
- No Telegram, `/status` mostra qual voz o JARVIS está usando.

## Ordem que a central usa

1. Voz própria no seu PC (se configurada);
2. voz pelo servidor do JARVIS (voz própria na nuvem ou, se você quiser, ElevenLabs);
3. voz do próprio aparelho. Ele nunca fica mudo.

## Ajustes finos (variáveis do servidor de voz)

- `VOZ_EXAGERO` (0 a 1, padrão 0,5): mais alto deixa a fala mais expressiva.
- `VOZ_CFG` (0 a 1, padrão 0,5): mais baixo deixa a fala mais pausada.

**Privacidade:** a amostra (`referencia.*`) e o cache nunca vão para o GitHub (estão no `.gitignore`). Com a amostra, qualquer pessoa conseguiria clonar a voz do JARVIS.
