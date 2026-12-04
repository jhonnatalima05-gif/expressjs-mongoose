# 📊 Rastreio de vendas

Painel de rastreamento de vendas: liga cada venda da plataforma (Hotmart, Kiwify, Eduzz, Monetizze, Braip, Perfect Pay, Ticto, Cakto) à campanha, conjunto e anúncio da Meta que a gerou, e cruza com o gasto para mostrar **lucro, ROAS, ROI e CPA** de verdade.

## Como funciona

```
Anúncio (UTMs dinâmicas) ──► Página de vendas + /r/t.js ──► Checkout (utm_* + sck) ──► Webhook /webhook
                                     │ registra a visita                                     │
                                     ▼                                                       ▼
                                 RastreioVisita ◄──────── sck = id do visitante ───── RastreioPedido
                                                                                             │
                   Marketing API da Meta (a cada 15 min) ──► RastreioGasto ──► /r/painel ◄───┘
```

1. **Script** (`/r/t.js`): guarda as UTMs do anúncio por 30 dias, cria o cookie `_fbc` a partir do `fbclid`, registra a visita e acrescenta `utm_*` + `sck=<id do visitante>` a todo link externo da página (inclusive os criados depois).
2. **Webhook** (`/webhook`, o mesmo de antes): cada evento atualiza **um** pedido por id, com o status mais recente (pendente → aprovado → reembolsado/chargeback; um evento atrasado não desfaz um mais novo). As UTMs vêm do próprio webhook; o que faltar é completado pela visita do `sck`.
3. **Evento de compra da Meta (CAPI)**: agora vai com `fbc`, `fbp`, IP e navegador do visitante — melhora a correspondência do evento com o clique.
4. **Gasto**: importado por anúncio e por dia (hoje e ontem a cada 15 min).
5. **Localização**: cada venda recebe estado/cidade pelo endereço do checkout; quando não há endereço (comum no Pix), o estado vem do DDD do telefone. O painel mostra isso num globo 3D (desenhado em canvas, sem bibliotecas externas; continentes de `rastreio/web/terra.json`, gerado a partir do Natural Earth, domínio público).

## Instalação (3 passos)

1. **Script na página de vendas**, antes de `</head>`:
   ```html
   <script src="https://SEU-SERVIDOR/r/t.js" async></script>
   ```
   Botão que abre o checkout por JavaScript: `location.href = Rastreio.link("https://pay.cakto.com.br/SEU_LINK")`.
2. **Parâmetros de URL** em todos os anúncios (Anúncio → Rastreamento → Parâmetros de URL):
   ```
   utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_medium={{adset.name}}|{{adset.id}}&utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}
   ```
   O `|id` no final faz a venda casar com o gasto mesmo que você renomeie a campanha.
3. **Webhook da plataforma de vendas**: cadastre o endereço da sua plataforma e marque todos os eventos de venda (ver tabela abaixo).
4. **Variáveis** no servidor: `META_ACCESS_TOKEN` (com `ads_read`), `META_AD_ACCOUNT_ID`, `JARVIS_API_TOKEN` e, opcionalmente, `RASTREIO_IMPOSTO_PCT`, `RASTREIO_TAXA_GATEWAY_PCT`, `RASTREIO_CUSTO_POR_VENDA`.

Painel: `https://SEU-SERVIDOR/r/painel` (login com o `JARVIS_API_TOKEN`).

## Plataformas de venda

Cada plataforma tem o seu endereço. O `/webhook` sem nome continua funcionando e reconhece a plataforma pelo formato do aviso. Os tradutores ficam em `src/jarvis/plataformas.ts`.

