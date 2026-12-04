# 📊 Rastreio de vendas

Painel de rastreamento de vendas: liga cada venda do gateway (Cakto, Ticto, Kiwify...) à campanha, conjunto e anúncio da Meta que a gerou, e cruza com o gasto para mostrar **lucro, ROAS, ROI e CPA** de verdade.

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
3. **Variáveis** no servidor: `META_ACCESS_TOKEN` (com `ads_read`), `META_AD_ACCOUNT_ID`, `JARVIS_API_TOKEN` e, opcionalmente, `RASTREIO_IMPOSTO_PCT`, `RASTREIO_TAXA_GATEWAY_PCT`, `RASTREIO_CUSTO_POR_VENDA`.

Painel: `https://SEU-SERVIDOR/r/painel` (login com o `JARVIS_API_TOKEN`).

## Métricas

| Métrica | Conta |
| - | - |
| Faturamento | soma das vendas aprovadas (reembolso e chargeback saem) |
| Receita líquida | faturamento − taxas do gateway − imposto − custo por venda |
| Lucro | receita líquida − gasto com anúncios |
| ROAS / ROI / CPA | faturamento ÷ gasto / lucro ÷ gasto / gasto ÷ vendas |
| Custo/IC | gasto ÷ inícios de checkout informados pela Meta |

Venda aprovada conta no dia em que foi paga; as demais, no dia em que foram criadas (fuso de Brasília).

## API

- `GET /r/api/resumo?de=AAAA-MM-DD&ate=AAAA-MM-DD&nivel=campanha|conjunto|anuncio` (header `x-jarvis-token`)
- `POST /r/api/sincronizar` com `{ "de": "...", "ate": "..." }` — reimporta o gasto de um período (ex.: histórico).
