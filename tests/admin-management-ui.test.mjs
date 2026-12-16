import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('admin management views use the supported finance, user and driver API contracts', async () => {
  const painel = await readFile('js/painel.js', 'utf8');
  const api = await readFile('js/api.js', 'utf8');

  assert.ok(painel.includes('api.adminFinance(params)'));
  assert.ok(painel.includes('date_from: adminFinanceState.dateFrom'));
  assert.ok(painel.includes('platform_revenue'));
  assert.ok(painel.includes('pending_receivables'));
  assert.ok(painel.includes('data.transactions?.settled_amount'));
  assert.ok(painel.includes('api.adminCreateUser('));
  assert.ok(painel.includes('api.adminUpdateUser('));
  assert.ok(api.includes('/admin/users/${id}'));
  assert.ok(painel.includes('api.adminCreateDriver('));
  assert.ok(painel.includes('api.adminUpdateDriver(id'));
  assert.ok(painel.includes('driver.driver_profile || driver'));
});

test('admin overview and stores use labelled KPIs and store management actions', async () => {
  const painel = await readFile('js/painel.js', 'utf8');
  const api = await readFile('js/api.js', 'utf8');

  assert.ok(painel.includes('api.adminDashboard()'));
  assert.ok(painel.includes('Motoristas disponíveis'));
  assert.ok(painel.includes('Volume bruto pago (GMV)'));
  assert.ok(painel.includes('Usuários por perfil'));
  assert.ok(painel.includes('paymentMethodLabel(order.payment_method)'));
  assert.ok(!painel.includes('dictBadges("Usuários por role"'));
  assert.ok(painel.includes('api.adminStores()'));
  assert.ok(painel.includes('Gestão de lojas'));
  assert.ok(painel.includes('admin-store-active'));
  assert.ok(painel.includes('admin-store-orders'));
  assert.ok(painel.includes('accepts_orders: !accepts'));
  assert.ok(api.includes('/admin/stores/${id}'));
});

test('admin overview cards are compact and all backend statuses are labelled', async () => {
  const painel = await readFile('js/painel.js', 'utf8');
  const css = await readFile('css/polish.css', 'utf8');

  assert.ok(painel.includes('sw-overview-card'));
  assert.ok(css.includes('.sw-finance-card.sw-overview-card'));
  assert.ok(painel.includes('in_progress: "Em andamento"'));
  assert.ok(painel.includes('under_review: "Em análise"'));
  assert.ok(painel.includes('held: "Retido"'));
});
