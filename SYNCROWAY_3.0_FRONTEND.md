# SyncroWay 3.0 — Frontend/API contract

## Checkout e pagamento

- Checkout exibe frete por loja retornado pelo backend e não envia valores de frete como fonte de verdade.
- Formas de pagamento: dinheiro e cartão na entrega; Pix consolidado e cartão online hospedado no Asaas quando `public-config.asaas_enabled` estiver habilitado.
- Para Pix, o checkout cria os pedidos e envia seus IDs à página privada `pagamento.html?ids=...`.
- A tela de pagamento valida que os pedidos estão pendentes e selecionados para Pix, solicita CPF/CNPJ uma única vez e cria um único checkout consolidado.
- QR Code e Pix Copia e Cola são consultados pela API autenticada. O frontend nunca recebe nem armazena a API Key ou o token do webhook Asaas.
- O estado final é obtido por `GET /payments/checkouts/:id`; o frontend não considera o retorno do navegador como confirmação financeira.
- Não oferecemos boleto. Cartão online usa uma cobrança por pedido/loja e redireciona para a página hospedada pelo Asaas; nenhum dado de cartão é coletado no frontend.

## Contrato backend utilizado

- `GET /cart`: retorna subtotal, frete e total calculados pelo servidor.
- `GET /public-config`: publica `asaas_enabled` e `api_prefix`.
- `POST /checkout`: cria os pedidos e retorna os identificadores.
- `POST /payments/checkouts`: recebe `order_ids` e `cpf_cnpj`; cria uma cobrança Pix única para os pedidos do mesmo cliente.
- `GET /payments/checkouts/:id`: retorna estado, valor consolidado e pedidos associados.
- `GET /payments/checkouts/:id/pix`: retorna `encodedImage`, `payload` e `expirationDate` do Pix.
- `POST /webhooks/asaas`: recebe eventos autenticados e idempotentes do Asaas.

## Regras e segurança

- O backend valida titularidade, estado pendente, método Pix, ausência de cobrança anterior e carteira Asaas verificada por loja.
- O checkout consolidado persiste seus vínculos antes da chamada ao gateway. Timeout ambíguo não dispara nova cobrança automática.
- O split distribui 88% do subtotal de mercadorias às carteiras verificadas e mantém 12% como comissão da plataforma. A taxa de entrega não entra no split da loja.
- Nenhum dado de cartão é coletado no frontend.
- IDs de pedido/checkout são privados e exigem sessão autenticada de cliente.

## Limitações conhecidas

- Boleto e cartão online não estão habilitados neste contrato.
- A tela administrativa ainda não expõe as rotas de conciliação/cancelamento de checkout consolidado; essas operações permanecem restritas ao endpoint administrativo autenticado.
- O recebível do motorista no ledger não equivale a transferência bancária.

## Validação

Execute `npm test` e `npm run build` no frontend. No backend, execute a suíte pytest e a validação de migrações em banco de teste. Homologue a jornada completa no Sandbox antes de alterar as credenciais para Produção. Nenhum deploy ou alteração de dados de produção faz parte desta implementação.