| Plataforma | Endereço do webhook | Token (opcional, recomendado) | Como a origem chega |
|---|---|---|---|
| Hotmart | `/webhook/hotmart` (webhook 2.0) | `HOTMART_WEBHOOK_TOKEN` = hottok (header `X-HOTMART-HOTTOK`) | `sck`/`src` do link → visita do script |
| Kiwify | `/webhook/kiwify` | `KIWIFY_WEBHOOK_TOKEN` (assinatura `?signature=`) | `TrackingParameters` (utm_*, sck, src) |
| Eduzz | `/webhook/eduzz` (webhook novo ou postback antigo) | `EDUZZ_WEBHOOK_TOKEN` | `utm` / `utm_*` |
| Monetizze | `/webhook/monetizze` (postback) | `MONETIZZE_WEBHOOK_TOKEN` = chave única | `utm_*`, `src` |
| Braip | `/webhook/braip` (postback) | `BRAIP_WEBHOOK_TOKEN` = basic_authentication | `utm_*`, `src` |
| Perfect Pay | `/webhook/perfectpay` | `PERFECTPAY_WEBHOOK_TOKEN` = token | `metadata` (utm_*, src) |
| Ticto | `/webhook/ticto` | `TICTO_WEBHOOK_TOKEN` = token | `tracking` (utm_*, sck) |
| Cakto | `/webhook/cakto` | `CAKTO_WEBHOOK_SECRET` | `utm_*`, `sck` no próprio pedido |

Sem a variável do token, o aviso é aceito e o log mostra um alerta. Status e método de cada plataforma viram um vocabulário só (`paid`, `waiting_payment`, `refused`, `canceled`, `refund_requested`, `refunded`, `chargeback` / `pix`, `credit_card`, `boleto`), e valores em centavos (Kiwify, Braip, Ticto) são convertidos para reais.

Se uma plataforma mudar o formato do aviso, ajuste o tradutor dela em `plataformas.ts`: cada um tenta os caminhos conhecidos e, se não achar, procura o campo pelo nome em qualquer lugar do corpo.

## Assinaturas (vender o Trackcash para outras pessoas)

Cada cliente tem uma **conta** com os próprios dados: visitas, pedidos, gasto da Meta e Pixel. O dono do servidor
continua entrando com o `JARVIS_API_TOKEN` e vê os dados dele, separados dos clientes.

| Plano | Preço | O que libera |
|---|---|---|
| Essencial | R$ 57,90/mês | 1 conta de anúncios, todas as plataformas, painel (lucro, ROAS, CPA), custos, reembolsos, Pix, alertas, resumo diário, app com notificação |
| Pro | R$ 97,90/mês | até 5 contas de anúncios, IA (assistente, diagnóstico, criativos), criativo cansado, regras automáticas, Google Ads, TikTok Ads, WhatsApp, CAPI, MCP, globo, funil, 2 membros |
| Escala | R$ 197,90/mês | até 20 contas de anúncios, copiloto de orçamento, 5 projetos, 10 membros, relatório para cliente |

Os limites ficam em `RECURSOS` (`src/rastreio/contas.ts`) e são aplicados no servidor.

**Cobrança pela Cakto.** Crie três produtos de assinatura mensal (Essencial, Pro e Escala) e um webhook só desses produtos
apontando para `POST /assinatura/cakto`, marcando os eventos de compra aprovada, reembolso, chargeback e todos os
`subscription_*`. Salve o segredo em `TRACKCASH_CAKTO_SECRET` e os ids em `TRACKCASH_PRODUTO_ESSENCIAL`/`TRACKCASH_PRODUTO_PRO`/`TRACKCASH_PRODUTO_ESCALA`.

| Evento da Cakto | Conta |
|---|---|
| `purchase_approved`, `subscription_created`, `subscription_renewed`, `subscription_late_recovered`, `subscription_resumed` | **ativa** (cria a conta e manda o convite por e-mail na primeira vez; troca o plano) |
| `subscription_late`, `subscription_renewal_refused` | **atrasada**: painel bloqueado, dados continuam chegando |
| `subscription_paused`, `subscription_canceled`, `refund`, `chargeback` | **cancelada**: painel bloqueado e coleta parada |

Upgrade/downgrade é uma assinatura nova: atraso ou cancelamento da assinatura antiga não mexe na conta.

**Teste grátis de 7 dias.** Em cada oferta de assinatura da Cakto, preencha *Dias de teste* = 7. O cliente cadastra o
cartão, a conta é criada **ativa** na hora (com a data `testeAte`, mostrada no painel e no e-mail de boas-vindas) e a
Cakto cobra a 1ª mensalidade sozinha no 8º dia. Se essa cobrança falhar, a Cakto cancela a assinatura e a conta é
bloqueada pelo `subscription_canceled`. A primeira renovação paga apaga o `testeAte`.

