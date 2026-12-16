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
