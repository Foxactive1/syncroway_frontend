import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  formatAddress,
  settleState,
  transactionParams,
  paymentMethodLabel,
} from '../js/admin-helpers.js';

test('formatAddress never renders NULL or raw dict/JSON', () => {
  assert.equal(formatAddress(null), 'Endereço não informado');
  assert.equal(formatAddress('NULL'), 'Endereço não informado');
  assert.equal(formatAddress(''), 'Endereço não informado');
  assert.equal(formatAddress('Rua das Flores, 123'), 'Rua das Flores, 123');
  assert.equal(
    formatAddress({ street: 'Av. Paulista', number: '1000',
                    neighborhood: 'Bela Vista', city: 'São Paulo',
                    state: 'SP', zipcode: '01310-100' }),
    'Av. Paulista, 1000 · Bela Vista · São Paulo/SP · CEP 01310-100');
  // Dicionário Python legado gravado como texto (caso real das entregas).
  const legacy = "{'zipcode': '01310-100', 'street': 'Av. Paulista', " +
    "'number': '1000', 'complement': None, 'neighborhood': 'Bela Vista'}";
  const formatted = formatAddress(legacy);
  assert.ok(formatted.includes('Av. Paulista, 1000'));
  assert.ok(!formatted.includes('{') && !formatted.includes('None'));
  assert.equal(formatAddress('{"street":"Rua A","number":10}'), 'Rua A, 10');
  assert.equal(formatAddress('{quebrado'), 'Endereço não informado');
});

test('settleState follows can_settle and always explains blocks', () => {
  assert.deepEqual(settleState({ can_settle: true, status: 'pending' }),
    { enabled: true, reason: '' });
  const unpaid = settleState({
    can_settle: false, status: 'pending',
    settle_blocked_reason: 'pedido ainda não foi pago pelo cliente' });
  assert.equal(unpaid.enabled, false);
  assert.match(unpaid.reason, /não foi pago/);
  const escrow = settleState({
    can_settle: false, settle_blocked_reason: 'escrow ativo — libera em X' });
  assert.equal(escrow.enabled, false);
  assert.match(escrow.reason, /escrow/);
  // Backend antigo sem can_settle: só libera com pagamento confirmado.
  assert.equal(settleState({ status: 'pending',
    order_payment_status: 'pending' }).enabled, false);
  assert.equal(settleState({ status: 'pending',
    order_payment_status: 'paid' }).enabled, true);
  assert.equal(settleState({ status: 'settled' }).enabled, false);
});

test('transactionParams paginates with limit+1 and carries filters', () => {
  assert.deepEqual(transactionParams({ page: 0, pageSize: 50 }),
    { limit: 51, offset: 0 });
  assert.deepEqual(
    transactionParams({ page: 2, pageSize: 50, status: 'pending',
                        type: 'delivery_fee', orderId: '30' }),
    { limit: 51, offset: 100, status: 'pending',
      type: 'delivery_fee', order_id: '30' });
  assert.deepEqual(transactionParams({ status: '', type: '', orderId: ' ' }),
    { limit: 51, offset: 0 });
});

test('paymentMethodLabel translates known methods', () => {
  assert.equal(paymentMethodLabel('pix'), 'Pix');
  assert.equal(paymentMethodLabel('card_online'), 'Cartão online');
  assert.equal(paymentMethodLabel(null), 'Não informado');
});

test('painel wires etapa 1: can_settle, filters, address, order detail', async () => {
  const painel = await readFile('js/painel.js', 'utf8');
  const api = await readFile('js/api.js', 'utf8');
  assert.ok(painel.includes('settleState(row)'));
  assert.ok(painel.includes('disabled title='));
  assert.ok(painel.includes('transactionParams(adminTxState)'));
  assert.ok(painel.includes('sw-tx-next') && painel.includes('sw-tx-prev'));
  assert.ok(painel.includes('formatAddress(value)'));
  assert.ok(painel.includes('"delivery_address", "fee"'));
  assert.ok(painel.includes('data-action="order-detail"'));
  assert.ok(painel.includes('api.adminOrder(id)'));
  assert.ok(api.includes('adminOrder:'));
  assert.ok(api.includes('/admin/orders/${id}'));
});
