@echo off
rem ==========================================================================
rem  Voz propria do JARVIS (sem ElevenLabs) rodando no seu PC.
rem  1. Instale o Python 3.11 (python.org, marque "Add python.exe to PATH")
rem     e o Git for Windows (git-scm.com).
rem  2. Coloque a amostra da voz nesta pasta com o nome  referencia.mp3
rem  3. De dois cliques neste arquivo. Na primeira vez ele instala tudo
rem     (alguns GB, pode levar de 10 a 30 minutos). Depois liga em segundos.
rem  Deixe esta janela aberta enquanto usa a central do JARVIS.
rem ==========================================================================
cd /d "%~dp0"

if not exist referencia.mp3 (
  echo Coloque a amostra da voz nesta pasta com o nome referencia.mp3 e rode de novo.
  pause
  exit /b 1
)

where git >nul 2>nul || (
  echo Git nao encontrado. Instale o Git for Windows em https://git-scm.com e rode de novo.
  pause
  exit /b 1
)

if not exist .venv\Scripts\python.exe (
  echo Criando o ambiente da voz...
  py -3.11 -m venv .venv || python -m venv .venv || (
    echo Python 3.11 nao encontrado. Instale em https://www.python.org e rode de novo.
    pause
    exit /b 1
  )
  where nvidia-smi >nul 2>nul && (
    echo Placa NVIDIA encontrada: instalando a versao com GPU ^(rapida^)...
    .venv\Scripts\python -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124
  ) || (
    echo Sem placa NVIDIA: instalando a versao para processador ^(mais lenta^)...
    .venv\Scripts\python -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cpu
  )
  .venv\Scripts\python -m pip install -r requirements.txt || (
    echo A instalacao falhou. Tire um print desta janela e mande para o Claude.
    pause
    exit /b 1
  )
)

rem So aceita chamadas deste proprio computador.
set VOZ_HOST=127.0.0.1
echo.
echo Voz do JARVIS em http://localhost:8765  ^(na primeira vez ele baixa o modelo, cerca de 2 GB^)
.venv\Scripts\python servidor.py
pause
