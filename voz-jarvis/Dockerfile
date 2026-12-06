# Servidor de voz do JARVIS para uma máquina com GPU NVIDIA (nuvem ou PC com Docker).
FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime

RUN apt-get update && apt-get install -y --no-install-recommends git ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY servidor.py .

# A amostra de voz NÃO vai na imagem: envie com POST /amostra ou monte em /app/referencia.mp3.
# O modelo é baixado na primeira vez e fica guardado em /root/.cache (monte um volume ali).
ENV VOZ_PORTA=8765
EXPOSE 8765
CMD ["python", "servidor.py"]
