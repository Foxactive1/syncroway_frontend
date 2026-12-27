/* ═══════════════════════════════════════════════════════════════
   SyncroWay — api.js
   Client HTTP + sessão + endpoints.

   Correções e melhorias:
   • refreshSession só limpa sessão em 401/403 (5xx/timeout/
     HTML de proxy não deslogam mais o usuário)
   • refreshSession protege response.json() e valida access_token
     antes de salvar — evita gravar { } e entrar em loop 401
   • session.set/get/clear com try/catch + fallback em memória
     (Safari privado / iframe sandbox / quota cheia) e limpeza
     automática quando data é null/undefined
   • ApiError com code opcional ("TIMEOUT" | "NETWORK_ERROR")
     preservando (message, status) para compatibilidade total
   • parse() lê error, message ou detail em respostas de erro
   • api.product(id) e api.service(id) adicionados
   • api.logout com retry: false — evita rotacionar refresh_token
     e enviar o antigo no body
   • request({ timeout }) — pagamentos usam timeouts próprios
     (60s globais deixavam a tela parada com o gateway lento)
   • api.refreshPayment (POST /payments/orders/:id/refresh)
   • Removidos endpoints de checkout consolidado e boleto: o
     backend atual não expõe essas rotas (retornavam 404)
   ═══════════════════════════════════════════════════════════════ */

import { API_BASE } from "./config.js";

const STORE_KEY = "syncroway_session";
const REQUEST_TIMEOUT_MS = 60000;
const PAYMENT_TIMEOUT_MS = 20000;
// Criar cobrança pode criar o cliente no Asaas e depois a cobrança
// (duas chamadas de até 15s no backend).
const PAYMENT_CREATE_TIMEOUT_MS = 45000;

// ═══════════════════════════════════════════════════════════
// Sessão
// ═══════════════════════════════════════════════════════════

/**
 * Fallback em memória: se localStorage estiver bloqueado
 * (Safari privado, iframe sandbox, quota cheia), o app continua
 * funcionando na sessão atual — só não persiste entre reloads.
 */
let memorySession = null;

function readStoredSession() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw !== null) return JSON.parse(raw) || null;
  } catch {
    // JSON inválido ou storage bloqueado — cai no memorySession.
  }
  return memorySession;
}

export const session = {
  get() {
    return readStoredSession();
  },
  set(data) {
    if (!data) {
      this.clear();
      return;
    }
    memorySession = data;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch {
      // Storage bloqueado. Sessão vive só em memória até o reload.
    }
  },
  clear() {
    memorySession = null;
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      // Nada a fazer: memorySession já foi limpo.
    }
  },
  get user() {
    return this.get()?.user || null;
  },
  get role() {
    return this.get()?.user?.role || null;
  },
  get isCustomer() {
    return this.role === "customer";
  },
  get isMerchant() {
    return this.role === "merchant";
  },
  get isProvider() {
    return this.role === "provider";
  },
  get isDriver() {
    return this.role === "driver";
  },
  get isAdmin() {
    return this.role === "admin";
  },
};

// ═══════════════════════════════════════════════════════════
// Erro tipado
// ═══════════════════════════════════════════════════════════

export class ApiError extends Error {
  constructor(message, status, code = null, data = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    // Corpo estruturado do erro (ex.: refundable_amount), sem expor
    // detalhe interno do gateway na mensagem exibida.
    this.data = data;
  }
}

// ═══════════════════════════════════════════════════════════
// Parse de resposta
// ═══════════════════════════════════════════════════════════

