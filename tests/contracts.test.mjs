import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, access, readdir} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

test('all HTML assets and navigation use existing root files', async () => {
  for (const name of (await readdir('.')).filter(n => n.endsWith('.html'))) {
    const html = await readFile(name, 'utf8');
    assert.ok(html.includes('./runtime-config.js'), name);
    assert.ok(!html.includes('/app/'), name);
    for (const [, path] of html.matchAll(/(?:src|href)="\.\/([^"?#]+)(?:[?#][^"]*)?"/g)) await access(path);
  }
});

test('public API ignores stale local override and falls back to HTTPS for insecure config', async () => {
  const src = (await readFile('js/config.js','utf8')).replaceAll('export const', 'var');
  const errors = [];
  const ctx = {
    URL,
    console: {error: (...args) => errors.push(args.join(' '))},
    window: {
      location: {hostname:'market.example',origin:'https://market.example'},
      SYNCROWAY_API:'https://api.example/api'
    },
    localStorage: {getItem:()=> 'http://127.0.0.1:5000/api'}
  };
  runInNewContext(src,ctx);
  assert.equal(ctx.API_BASE,'https://api.example/api');

  const insecure = {
    ...ctx,
    console: {error: (...args) => errors.push(args.join(' '))},
    window: {...ctx.window, SYNCROWAY_API:'http://api.example/api'}
  };
  runInNewContext(src,insecure);
  assert.equal(insecure.API_BASE,'https://market.example/api');
  assert.ok(errors.some(message => message.includes('API pública exige HTTPS')));
});

test('checkout uses cart freight totals and exposes only supported methods', async () => {
  const src = await readFile('js/checkout.js', 'utf8');
  assert.ok(src.includes('cart.stores.reduce'));
  assert.ok(src.includes('cart.delivery_fee'));
  assert.ok(src.includes('cart.total'));
  assert.ok(!src.includes('payload.delivery_fee'));
  assert.ok(src.includes('publishedMethods.filter'));
  assert.ok(src.includes('card_on_delivery'));
  assert.ok(src.includes('card_online'));
  assert.ok(!src.includes('boleto:'));
  assert.ok(src.includes('pagamento.html?method='));
});

test('SEO files are included in the static deployment and public pages are discoverable', async () => {
  const build = await readFile('scripts/build.mjs', 'utf8');
  const robots = await readFile('robots.txt', 'utf8');
  const sitemap = await readFile('sitemap.xml', 'utf8');
  const home = await readFile('index.html', 'utf8');
  const product = await readFile('produto.html', 'utf8');
  assert.ok(build.includes("'robots.txt'"));
  assert.ok(build.includes("'sitemap.xml'"));
  assert.ok(robots.includes('Sitemap: https://syncroway.com.br/sitemap.xml'));
  assert.ok(robots.includes('Disallow: /painel.html'));
  assert.ok(sitemap.includes('<loc>https://syncroway.com.br/</loc>'));
  assert.ok(home.includes('rel="canonical"'));
  assert.ok(home.includes('application/ld+json'));
  assert.ok(product.includes('sw-skip-link'));
  assert.ok(product.includes('aria-busy="true"'));
});

test('product details update canonical and structured metadata from the selected item', async () => {
  const src = await readFile('js/produto.js', 'utf8');
  assert.ok(src.includes('function updateItemMetadata(item)'));
  assert.ok(src.includes('application/ld+json'));
  assert.ok(src.includes('"@type": "Product"'));
  assert.ok(src.includes('og:description'));
});

test('payment page uses one consolidated PIX checkout for selected orders', async () => {
  const api = await readFile('js/api.js', 'utf8');
  const payment = await readFile('js/pagamento.js', 'utf8');
  const checkout = await readFile('js/checkout.js', 'utf8');
  const html = await readFile('pagamento.html', 'utf8');
  assert.ok(api.includes('createConsolidatedCheckout'));
  assert.ok(api.includes('/payments/checkouts'));
  assert.ok(api.includes('consolidatedPix'));
  assert.ok(payment.includes('api.createConsolidatedCheckout'));
  assert.ok(payment.includes('checkoutId = Number(result.id)'));
  assert.ok(payment.includes('api.consolidatedPix(checkoutId)'));
  assert.ok(payment.includes('QR Code Pix consolidado'));
  assert.ok(payment.includes('Copiar código Pix'));
  assert.ok(payment.includes('checkout.state === "paid"'));
  assert.ok(checkout.includes('pagamento.html?method='));
  assert.ok(checkout.includes('result.order ? [result.order]'));
  assert.ok(!payment.includes('renderBoletoContent'));
  assert.ok(payment.includes('initCardOnline'));
  assert.ok(payment.includes('api.createPayment(order.id, cpf, orderIds)'));
  // Valor mínimo de R$ 20 por pedido no cartão, pré-validado no lote
  // (nunca no Pix consolidado, que aceita qualquer valor).
  assert.ok(payment.includes('CARD_MINIMUM_AMOUNT'));
  assert.ok(payment.includes('orderCardMinimumViolations(orders)'));
  assert.ok(!payment.includes('belowMinimum'));
  assert.ok(api.includes('order_ids'));
  // Erro cru do gateway nunca é exibido ao cliente.
  assert.ok(api.includes('invalid_value'));
  assert.ok(payment.includes('Pagar no Asaas'));
  assert.ok(html.includes('um único QR Code Pix'));
  assert.ok(!html.includes('boleto bancário'));
});


test('API base normalizes the host root to the Flask /api prefix', async () => {
  const src = (await readFile('js/config.js', 'utf8')).replaceAll('export const', 'var');
  const ctx = {
    URL,
    console: { error: () => {} },
    window: {
      location: { hostname: 'market.example', origin: 'https://market.example' },
      SYNCROWAY_API: 'https://api.example'
    },
    localStorage: { getItem: () => null }
  };
  runInNewContext(src, ctx);
  assert.equal(ctx.API_BASE, 'https://api.example/api');

  const alreadyPrefixed = {
    ...ctx,
    window: { ...ctx.window, SYNCROWAY_API: 'https://api.example/api/' }
  };
  runInNewContext(src, alreadyPrefixed);
  assert.equal(alreadyPrefixed.API_BASE, 'https://api.example/api');
});

test('production build normalizes SYNCROWAY_API before writing runtime config', async () => {
  const build = await readFile('scripts/build.mjs', 'utf8');
  assert.ok(build.includes("url.pathname = '/api'"));
  assert.ok(build.includes("apiPath !== '/api'"));
  assert.ok(build.includes('JSON.stringify(apiBase)'));
});
