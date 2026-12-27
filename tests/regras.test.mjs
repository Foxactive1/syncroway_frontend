import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  statusLabel,
  statusBadgeClass,
  checkoutStateMessage,
  DEAD_CHARGE_STATES,
  needsCashConfirmation,
  cashConfirmationMessage,
  refundableAmount,
  canRefund,
  refundAmountError,
  refundReasonRequired,
  parseMoneyInput,
  canCustomerCancel,
  canResumePayment,
  cardMinimumViolations,
  cardMinimumMessage,
  orderCardMinimumViolations,
  isCardMinimumError,
  cardMinimumViolationsFromError,
} from '../js/regras.js';

const brl = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`;

test('estados novos têm rótulo pt-BR e badge, nunca crus', () => {
  for (const state of [
    'chargeback',
    'chargeback_review',
    'partially_refunded',
    'expired',
    'gateway_review',
    'partial_refund_review',
    'paid_after_cancel_review',
    'cancel_review',
    'unknown',
    'refused',
    'overdue',
  ]) {
    assert.notEqual(statusLabel(state), state, state);
    assert.ok(statusBadgeClass(state).startsWith('text-bg-'), state);
  }
  assert.equal(statusLabel('chargeback'), 'Chargeback');
  assert.equal(statusLabel('expired'), 'Expirado');
  // Desconhecido também não vaza em inglês.
  assert.equal(statusLabel('some_new_state'), 'Em processamento');
});

test('mensagem do checkout por estado, sem status cru', () => {
  for (const state of [...DEAD_CHARGE_STATES, 'unknown', 'gateway_review']) {
    const message = checkoutStateMessage(state);
    assert.ok(!message.includes(`status: ${state}`), state);
    assert.ok(message.length > 20, state);
  }
  assert.match(checkoutStateMessage('expired'), /nova cobrança/);
  assert.match(checkoutStateMessage('unknown'), /Não gere outro Pix/);
});

test('cash: confirmação só para offline não pago', () => {
  assert.equal(
    needsCashConfirmation({ payment_method: 'cash', payment_status: 'pending' }),
    true
  );
  assert.equal(
    needsCashConfirmation({
      payment_method: 'card_on_delivery',
      payment_status: 'pending',
    }),
    true
  );
  assert.equal(
    needsCashConfirmation({ payment_method: 'cash', payment_status: 'paid' }),
    false
  );
  assert.equal(
    needsCashConfirmation({ payment_method: 'pix', payment_status: 'pending' }),
    false
  );
  assert.match(
    cashConfirmationMessage(
      { payment_method: 'cash', total: '42.90' },
      brl
    ),
    /R\$ 42,90/
  );
});

test('estorno: saldo, papel, valor e motivo', () => {
  const order = {
    total: '100.00',
    refunded_amount: '30.00',
    payment_status: 'paid',
    payment_method: 'pix',
  };
  assert.equal(refundableAmount(order), 70);
  assert.equal(canRefund(order, 'admin'), true);
  assert.equal(canRefund(order, 'merchant'), false);
  assert.equal(canRefund({ ...order, payment_status: 'pending' }, 'admin'), false);
  assert.equal(
    canRefund({ ...order, refunded_amount: '100.00' }, 'admin'),
    false
  );
  assert.equal(refundAmountError(70, order), null);
  assert.match(refundAmountError(70.01, order), /saldo/);
  assert.match(refundAmountError(0, order), /maior que zero/);
  assert.equal(refundReasonRequired(order), false);
  assert.equal(
    refundReasonRequired({ ...order, payment_method: 'cash' }),
    true
  );
  assert.equal(parseMoneyInput('12,50'), 12.5);
  assert.equal(parseMoneyInput('1.234,56'), 1234.56);
  assert.ok(Number.isNaN(parseMoneyInput('')));
});

test('cliente: cancelar só não pago e não enviado; finais sem botão', () => {
  const base = { status: 'pending', payment_status: 'pending', payment_method: 'pix' };
  assert.equal(canCustomerCancel(base), true);
  assert.equal(canCustomerCancel({ ...base, status: 'ready' }), true);
  assert.equal(canCustomerCancel({ ...base, payment_status: 'paid' }), false);
  assert.equal(canCustomerCancel({ ...base, status: 'out_for_delivery' }), false);
  assert.equal(canCustomerCancel({ ...base, status: 'delivered' }), false);
  assert.equal(canCustomerCancel({ ...base, status: 'cancelled' }), false);
});

test('cliente: retomar cobrança online morta/pendente, não final', () => {
  const base = { status: 'pending', payment_status: 'expired', payment_method: 'pix' };
  assert.equal(canResumePayment(base), true);
  assert.equal(
    canResumePayment({ ...base, payment_status: 'pending', payment_method: 'card_online' }),
    true
  );
  assert.equal(canResumePayment({ ...base, payment_status: 'paid' }), false);
  assert.equal(canResumePayment({ ...base, status: 'cancelled' }), false);
  assert.equal(canResumePayment({ ...base, payment_method: 'cash' }), false);
});

test('mínimo de cartão por loja no checkout', () => {
  const groups = [
    { store_name: 'Loja A', total: 19.99 },
    { store_name: 'Loja B', total: 20 },
    { store_name: 'Loja C', total: 55.5 },
  ];
  const violations = cardMinimumViolations(groups);
  assert.deepEqual(violations.map((g) => g.store_name), ['Loja A']);
  assert.match(cardMinimumMessage(violations, brl), /R\$ 20,00 por pedido/);
  assert.match(cardMinimumMessage(violations, brl), /Loja A/);
  assert.equal(cardMinimumViolations([{ total: 20 }]).length, 0);
});

test('contratos: telas chamam as rotas dos lotes', async () => {
  const api = await readFile('js/api.js', 'utf8');
  const painel = await readFile('js/painel.js', 'utf8');
  const checkout = await readFile('js/checkout.js', 'utf8');
  const pagamento = await readFile('js/pagamento.js', 'utf8');

  // Cash do motorista com confirmação e tratamento do 409.
  assert.ok(api.includes('cash_received'));
  assert.ok(painel.includes('cash_confirmation_required'));
  assert.ok(painel.includes('needsCashConfirmation'));
  assert.ok(painel.includes('data-order-id'));

  // Estorno admin com idempotência e saldo.
  assert.ok(api.includes('/admin/orders/${id}/refund'));
  assert.ok(api.includes('idempotency_key'));
  assert.ok(painel.includes('openRefundModal'));
  assert.ok(painel.includes('canRefund(row, session.role)'));

  // Cancelar/retomar do cliente.
  assert.ok(painel.includes('api.cancelOrder(id)'));
  assert.ok(painel.includes('canCustomerCancel'));
  assert.ok(painel.includes('Retomar pagamento'));

  // Mínimo de cartão antes de criar pedido.
  assert.ok(checkout.includes('cardMinimumViolations'));
  assert.ok(
    checkout.indexOf('cardMinimumViolations(totals)') <
      checkout.indexOf('api.checkout(payload)')
  );

  // Pagamento: estados pt-BR e nova cobrança para morta.
  assert.ok(pagamento.includes('checkoutStateMessage'));
  assert.ok(pagamento.includes('Gerar nova cobrança Pix'));
  assert.ok(!pagamento.includes('O checkout está com status:'));
});

test('regressão PR #23: admin completo e contratos antigos preservados', async () => {
  const api = await readFile('js/api.js', 'utf8');
  const painel = await readFile('js/painel.js', 'utf8');
  const pagamento = await readFile('js/pagamento.js', 'utf8');
  // Gestão admin que a base antiga da PR #23 havia apagado.
  for (const fn of ['bindAdminFinance','bindAdminUsers','bindAdminStores','bindAdminDrivers','bindAdminTransactions','openOrderDetailModal','openAdminUserModal','openAdminDriverModal'])
    assert.ok(painel.includes(`function ${fn}`), fn);
  assert.ok(api.includes('adminOrder:') && api.includes('adminUpdateUser:'));
  // Erro do gateway continua sanitizado; lote validado antes de cobrar.
  assert.ok(api.includes('sandbox|invalid_value'));
  assert.ok(api.includes('body: { cpf_cnpj, order_ids }'));
  assert.ok(pagamento.includes('CARD_MINIMUM_AMOUNT'));
  assert.ok(pagamento.includes('api.createPayment(order.id, cpf, orderIds)'));
});

test('sitemap só lista rotas que existem', async () => {
  const sitemap = await readFile('sitemap.xml', 'utf8');
  for (const dead of ['/categorias','/lojas','/servicos','/produto</loc>'])
    assert.ok(!sitemap.includes(dead), dead);
  assert.ok(sitemap.includes('https://syncroway.com.br/</loc>'));
});

test('reavaliação checkout: faltam, Pix, cancelar e erro do backend', async () => {
  const checkout = await readFile('js/checkout.js', 'utf8');
  const pagamento = await readFile('js/pagamento.js', 'utf8');

  // Valor que falta por loja (ex.: R$ 12,49 -> faltam R$ 7,51).
  const [v] = cardMinimumViolations([{ store_name: 'Loja A', total: 12.49 }]);
  assert.equal(v.missing_amount, 7.51);
  assert.match(cardMinimumMessage([v], brl), /faltam R\$ 7,51/);
  // Acima do mínimo segue normal.
  assert.equal(cardMinimumViolations([{ total: 20 }, { total: 99 }]).length, 0);

  // Painel com ações grandes antes de criar pedido/cobrança.
  for (const label of ['Pagar com Pix', 'Adicionar itens', 'Cancelar'])
    assert.ok(checkout.includes(label), label);
  assert.ok(checkout.includes('btn-lg'));
  assert.ok(checkout.includes('id="sw-card-minimum-panel"'));
  assert.ok(checkout.includes('id="sw-card-minimum-hint"'));
  // Trocar para Pix não cria pedido duplicado: só muda o método e submete.
  assert.ok(checkout.includes('methodSelect.value = "pix"'));
  assert.ok(checkout.indexOf('showPanel(violations)') <
    checkout.indexOf('api.checkout(payload)'));
  // Cancelar só fecha o painel (nenhuma chamada de criação).
  assert.ok(checkout.includes("data-action=\"cancel\""));

  // Erro estruturado do backend tratado igual (corrida/preço mudou).
  const err = { code: 'card_minimum_not_met', data: { code: 'card_minimum_not_met',
    orders: [{ store_name: 'Loja A', code: 'SW1', amount: '12.49', missing_amount: '7.51' }] } };
  assert.equal(isCardMinimumError(err), true);
  assert.equal(isCardMinimumError(new Error('x')), false);
  const [fromErr] = cardMinimumViolationsFromError(err);
  assert.equal(fromErr.total, 12.49);
  assert.equal(fromErr.missing_amount, 7.51);
  assert.ok(checkout.includes('isCardMinimumError(error)'));
  assert.ok(pagamento.includes('isCardMinimumError(error)'));

  // Pagamento: pré-valida pedidos antes de gerar cobrança e oferece saída.
  const [ov] = orderCardMinimumViolations([{ id: 1, code: 'SW1', total: 12.49 }]);
  assert.equal(ov.missing_amount, 7.51);
  assert.ok(pagamento.includes('orderCardMinimumViolations(orders)'));
  assert.ok(pagamento.indexOf('orderCardMinimumViolations(orders)') <
    pagamento.indexOf('api.createPayment'));
  // Pedido já criado: "Pagar com Pix" troca o método pelo endpoint,
  // sem cancelar/refazer; cancelar é opção separada.
  assert.ok(pagamento.includes('Pagar com Pix'));
  assert.ok(!pagamento.includes('Cancelar e refazer com Pix'));
  assert.ok(pagamento.includes('changePaymentMethod'));
  assert.ok(pagamento.includes('api.cancelOrder(order.id)'));
  // Pix abaixo de R$ 20 não é bloqueado pelo mínimo do cartão.
  assert.ok(!pagamento.includes('belowMinimum'));
});