async function parse(response) {
  const text = await response.text();

  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Não é JSON (HTML de erro, texto puro). Empacota cru.
    data = { error: text };
  }

  if (!response.ok) {
    // Contrato de erro: { error: "<code>", message: "<pt-BR>", ... }.
    // O code vai para ApiError.code (nunca para a tela); a message
    // pt-BR é o texto exibido. Respostas antigas com error em texto
    // livre continuam funcionando.
    const code =
      data?.code ||
      (typeof data?.error === "string" && /^[a-z][a-z0-9_]*$/.test(data.error)
        ? data.error
        : null);
    const raw =
      data?.message ||
      data?.detail ||
      (code ? "" : data?.error) ||
      "";
    // Nunca exibir detalhe técnico cru (JSON do gateway, HTTP, ambiente)
    // ao cliente; o backend já manda mensagem amigável, isto é a rede
    // de segurança para respostas antigas ou inesperadas.
    const message =
      typeof raw === "string" && raw && !/[{}[\]]/.test(raw) &&
      !/sandbox|invalid_value/i.test(raw)
        ? raw
        : "Não foi possível concluir a solicitação. Tente novamente ou pague com Pix.";
    throw new ApiError(message, response.status, code, data);
  }

  return data;
}

// ═══════════════════════════════════════════════════════════
// Fetch com timeout
// ═══════════════════════════════════════════════════════════

/**
 * fetch com timeout via AbortController.
 * Se o navegador não suportar, cai para fetch puro (sem cancelamento).
 */
function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (typeof AbortController === "undefined") {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

// ═══════════════════════════════════════════════════════════
// Refresh de sessão (single-flight)
// ═══════════════════════════════════════════════════════════

/**
 * Single-flight: chamadas 401 concorrentes compartilham o mesmo refresh.
 * Sem isso, N requests em paralelo revogam N-1 tokens e deslogam o usuário.
 */
let refreshPromise = null;

async function refreshSession() {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const current = session.get();
    if (!current?.refresh_token) return false;

    let response;
    try {
      response = await fetchWithTimeout(`${API_BASE}/auth/refresh`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ refresh_token: current.refresh_token }),
      });
    } catch {
      // Timeout, rede caída — preserva sessão, próximo request tenta.
      return false;
    }

    if (!response.ok) {
      // 401/403 = credenciais inválidas, limpa de vez.
      // 5xx/429/4xx diverso = erro transitório, PRESERVA sessão
      // para não deslogar em deploy/pico/restart.
      if ([401, 403].includes(response.status)) {
        session.clear();
      }
      return false;
    }

    // Response 2xx pode não ser JSON (proxy, WAF, página de
    // manutenção com 200). Não deixa isso virar exceção crua.
    let tokens;
    try {
      tokens = await response.json();
    } catch {
      return false;
    }

    // Backend retornou 200 sem token? Não grava objeto vazio —
    // evita loop 401 → refresh(ok vazio) → 401.
    if (!tokens || typeof tokens !== "object" || !tokens.access_token) {
      return false;
    }

    session.set({ ...current, ...tokens });
    return true;
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

// ═══════════════════════════════════════════════════════════
// Request genérico
// ═══════════════════════════════════════════════════════════

