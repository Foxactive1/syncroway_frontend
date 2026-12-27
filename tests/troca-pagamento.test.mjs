import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  canSwitchPaymentMethod,
  availableSwitchMethods,
  paymentFlowForMethod,
  paymentSwitchErrorMessage,
  createPaymentMethodSwitcher,
  isCardMinimumError,
  cardMinimumViolationsFromError,
} from '../js/regras.js';

const brl = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`;
const pending = (overrides = {}) => ({
  id: 7,
  code: 'SW7',
  status: 'pending',
  payment_status: 'pending',
  payment_method: 'card_online',
  total: '55.00',
  ...overrides,
});

test('troca cartão→Pix chama o endpoint e segue o fluxo Pix', async () => {
  const calls = [];
  const switcher = createPaymentMethodSwitcher({
    switchMethod: async (id, method) => {
      calls.push([id, method]);
      return { payment_method: method, orders: [{ id, payment_method: method }] };
    },
  });
  const orders = [pending(), pending({ id: 8, code: 'SW8', total: '30.00' })];
  const result = await switcher.switchOrders(orders, 'pix');
  assert.deepEqual(calls, [[7, 'pix'], [8, 'pix']]);
  assert.equal(result.payment_method, 'pix');
  assert.ok(orders.every((order) => order.payment_method === 'pix'));
  // A página segue o fluxo do novo método: Pix = QR consolidado.
  assert.equal(paymentFlowForMethod('pix'), 'pix-consolidated');
  assert.equal(paymentFlowForMethod('card_online'), 'card-link');
  assert.equal(paymentFlowForMethod('cash'), 'cash-confirmation');
});

test('mínimo ao trocar para cartão mostra erro sem trocar nem chamar o backend', async () => {
  let calls = 0;
  const switcher = createPaymentMethodSwitcher({
    switchMethod: async () => { calls += 1; },
  });
  const orders = [pending({ payment_method: 'pix', total: '12.49' })];
  await assert.rejects(
    switcher.switchOrders(orders, 'card_online'),
    (error) => {
      assert.equal(isCardMinimumError(error), true);
      const message = paymentSwitchErrorMessage(error, brl);
      assert.match(message, /R\$ 20,00 por pedido/);
      assert.match(message, /R\$ 12,49/);
      assert.match(message, /faltam R\$ 7,51/);
      return true;
    }
  );
  assert.equal(calls, 0);
  assert.equal(orders[0].payment_method, 'pix');
});

test('erro 409 do backend é tratado em pt-BR, sem trocar e sem vazar código', async () => {
  const backendError = Object.assign(
    new Error('Este pedido já foi pago e o método não pode ser trocado.'),
    {
      status: 409,
      code: 'order_already_paid',
      data: {
        error: 'order_already_paid',
        message: 'Este pedido já foi pago e o método não pode ser trocado.',
      },
    }
  );
  const switcher = createPaymentMethodSwitcher({
    switchMethod: async () => { throw backendError; },
  });
  const orders = [pending()];
  await assert.rejects(switcher.switchOrders(orders, 'cash'), (error) => {
    assert.equal(error.status, 409);
    assert.deepEqual(error.switchedOrderIds, []);
    assert.equal(
      paymentSwitchErrorMessage(error, brl),
      'Este pedido já foi pago e o método não pode ser trocado.'
    );
    return true;
  });
  assert.equal(orders[0].payment_method, 'card_online');

  // 409 de mínimo estruturado (error: code + detalhes por pedido).
  const minimumError = {
    status: 409,
    code: 'card_minimum_not_met',
    data: {
      error: 'card_minimum_not_met',
      message: 'Valor mínimo do cartão não atingido.',
      orders: [{ order_id: 7, code: 'SW7', amount: '12.49', missing_amount: '7.51' }],
    },
  };
  assert.equal(isCardMinimumError(minimumError), true);
  const [violation] = cardMinimumViolationsFromError(minimumError);
  assert.equal(violation.total, 12.49);
  assert.equal(violation.missing_amount, 7.51);
  assert.match(paymentSwitchErrorMessage(minimumError, brl), /faltam R\$ 7,51/);

  // Código cru sem message nunca aparece para o cliente.
  const rawCode = { status: 409, code: 'whatever', data: { error: 'whatever' }, message: 'whatever' };
  assert.doesNotMatch(paymentSwitchErrorMessage(rawCode, brl), /whatever/);
});

test('clique duplo não duplica a troca', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const switcher = createPaymentMethodSwitcher({
    switchMethod: async (id, method) => {
      calls += 1;
      await gate;
      return { payment_method: method, orders: [{ id, payment_method: method }] };
    },
  });
  const orders = [pending()];
  const first = switcher.switchOrders(orders, 'pix');
  const second = switcher.switchOrders(orders, 'pix');
  assert.equal(switcher.busy, true);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.equal(switcher.busy, false);

  // Retry de pedido já no método destino não chama de novo.
  const again = await switcher.switchOrders(orders, 'pix');
  assert.equal(calls, 1);
  assert.deepEqual(again.switchedOrderIds, []);
});

test('troca só para pendente não pago; destinos conforme a config pública', () => {
  assert.equal(canSwitchPaymentMethod(pending()), true);
  assert.equal(canSwitchPaymentMethod(pending({ payment_method: 'cash' })), true);
  assert.equal(canSwitchPaymentMethod(pending({ payment_status: 'paid' })), false);
  assert.equal(canSwitchPaymentMethod(pending({ status: 'cancelled' })), false);
  assert.equal(canSwitchPaymentMethod(pending({ status: 'delivered' })), false);
  assert.equal(canSwitchPaymentMethod(pending({ status: 'completed' })), false);
  assert.equal(canSwitchPaymentMethod(pending({ status: 'out_for_delivery' })), false);
  assert.equal(canSwitchPaymentMethod(pending({ payment_status: 'processing' })), false);

  const cfg = { payment_methods: ['cash', 'pix', 'card_online'], asaas_enabled: true };
  assert.deepEqual(availableSwitchMethods('card_online', cfg), ['pix', 'cash']);
  assert.deepEqual(availableSwitchMethods('pix', cfg), ['card_online', 'cash']);
  // Método desligado na config não é oferecido; online exige Asaas.
  assert.deepEqual(
    availableSwitchMethods('pix', { payment_methods: ['pix', 'cash'], asaas_enabled: true }),
    ['cash']
  );
  assert.deepEqual(
    availableSwitchMethods('cash', { payment_methods: ['cash', 'pix'], asaas_enabled: false }),
    []
  );
  // Sem config (leitura falhou): oferece todos, backend decide no 409.
  assert.deepEqual(availableSwitchMethods('cash', null), ['pix', 'card_online']);
});

test('contratos: endpoint, página de pagamento e Meus pedidos', async () => {
  const api = await readFile('js/api.js', 'utf8');
  const pagamento = await readFile('js/pagamento.js', 'utf8');
  const painel = await readFile('js/painel.js', 'utf8');

  // Endpoint exato do contrato, autenticado, body { payment_method }.
  assert.ok(api.includes('changePaymentMethod'));
  assert.ok(api.includes('`/orders/${id}/payment-method`'));
  assert.ok(api.includes('body: { payment_method }'));
  // Erro { error: code, message: pt-BR }: code fora da tela.
  assert.ok(api.includes('data?.message'));
  assert.ok(api.includes('/^[a-z][a-z0-9_]*$/'));

  // Página de pagamento: opção de troca com botões grandes, segue o
  // fluxo do novo método e trava clique duplo.
  assert.ok(pagamento.includes('Trocar método de pagamento'));
  assert.ok(pagamento.includes('data-switch-method'));
  assert.ok(pagamento.includes('btn-lg'));
  assert.ok(pagamento.includes('api.changePaymentMethod(id, method)'));
  assert.ok(pagamento.includes('showMethodFlow(method, orders)'));
  assert.ok(pagamento.includes('showCashConfirmation'));
  assert.ok(pagamento.includes('availableSwitchMethods(current, publicConfig)'));
  assert.ok(pagamento.includes('api.publicConfig()'));
  assert.ok(pagamento.includes('canSwitchPaymentMethod'));
  assert.ok(pagamento.includes('paymentSwitchErrorMessage(error, money)'));

  // Painel de mínimo: "Pagar com Pix" troca de verdade, sem cancelar
  // como saída principal; cancelar continua separado.
  assert.ok(pagamento.includes('Pagar com Pix'));
  assert.ok(!pagamento.includes('Cancelar e refazer com Pix'));
  assert.ok(!pagamento.includes('cancele este pedido e refaça'));
  assert.ok(pagamento.includes('id="sw-min-cancel"'));
  assert.ok(pagamento.includes('Cancelar pedido'));

  // Meus pedidos: ação de troca só para pendente não pago, levando
  // ao fluxo da página de pagamento.
  assert.ok(painel.includes('canSwitchPaymentMethod(row)'));
  assert.ok(painel.includes('Trocar método de pagamento'));
});
