import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  cleanDisplayText,
  fieldLabel,
  transactionTypeLabel,
  beneficiaryLabel,
  enumValueLabel,
  isMoneyField,
  isDateField,
  formatDateTime,
  formatAddress,
  paymentMethodLabel,
} from '../js/admin-helpers.js';

test('rótulos pt-BR: campo, tipo e beneficiário nunca crus', () => {
  assert.equal(fieldLabel('order_id'), 'Pedido');
  assert.equal(fieldLabel('delivery_address'), 'Endereço de entrega');
  assert.equal(fieldLabel('fee'), 'Taxa de entrega');
  assert.equal(fieldLabel('payment_status'), 'Pagamento');
  assert.equal(fieldLabel('created_at'), 'Criado em');
  assert.equal(fieldLabel('campo_novo_do_backend'), 'Detalhe');
  assert.equal(transactionTypeLabel('delivery_fee'), 'Taxa de entrega');
  assert.equal(transactionTypeLabel('store_receivable'), 'Repasse à loja');
  assert.equal(transactionTypeLabel('commission'), 'Comissão');
  assert.equal(transactionTypeLabel('tipo_novo'), 'Outro lançamento');
  assert.equal(beneficiaryLabel('driver'), 'Motorista');
  assert.equal(beneficiaryLabel('store'), 'Loja');
  assert.equal(beneficiaryLabel('platform'), 'Plataforma');
  assert.equal(beneficiaryLabel(null), 'Não identificado');
  assert.equal(enumValueLabel('out_of_stock'), 'Sem estoque');
  assert.equal(paymentMethodLabel('metodo_novo'), 'Não informado');
});

test('NULL nunca exibido e data nunca ISO crua', () => {
  assert.equal(cleanDisplayText('Rua A, 10 NULL'), 'Rua A, 10');
  assert.equal(cleanDisplayText('NULL'), '');
  assert.equal(formatAddress('Rua A, 10 NULL'), 'Rua A, 10');
  assert.equal(formatDateTime(null), '—');
  assert.equal(formatDateTime('lixo'), '—');
  const formatted = formatDateTime('2026-12-26T17:19:12.297248+00:00');
  assert.match(formatted, /26\/12\/2026/);
  assert.ok(!formatted.includes('T17:19'));
});

test('campos de dinheiro e data reconhecidos p/ formatar no card', () => {
  for (const key of ['total', 'price', 'fee', 'delivery_fee', 'amount']) {
    assert.ok(isMoneyField(key), key);
  }
  assert.ok(isDateField('created_at') && isDateField('delivered_at'));
  assert.ok(!isDateField('quando'));
});

test('painel sem tabelas: listas em cards com ações preservadas', async () => {
  const painel = await readFile('js/painel.js', 'utf8');
  const css = await readFile('css/polish.css', 'utf8');
  assert.ok(!painel.includes('<table'), 'nenhuma tabela no painel');
  assert.ok(!painel.includes('table-responsive'));
  for (const raw of ['Order Id', 'Delivery Address', 'Created At', 'Payment Status']) {
    assert.ok(!painel.includes(raw), raw);
  }
  assert.ok(painel.includes('function dataCards('));
  assert.ok(painel.includes('function listCard('));
  assert.ok(painel.includes('sw-list-grid'));
  // Ações preservadas nos cards.
  for (const action of [
    'order-detail', 'order-refund', 'manage-payment', 'transaction-settle',
    'admin-user-edit', 'admin-user-active', 'admin-store-active',
    'admin-store-orders', 'admin-driver-approve', 'admin-driver-available',
    'admin-driver-active', 'order-cancel', 'delivery-complete',
  ]) {
    assert.ok(painel.includes(`data-action="${action}"`), action);
  }
  assert.ok(painel.includes('settleState(row)'));
  assert.ok(painel.includes('id="sw-tx-filter"'));
  assert.ok(painel.includes('id="sw-user-search"'));
  // CSS mobile primeiro, sem largura mínima que force rolagem.
  assert.ok(css.includes('.sw-list-grid'));
  assert.ok(css.includes('grid-template-columns: minmax(0, 1fr)'));
  assert.ok(css.includes('.sw-card-actions .btn'));
  assert.ok(css.includes('min-height: 44px'));
  assert.ok(!css.includes('#sw-body .table { min-width: 760px; }'));
});