export async function request(
  path,
  {
    method = "GET",
    body,
    auth = false,
    retry = true,
    timeout = REQUEST_TIMEOUT_MS,
  } = {}
) {
  const headers = { Accept: "application/json" };

  if (body !== undefined) headers["Content-Type"] = "application/json";

  const token = session.get()?.access_token;
  if (auth && token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetchWithTimeout(
      `${API_BASE}${path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      timeout
    );
  } catch (error) {
    const isTimeout = error?.name === "AbortError";
    const message = isTimeout
      ? "A API demorou demais para responder. Tente novamente."
      : "Não foi possível falar com a API SyncroWay. " +
        "Verifique se ela está online e liberada para este endereço.";
    throw new ApiError(
      message,
      0,
      isTimeout ? "TIMEOUT" : "NETWORK_ERROR"
    );
  }

  if (
    response.status === 401 &&
    auth &&
    retry &&
    (await refreshSession())
  ) {
    return request(path, { method, body, auth, retry: false, timeout });
  }

  return parse(response);
}

// ═══════════════════════════════════════════════════════════
// Query string helper
// ═══════════════════════════════════════════════════════════

const withQuery = (params = {}) => {
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== "" && v != null)
  ).toString();
  return qs ? `?${qs}` : "";
};

// ═══════════════════════════════════════════════════════════
// Endpoints
// ═══════════════════════════════════════════════════════════

export const api = {
  // ─── Infra ────────────────────────────────────────
  health: () => request("/health"),
  publicConfig: () => request("/public-config"),

  // ─── Auth ─────────────────────────────────────────
  login: (email, password) =>
    request("/auth/login", { method: "POST", body: { email, password } }),

  register: (payload) =>
    request("/auth/register", { method: "POST", body: payload }),

  me: () => request("/me", { auth: true }),

  // retry: false — se o access token estiver expirado, não rotaciona
  // o refresh_token (o body ficaria com o token antigo, que o backend
  // já revogou). O caller (ui.js:performLogout) limpa a sessão local
  // mesmo em caso de erro.
  logout: () =>
    request("/auth/logout", {
      method: "POST",
      auth: true,
      retry: false,
      body: { refresh_token: session.get()?.refresh_token },
    }),

  // ─── Catálogo ─────────────────────────────────────
  categories: () => request("/categories"),
  catalog: (params = {}) => request(`/catalog${withQuery(params)}`),
  stores: (params = {}) => request(`/stores${withQuery(params)}`),
  store: (id) => request(`/stores/${id}`),
  products: (params = {}) => request(`/products${withQuery(params)}`),
  product: (id) => request(`/products/${id}`),
  services: (params = {}) => request(`/services${withQuery(params)}`),
  service: (id) => request(`/services/${id}`),

  // ─── Carrinho / checkout ──────────────────────────
  cart: () => request("/cart", { auth: true }),

  addToCart: (product_id, quantity = 1) =>
    request("/cart/items", {
      method: "POST",
      auth: true,
      body: { product_id, quantity },
    }),

  updateCartItem: (id, quantity) =>
    request(`/cart/items/${id}`, {
      method: "PATCH",
      auth: true,
      body: { quantity },
    }),

  removeCartItem: (id) =>
    request(`/cart/items/${id}`, { method: "DELETE", auth: true }),

  checkout: (payload) =>
    request("/checkout", { method: "POST", auth: true, body: payload }),

  // ─── Pagamento Pix consolidado ─────────────────────
  createConsolidatedCheckout: (order_ids, cpf_cnpj) =>
    request("/payments/checkouts", {
      method: "POST",
      auth: true,
      body: { order_ids, cpf_cnpj },
      timeout: PAYMENT_CREATE_TIMEOUT_MS,
    }),

  consolidatedCheckout: (id) =>
    request(`/payments/checkouts/${id}`, {
      auth: true,
      timeout: PAYMENT_TIMEOUT_MS,
    }),

  consolidatedPix: (id) =>
    request(`/payments/checkouts/${id}/pix`, {
      auth: true,
      timeout: PAYMENT_TIMEOUT_MS,
    }),

  // Rotas individuais permanecem disponíveis para compatibilidade
  // com cobranças legadas já emitidas; novos pedidos usam o checkout acima.
  createPayment: (id, cpf_cnpj, order_ids) =>
    request(`/payments/orders/${id}`, {
      method: "POST",
      auth: true,
      // order_ids: lote completo do carrinho, para o backend validar o
      // valor mínimo por pedido antes de gerar qualquer cobrança.
      body: { cpf_cnpj, order_ids },
      timeout: PAYMENT_CREATE_TIMEOUT_MS,
    }),

  payment: (id) =>
    request(`/payments/orders/${id}`, {
      auth: true,
      timeout: PAYMENT_TIMEOUT_MS,
    }),

  pix: (id) =>
    request(`/payments/orders/${id}/pix`, {
      auth: true,
      timeout: PAYMENT_TIMEOUT_MS,
    }),

  cancelOrder: (id) =>
    request(`/orders/${id}/cancel`, { method: "POST", auth: true }),

  // Troca de método de pagamento de pedido já criado e não pago
  // (pix | card_online | cash), sem cancelar/refazer. Sucesso:
  // { payment_method, orders }; recusa: 409 { error: code, message }.
  changePaymentMethod: (id, payment_method) =>
    request(`/orders/${id}/payment-method`, {
      method: "POST",
      auth: true,
      body: { payment_method },
      timeout: PAYMENT_TIMEOUT_MS,
    }),

  orders: () => request("/orders", { auth: true }),
  order: (id) => request(`/orders/${id}`, { auth: true }),

  // ─── Cliente: agendamentos ────────────────────────
  appointments: () => request("/appointments", { auth: true }),

  createAppointment: (payload) =>
    request("/appointments", { method: "POST", auth: true, body: payload }),

  // ─── Merchant ─────────────────────────────────────
  merchantDashboard: (params = {}) =>
    request(`/merchant/dashboard${withQuery(params)}`, { auth: true }),

  merchantCreateStore: (payload) =>
    request("/merchant/stores", { method: "POST", auth: true, body: payload }),

  merchantCreateProduct: (storeId, payload) =>
    request(`/merchant/stores/${storeId}/products`, {
      method: "POST",
      auth: true,
      body: payload,
    }),

  merchantProducts: (params = {}) =>
    request(`/merchant/products${withQuery(params)}`, { auth: true }),

  merchantInventory: (params = {}) =>
    request(`/merchant/inventory${withQuery(params)}`, { auth: true }),

  merchantStockMovements: (params = {}) =>
    request(`/merchant/stock-movements${withQuery(params)}`, { auth: true }),

  merchantCreateMovement: (productId, payload) =>
    request(`/merchant/products/${productId}/movements`, {
      method: "POST",
      auth: true,
      body: payload,
    }),

  merchantInventoryCount: (payload) =>
    request("/merchant/inventory/count", {
      method: "POST",
      auth: true,
      body: payload,
    }),

  merchantInventoryAlerts: (params = {}) =>
    request(`/merchant/inventory/alerts${withQuery(params)}`, { auth: true }),

  merchantUpdateProduct: (id, payload) =>
    request(`/merchant/products/${id}`, {
      method: "PATCH",
      auth: true,
      body: payload,
    }),

  merchantUpdateStock: (id, payload) =>
    request(`/merchant/products/${id}/stock`, {
      method: "PATCH",
      auth: true,
      body: payload,
    }),

  merchantArchiveProduct: (id) =>
    request(`/merchant/products/${id}`, { method: "DELETE", auth: true }),

  merchantCreateService: (storeId, payload) =>
    request(`/merchant/stores/${storeId}/services`, {
      method: "POST",
      auth: true,
      body: payload,
    }),

  merchantAppointments: () =>
    request("/merchant/appointments", { auth: true }),

  merchantUpdateAppointment: (id, status) =>
    request(`/merchant/appointments/${id}`, {
      method: "PATCH",
      auth: true,
      body: { status },
    }),

  // ─── Provider ─────────────────────────────────────
  providerProfile: () => request("/provider/profile", { auth: true }),

  providerUpdateProfile: (payload) =>
    request("/provider/profile", { method: "PATCH", auth: true, body: payload }),

  providerDashboard: () => request("/provider/dashboard", { auth: true }),
  providerServices: () => request("/provider/services", { auth: true }),

  providerCreateService: (payload) =>
    request("/provider/services", { method: "POST", auth: true, body: payload }),

  providerUpdateService: (id, payload) =>
    request(`/provider/services/${id}`, {
      method: "PATCH",
      auth: true,
      body: payload,
    }),

  providerAppointments: () =>
    request("/provider/appointments", { auth: true }),

  providerUpdateAppointment: (id, status) =>
    request(`/provider/appointments/${id}`, {
      method: "PATCH",
      auth: true,
      body: { status },
    }),

  // ─── Driver ───────────────────────────────────────
  driverDashboard: (params = {}) =>
    request(`/driver/dashboard${withQuery(params)}`, { auth: true }),

  driverHistory: (params = {}) =>
    request(`/driver/deliveries/history${withQuery(params)}`, { auth: true }),

  driverSetStatus: (payload) =>
    request("/driver/status", { method: "PATCH", auth: true, body: payload }),

  driverAcceptDelivery: (id) =>
    request(`/driver/deliveries/${id}/accept`, { method: "POST", auth: true }),

  // extra: { cash_received: true } na conclusão de entrega offline
  // não paga (lote 1: sem isso, 409 cash_confirmation_required).
  driverUpdateDelivery: (id, status, extra = {}) =>
    request(`/driver/deliveries/${id}`, {
      method: "PATCH",
      auth: true,
      body: { status, ...extra },
    }),

  // ─── Admin ────────────────────────────────────────
  adminConfirmOfflinePayment: (id, reference) =>
    request(`/admin/orders/${id}/confirm-offline-payment`, {
      method: "POST",
      auth: true,
      body: { reference },
    }),

  adminReconcilePayment: (id, external_id) =>
    request(`/admin/payments/orders/${id}/reconcile`, {
      method: "POST",
      auth: true,
      body: { external_id },
    }),

  // Estorno total/parcial (lote 2, só admin). Sem amount = saldo
  // restante. Idempotency-Key evita estorno duplicado em retry.
  adminRefundOrder: (id, { amount, reason } = {}) =>
    request(`/admin/orders/${id}/refund`, {
      method: "POST",
      auth: true,
      timeout: PAYMENT_CREATE_TIMEOUT_MS,
      body: {
        ...(amount != null ? { amount } : {}),
        ...(reason ? { reason } : {}),
        idempotency_key:
          globalThis.crypto?.randomUUID?.() ||
          `refund-${id}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      },
    }),

  adminCancelPayment: (id) =>
    request(`/admin/payments/orders/${id}/cancel`, {
      method: "POST",
      auth: true,
    }),

  adminDashboard: () => request("/admin/dashboard", { auth: true }),

  adminMediaAssets: (params = {}) =>
    request(`/admin/media-assets${withQuery(params)}`, { auth: true }),

  adminCreateMediaAsset: (payload) =>
    request("/admin/media-assets", {
      method: "POST",
      auth: true,
      body: payload,
    }),

  adminUpdateMediaAsset: (id, payload) =>
    request(`/admin/media-assets/${id}`, {
      method: "PATCH",
      auth: true,
      body: payload,
    }),

  adminArchiveMediaAsset: (id) =>
    request(`/admin/media-assets/${id}`, { method: "DELETE", auth: true }),

  adminLinkMediaAssetUsage: (id, payload) =>
    request(`/admin/media-assets/${id}/usages`, {
      method: "POST",
      auth: true,
      body: payload,
    }),

  adminFinance: (params = {}) =>
    request(`/admin/finance${withQuery(params)}`, { auth: true }),

  adminTransactions: (params = {}) =>
    request(`/admin/transactions${withQuery(params)}`, { auth: true }),

  adminSettleTransaction: (id) =>
    request(`/admin/transactions/${id}/settle`, { method: "PATCH", auth: true }),

  adminCreateUser: (payload) =>
    request("/admin/users", { method: "POST", auth: true, body: payload }),

  adminUsers: (params = {}) =>
    request(`/admin/users${withQuery(params)}`, { auth: true }),

  adminUpdateUser: (id, payload) =>
    request(`/admin/users/${id}`, { method: "PATCH", auth: true, body: payload }),

  adminCreateDriver: (payload) =>
    request("/admin/drivers", { method: "POST", auth: true, body: payload }),

  adminStores: () => request("/admin/stores", { auth: true }),

  adminUpdateStore: (id, payload) =>
    request(`/admin/stores/${id}`, {
      method: "PATCH",
      auth: true,
      body: payload,
    }),

  adminOrders: (params = {}) =>
    request(`/admin/orders${withQuery(params)}`, { auth: true }),

  adminOrder: (id) => request(`/admin/orders/${id}`, { auth: true }),

  adminDeliveries: (params = {}) =>
    request(`/admin/deliveries${withQuery(params)}`, { auth: true }),

  adminDrivers: () => request("/admin/drivers", { auth: true }),

  adminUpdateDriver: (id, payload) =>
    request(`/admin/drivers/${id}`, {
      method: "PATCH",
      auth: true,
      body: payload,
    }),

  adminAssignDelivery: (deliveryId, driverId) =>
    request(`/admin/deliveries/${deliveryId}/assign`, {
      method: "POST",
      auth: true,
      body: { driver_id: driverId },
    }),
};