**O que o cliente faz:** abre o link do e-mail, cria a senha em `/r/painel`, e em *Minha conta* cola o token da Meta e o
id da conta de anúncios. O script (`/r/t.js?c=CHAVE`) e os webhooks (`/webhook/<plataforma>/CHAVE`) já aparecem com a
chave dele em *Como instalar*. Sem e-mail configurado, o dono gera o link na seção *Clientes* do painel.

> Para ler contas de anúncio de terceiros com um app só seu, a Meta exige Verificação da Empresa e Revisão do App
> (`ads_read`). Até lá, cada cliente cola um token próprio (usuário do sistema do Gerenciador de Negócios dele).

## Recursos do painel

| Recurso | Onde | Plano |
|---|---|---|
| Custos (imposto, gateway, custo por venda, coprodução, custo por produto) | Minha conta → Custos | todos |
| Reembolso por campanha, vendas por plataforma, conversão do Pix | Dashboard | todos |
| Alertas (gasto sem venda, webhook ou script parado, Pix caindo, CPA acima do limite, reembolso alto, erro de integração, criativo cansado) | sino do painel + push/e-mail/WhatsApp | todos |
| Resumo diário (na hora escolhida) e previsão de hoje e do mês | Dashboard / avisos | todos |
| App instalável com notificação de venda (PWA: `/r/manifest.webmanifest`, `/r/sw.js`) | Minha conta → Avisos | todos |
| Assistente de IA, diagnóstico do dia, análise de criativos | Dashboard / Criativos | Pro |
| Regras automáticas (avisar, pausar) e detector de criativo cansado | Regras / Criativos | Pro |
| Google Ads e TikTok Ads (gasto + envio das compras) | Minha conta | Pro |
| Rastreio do WhatsApp (`/r/w/CHAVE?tel=…&msg=…` → código na mensagem → `/r/c/CHAVE/CÓDIGO` até o checkout) | WhatsApp | Pro |
| Conexão com ChatGPT/Claude por MCP (`POST /r/mcp`, chave `tc_…`) | Minha conta → Conectar IA | Pro |
| Copiloto de orçamento (aumentar/reduzir até 50% por vez), projetos, relatório para cliente | Regras / Minha conta | Escala |

O vigia roda a cada 15 minutos: sincroniza Meta, Google e TikTok, avalia as regras (cada regra dispara no máximo uma vez
por dia por alvo), abre e fecha alertas e manda o resumo diário. Toda ação nos anúncios fica no histórico (`/r/api/acoes`).

## Métricas

| Métrica | Conta |
| - | - |
| Faturamento | soma das vendas aprovadas (reembolso e chargeback saem) |
| Receita líquida | faturamento − taxas do gateway − imposto − custo por venda − coprodução − custo do produto |
| Lucro | receita líquida − gasto com anúncios |
| ROAS / ROI / CPA | faturamento ÷ gasto / lucro ÷ gasto / gasto ÷ vendas |
| Custo/IC | gasto ÷ inícios de checkout informados pela Meta |

Venda aprovada conta no dia em que foi paga; as demais, no dia em que foram criadas (fuso de Brasília).

## API

- `GET /r/api/resumo?de=AAAA-MM-DD&ate=AAAA-MM-DD&nivel=campanha|conjunto|anuncio` (header `x-jarvis-token` do dono ou `Authorization: Bearer <sessão>` do cliente)
- `POST /r/api/sincronizar` com `{ "de": "...", "ate": "..." }` — reimporta o gasto de um período (ex.: histórico).
- `POST /r/api/login` `{ email, senha }`, `POST /r/api/senha` `{ convite, senha }`, `POST /r/api/esqueci` `{ email }`
- `GET`/`PUT /r/api/conta` — dados do cliente (token da Meta, contas de anúncio, Pixel, tokens das plataformas, troca de senha)
- `GET`/`POST /r/api/admin/contas`, `PUT /r/api/admin/contas/:id`, `POST /r/api/admin/contas/:id/convite` — só o dono
- `POST /assinatura/cakto` — webhook de cobrança das assinaturas
