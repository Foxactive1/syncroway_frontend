/* ═══════════════════════════════════════════════════════════════
   SyncroWay — painel.js
   Painel por role: cliente, lojista, prestador, motorista, admin.

   Correções em relação à versão anterior:
   • attachMoneyMask em <input type="text" inputmode="decimal">
     (type="number" descarta vírgula silenciosamente → preço *100)
   • Toggle de disponibilidade via data-available, não classe CSS
   • mediaSearchTerm declarado antes de qualquer view (fora da TDZ)
   • safeImg() nas 3 <img> inline — javascript:/data: bloqueados
   • runAction map em module-level (era recriado a cada clique)
   • viewMerchantAppointments + viewProviderAppointments unificadas
   • dataCards com nota "Mostrando N de M" quando trunca
   • aria-live no #sw-body durante a troca de view
   • STATUS_LABEL pt-BR + STATUS_BADGE (badge mostra "Pendente" etc.)
   • delete do #sw-body.innerHTML → textContent, evita resize flicker
   ═══════════════════════════════════════════════════════════════ */

import { api, session } from "./api.js";
import {
  renderHeader,
  renderFooter,
  money,
  escapeHtml,
  alertBox,
  attachMoneyMask,
  toast,
} from "./ui.js";
import {
  formatAddress,
  settleState,
  transactionParams,
  paymentMethodLabel,
  cleanDisplayText,
  fieldLabel,
  transactionTypeLabel,
  beneficiaryLabel,
  enumValueLabel,
  isMoneyField,
  isDateField,
  formatDateTime,
} from "./admin-helpers.js";
import {
  statusLabel,
  statusBadgeClass,
  needsCashConfirmation,
  cashConfirmationMessage,
  canRefund,
  refundableAmount,
  refundAmountError,
  refundReasonRequired,
  parseMoneyInput,
  canCustomerCancel,
  canResumePayment,
  canSwitchPaymentMethod,
} from "./regras.js";

renderHeader("panel");
renderFooter();

const host = document.getElementById("sw-panel");

// ═══════════════════════════════════════════════════════════
// Constantes
// ═══════════════════════════════════════════════════════════

const ROLE_LABEL = {
  customer: "Cliente",
  merchant: "Lojista",
  provider: "Prestador de serviços",
  driver: "Motorista",
  admin: "Administração",
};

const NAV = {
  customer: [
    { id: "orders", label: "Pedidos" },
    { id: "appointments", label: "Agendamentos" },
  ],
  merchant: [
    { id: "overview", label: "Visão geral" },
    { id: "alerts", label: "Alertas" },
    { id: "products", label: "Produtos" },
    { id: "inventory", label: "Estoque" },
    { id: "movements", label: "Movimentações" },
    { id: "appointments", label: "Agendamentos" },
  ],
  provider: [
    { id: "overview", label: "Visão geral" },
    { id: "services", label: "Serviços" },
    { id: "appointments", label: "Agendamentos" },
    { id: "profile", label: "Perfil" },
  ],
  driver: [
    { id: "overview", label: "Entregas ativas" },
    { id: "history", label: "Histórico" },
  ],
  admin: [
    { id: "overview", label: "Visão geral" },
    { id: "finance", label: "Financeiro" },
    { id: "transactions", label: "Transações" },
    { id: "users", label: "Usuários" },
    { id: "stores", label: "Lojas" },
    { id: "drivers", label: "Motoristas" },
    { id: "deliveries", label: "Entregas" },
    { id: "orders", label: "Pedidos" },
    { id: "media", label: "Biblioteca de mídia" },
  ],
};

const STATUS_LABEL = {
  pending: "Pendente",
  confirmed: "Confirmado",
  scheduled: "Agendado",
  preparing: "Em preparo",
  ready: "Pronto",
  picked_up: "Coletado",
  out_for_delivery: "Em rota",
  delivered: "Entregue",
  completed: "Concluído",
  cancelled: "Cancelado",
  paid: "Pago",
  held: "Retido",
  in_progress: "Em andamento",
  under_review: "Em análise",
  failed: "Falhou",
  refunded: "Reembolsado",
  awaiting_driver: "Aguardando motorista",
  assigned: "Atribuído",
  accepted: "Aceito",
  settled: "Liquidado",
  chargeback: "Chargeback",
  partially_refunded: "Parcialmente estornado",
  expired: "Expirado",
  gateway_review: "Em revisão no gateway",
  processing: "Em processamento",
  refused: "Recusado",
  overdue: "Vencido",
};

const STATUS_BADGE = {
  pending: "text-bg-warning",
  confirmed: "text-bg-info",
  scheduled: "text-bg-info",
  preparing: "text-bg-info",
  ready: "text-bg-info",
  picked_up: "text-bg-primary",
  out_for_delivery: "text-bg-primary",
  delivered: "text-bg-success",
  completed: "text-bg-success",
  cancelled: "text-bg-danger",
  paid: "text-bg-success",
  held: "text-bg-warning",
  in_progress: "text-bg-info",
  under_review: "text-bg-warning",
  failed: "text-bg-danger",
  refunded: "text-bg-secondary",
  awaiting_driver: "text-bg-warning",
  assigned: "text-bg-info",
  accepted: "text-bg-info",
  settled: "text-bg-success",
  chargeback: "text-bg-danger",
  partially_refunded: "text-bg-warning",
  expired: "text-bg-secondary",
  gateway_review: "text-bg-warning",
  processing: "text-bg-info",
  refused: "text-bg-danger",
  overdue: "text-bg-danger",
};

const MOVEMENT_TYPES = [
  { value: "purchase", label: "Compra (entrada)" },
  { value: "return_in", label: "Devolução do cliente (entrada)" },
  { value: "return_out", label: "Devolução ao fornecedor (saída)" },
  { value: "loss", label: "Perda / avaria / vencimento (saída)" },
  { value: "internal_use", label: "Consumo interno (saída)" },
];

const REASON_REQUIRED = new Set([
  "loss",
  "internal_use",
  "return_out",
  "return_in",
]);

const ENTRY_TYPES = new Set(["purchase", "return_in"]);

// ═══════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════

/** Mesma política de ui.js:safeImageUrl — só http(s). */
function safeImg(url) {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return escapeHtml(parsed.href);
    }
  } catch {
    /* cai no return "" */
  }
  return "";
}

const badge = (status) => {
  if (!status) return "—";
  const cls = STATUS_BADGE[status] || statusBadgeClass(status);
  const label = STATUS_LABEL[status] || statusLabel(status);
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
};

const shortDate = (iso) => formatDateTime(iso);

// ═══════════════════════════════════════════════════════════
// Componentes de render
// ═══════════════════════════════════════════════════════════

function kpiCards(data) {
  const entries = Object.entries(data).filter(
    ([, value]) => typeof value === "number" || typeof value === "string"
  );
  if (!entries.length) return "";

  const isMoneyKey = (key) =>
    /(total|amount|revenue|value|fee|earnings|faturamento|receita|ticket|saldo|balance|subtotal|gmv)/i.test(
      key
    );

  return `<div class="row g-3 mb-3">${entries
    .map(
      ([key, value]) => `<div class="col-6 col-lg-3">
        <div class="sw-panel p-3 h-100">
          <div class="text-muted small">${escapeHtml(fieldLabel(key))}</div>
          <div class="sw-kpi">${
            typeof value === "number" && isMoneyKey(key)
              ? money(value)
              : escapeHtml(value)
          }</div>
        </div></div>`
    )
    .join("")}</div>`;
}

function dictBadges(title, dict) {
  const entries = Object.entries(dict || {});
  if (!entries.length) return "";
  return `<div class="sw-panel p-3 mb-3">
    <h2 class="h6">${escapeHtml(cleanDisplayText(title))}</h2>
    <div class="d-flex flex-wrap gap-2">${entries
      .map(
        ([k, v]) =>
          `<span class="badge text-bg-light border">${escapeHtml(
            STATUS_LABEL[k] || fieldLabel(k)
          )}: <strong>${escapeHtml(String(v))}</strong></span>`
      )
      .join("")}</div></div>`;
}

/** Card de lista: título, badges, campos rotulados e ações. */
function listCard({ title, subtitle = "", badges = "", fields = [], actions = "" }) {
  const rows = fields
    .filter(([, html]) => html !== "" && html != null)
    .map(
      ([label, html]) => `<div class="sw-list-field">
          <dt>${escapeHtml(label)}</dt><dd>${html}</dd>
        </div>`
    )
    .join("");
  return `<article class="sw-list-card">
    <header class="sw-list-card-head">
      <div class="sw-list-card-title">
        <strong>${escapeHtml(cleanDisplayText(title) || "Registro")}</strong>
        ${subtitle ? `<span>${escapeHtml(cleanDisplayText(subtitle))}</span>` : ""}
      </div>
      ${badges ? `<div class="sw-list-card-badges">${badges}</div>` : ""}
    </header>
    ${rows ? `<dl class="sw-list-fields">${rows}</dl>` : ""}
    ${actions ? `<footer class="sw-card-actions">${actions}</footer>` : ""}
  </article>`;
}

function cardGrid(cardsHtml, emptyMessage = "Nenhum registro encontrado.") {
  return cardsHtml
    ? `<div class="sw-list-grid">${cardsHtml}</div>`
    : `<p class="small text-muted mb-0">${escapeHtml(emptyMessage)}</p>`;
}

/** Valor de campo já formatado pt-BR (badge, R$, data, rótulo). */
function fieldValueHtml(key, value) {
  if (value == null || value === "") return "—";
  if (key === "status" || key === "payment_status") return badge(value);
  if (key === "stock_status") {
    const cls = value === "out_of_stock" ? "text-bg-danger"
      : value === "low" || value === "critical" ? "text-bg-warning"
      : "text-bg-success";
    return `<span class="badge ${cls}">${escapeHtml(enumValueLabel(value))}</span>`;
  }
  if (key === "active" || typeof value === "boolean") {
    return value
      ? '<span class="badge text-bg-success">Ativo</span>'
      : '<span class="badge text-bg-secondary">Inativo</span>';
  }
  if (isMoneyField(key)) return escapeHtml(money(value));
  if (isDateField(key)) return escapeHtml(formatDateTime(value));
  if (key === "payment_method") return escapeHtml(paymentMethodLabel(value));
  if (key === "type") return escapeHtml(transactionTypeLabel(value));
  if (key === "beneficiary") return escapeHtml(beneficiaryLabel(value));
  if (key === "delivery_address" || key === "address") {
    return escapeHtml(formatAddress(value));
  }
  if (key === "pricing_model" || key === "modality") {
    return escapeHtml(enumValueLabel(value));
  }
  if (typeof value === "object") {
    return escapeHtml(cleanDisplayText(value.name || value.title) || "—");
  }
  return escapeHtml(cleanDisplayText(value) || "—");
}

const TITLE_KEYS = ["code", "name", "title", "product_name", "servico", "cliente"];

/**
 * Lista em cards responsivos (mobile primeiro), no padrão visual
 * da Visão geral. Substitui as tabelas apertadas do painel:
 * rótulos pt-BR, dinheiro em R$, data formatada, NULL nunca exibido.
 */
function dataCards(title, rows, { columns, actions, titleKey } = {}) {
  if (!Array.isArray(rows) || !rows.length) return "";

  const inferred =
    columns ||
    [...new Set(rows.flatMap((row) => Object.keys(row)))].filter(
      (c) =>
        !["items", "delivery", "service", "actor", "driver", "store"].includes(
          c
        )
    );

  const LIMIT = 50;
  const visible = rows.slice(0, LIMIT);
  const truncated = rows.length > LIMIT;

  const cards = visible
    .map((row) => {
      const titleField =
        titleKey || TITLE_KEYS.find((k) => inferred.includes(k) && row[k]);
      const heading = titleField
        ? cleanDisplayText(row[titleField])
        : row.id != null
          ? `${cleanDisplayText(title).replace(/s$/, "")} #${row.id}`
          : cleanDisplayText(title);
      const badges = ["status", "payment_status"]
        .filter((k) => inferred.includes(k) && row[k])
        .map((k) => badge(row[k]))
        .join("");
      const fields = inferred
        .filter((c) => c !== titleField && c !== "status" && c !== "payment_status")
        .map((c) => [fieldLabel(c), fieldValueHtml(c, row[c])]);
      return listCard({
        title: heading,
        badges,
        fields,
        actions: actions ? actions(row) : "",
      });
    })
    .join("");

  return `<section class="sw-panel p-3 mb-3">
    <h2 class="h6 mb-3">${escapeHtml(cleanDisplayText(title))}</h2>
    ${cardGrid(cards)}
    ${
      truncated
        ? `<p class="small text-muted mt-2 mb-0">Mostrando ${LIMIT} de ${rows.length} registros.</p>`
        : ""
    }
  </section>`;
}

// ═══════════════════════════════════════════════════════════
// Ações (map em module-level — não recriar por clique)
// ═══════════════════════════════════════════════════════════

const ACTION_MAP = {
  "appointment-confirm": ({ id }) =>
    api.providerUpdateAppointment(id, "confirmed"),
  "appointment-complete": ({ id }) =>
    api.providerUpdateAppointment(id, "completed"),
  "appointment-cancel": ({ id }) =>
    api.providerUpdateAppointment(id, "cancelled"),

  "merchant-appointment-confirm": ({ id }) =>
    api.merchantUpdateAppointment(id, "confirmed"),
  "merchant-appointment-complete": ({ id }) =>
    api.merchantUpdateAppointment(id, "completed"),
  "merchant-appointment-cancel": ({ id }) =>
    api.merchantUpdateAppointment(id, "cancelled"),

  "delivery-accept": ({ id }) => api.driverAcceptDelivery(id),
  "delivery-pickup": ({ id }) => api.driverUpdateDelivery(id, "picked_up"),
  // Entrega offline não paga só conclui com confirmação explícita
  // de recebimento (cash_received=true); sem confirmar, nada é
  // enviado. O 409 cobre a corrida leitura→clique.
  "delivery-complete": async ({ id, orderId }) => {
    let order = null;
    try { order = orderId ? await api.order(orderId) : null; } catch { order = null; }
    if (needsCashConfirmation(order)) {
      if (!window.confirm(cashConfirmationMessage(order, money))) return false;
      return api.driverUpdateDelivery(id, "delivered", { cash_received: true });
    }
    try {
      return await api.driverUpdateDelivery(id, "delivered");
    } catch (error) {
      if (error?.code !== "cash_confirmation_required") throw error;
      if (!window.confirm("Você recebeu o pagamento na entrega deste pedido? Só confirme se o pagamento já estiver com você.")) return false;
      return api.driverUpdateDelivery(id, "delivered", { cash_received: true });
    }
  },
  "order-cancel": async ({ id }) => {
    if (!window.confirm("Cancelar este pedido? O estoque e o cupom, se houver, serão devolvidos.")) return false;
    return api.cancelOrder(id);
  },

  "transaction-settle": ({ id }) => api.adminSettleTransaction(id),
  "admin-user-active": ({ id, active }) => api.adminUpdateUser(id, { active: !active }),
  "admin-driver-approve": ({ id, approved }) => api.adminUpdateDriver(id, { approved: !approved, ...(approved ? { available: false } : {}) }),
  "admin-driver-available": ({ id, available }) => api.adminUpdateDriver(id, { available: !available }),
  "admin-driver-active": ({ id, active }) => api.adminUpdateDriver(id, { active: !active, ...(active ? { available: false } : {}) }),
  "admin-store-active": ({ id, active }) => api.adminUpdateStore(id, { active: !active }),
  "admin-store-orders": ({ id, accepts }) => api.adminUpdateStore(id, { accepts_orders: !accepts }),
  "product-archive": ({ id }) => api.merchantArchiveProduct(id),
  "media-archive": ({ id }) => api.adminArchiveMediaAsset(id),
  "media-default": ({ id }) => api.adminUpdateMediaAsset(id, { is_default: true }),

  "media-copy": async ({ url }) => {
    try {
      await navigator.clipboard.writeText(url || "");
      toast("URL copiada.", "success");
    } catch {
      window.prompt("Copie a URL da imagem:", url || "");
    }
  },

  // Estado lido do data-attribute, não da classe CSS.
  "driver-toggle-availability": ({ available }) =>
    api.driverSetStatus({ available: !available }),
};

function bindActionButtons(scope = document) {
  scope.querySelectorAll("[data-action]").forEach((button) =>
    button.addEventListener("click", async () => {
      const action = button.dataset.action;
      const payload = {
        id: Number(button.dataset.id),
        value: button.dataset.value,
        name: button.dataset.name || "",
        stock: Number(button.dataset.stock || 0),
        url: button.dataset.url || "",
        available: button.dataset.available === "true",
        active: button.dataset.active === "true",
        approved: button.dataset.approved === "true",
        accepts: button.dataset.accepts === "true",
        orderId: Number(button.dataset.orderId || 0),
        code: button.dataset.code || "",
        total: button.dataset.total || "",
        refunded: button.dataset.refunded || "",
        method: button.dataset.method || "",
      };

      if (action === "product-adjust") {
        openAdjustmentModal(payload.id, payload.name, payload.stock);
        return;
      }
      if (action === "order-detail") {
        openOrderDetailModal(payload.id);
        return;
      }
      if (action === "manage-payment") {
        openPaymentModal(payload.id, payload.value);
        return;
      }
      if (action === "order-refund") {
        openRefundModal(payload);
        return;
      }
      if (action === "admin-user-edit") return;

      button.disabled = true;
      try {
        const result = await ACTION_MAP[action]?.(payload);
        if (result === false) { button.disabled = false; return; }
        toast("Ação concluída", "success");
        await refreshCurrentView();
      } catch (error) {
        toast(error.message, "danger");
        button.disabled = false;
      }
    })
  );
}

function bindCustomActions(scope = document) {
  scope
    .querySelector("#sw-new-product")
    ?.addEventListener("click", () => openProductModal());
}

// ═══════════════════════════════════════════════════════════
// Views — cliente
// ═══════════════════════════════════════════════════════════

async function viewCustomerOrders() {
  const orders = await api.orders();
  return dataCards("Meus pedidos", orders, {
    columns: ["code", "status", "payment_status", "total", "created_at"],
    actions: (row) => {
      const buttons = [];
      if (canResumePayment(row)) {
        const resume = ["failed", "refused", "expired", "overdue"].includes(row.payment_status);
        buttons.push(`<a class="btn btn-sm btn-outline-primary" href="./pagamento.html?method=${encodeURIComponent(row.payment_method)}&ids=${Number(row.id)}">${resume ? "Retomar pagamento" : "Pagar"}</a>`);
      }
      // Pedido pendente não pago (inclusive dinheiro na entrega):
      // troca de método na página de pagamento, sem cancelar/refazer.
      // Pago/cancelado/entregue não ganha a ação.
      if (canSwitchPaymentMethod(row)) {
        buttons.push(`<a class="btn btn-sm btn-outline-primary" href="./pagamento.html?method=${encodeURIComponent(row.payment_method)}&ids=${Number(row.id)}">Trocar método de pagamento</a>`);
      }
      if (canCustomerCancel(row)) {
        buttons.push(`<button class="btn btn-sm btn-outline-danger" data-action="order-cancel" data-id="${Number(row.id)}">Cancelar pedido</button>`);
      }
      return buttons.join(" ");
    },
  });
}

async function viewCustomerAppointments() {
  const rows = await api.appointments().catch(() => []);
  const normalized = rows.map((a) => ({
    id: a.id,
    servico: a.service?.name,
    quando: shortDate(a.scheduled_at),
    status: a.status,
    notas: a.notes,
  }));
  return dataCards("Meus agendamentos", normalized);
}

// ═══════════════════════════════════════════════════════════
// Views — lojista
// ═══════════════════════════════════════════════════════════

async function viewMerchantOverview() {
  const data = await api.merchantDashboard();
  const scalars = {
    products: data.product_count,
    services: data.service_count,
    low_stock: data.low_stock_count,
    inventory_value: data.inventory_value,
    orders: data.orders_count,
    revenue: data.revenue,
  };
  const finance = data.finance || {};
  return `${kpiCards(scalars)}
    <h2 class="h6 text-capitalize mt-3">Financeiro</h2>
    ${kpiCards(finance)}
    ${(data.stores || [])
      .map(
        (s) =>
          `<div class="sw-panel p-3 mb-3">
            <div class="d-flex justify-content-between align-items-center">
              <div><strong>${escapeHtml(s.name)}</strong>
                <div class="text-muted small">${escapeHtml(
                  s.city || ""
                )} · ${escapeHtml(s.category || "")}</div></div>
              <div class="small">Pedidos: ${
                s.accepts_orders ? "✅" : "—"
              } · Agenda: ${s.accepts_appointments ? "✅" : "—"}</div>
            </div>
          </div>`
      )
      .join("")}`;
}

async function viewMerchantProducts() {
  const [products, dashboard] = await Promise.all([
    api.merchantProducts(),
    api.merchantDashboard().catch(() => ({ stores: [] })),
  ]);

  const hasStores = (dashboard.stores || []).length > 0;

  const newButton = hasStores
    ? `<button class="btn btn-sm btn-primary mb-2" id="sw-new-product">
         <i class="bi bi-plus-lg me-1"></i>Novo produto
       </button>`
    : `<div class="alert alert-warning small mb-2">
         Você ainda não tem uma loja cadastrada.
       </div>`;

  const table = dataCards("Produtos", products, {
    columns: ["id", "name", "price", "stock", "minimum_stock", "active"],
    actions: (row) => {
      if (!row.active) return "";
      return `
        <button class="btn btn-sm btn-outline-primary me-1"
                data-action="product-adjust"
                data-id="${row.id}"
                data-name="${escapeHtml(row.name)}"
                data-stock="${row.stock}">Ajustar</button>
        <button class="btn btn-sm btn-outline-danger"
                data-action="product-archive"
                data-id="${row.id}">Arquivar</button>`;
    },
  });

  return `${newButton}${
    table || alertBox("Nenhum produto cadastrado ainda.", "light")
  }`;
}

async function viewMerchantInventory() {
  const data = await api.merchantInventory();
  return `${kpiCards(data.summary || {})}${dataCards(
    "Itens",
    data.items || [],
    {
      columns: [
        "name",
        "stock",
        "minimum_stock",
        "stock_status",
        "inventory_value",
      ],
    }
  )}`;
}

async function viewMerchantAlerts() {
  const data = await api.merchantInventoryAlerts();
  if (!data.total) {
    return `<div class="sw-panel p-4 text-center">
      <i class="bi bi-check-circle-fill text-success fs-1"></i>
      <h2 class="h6 mt-2">Nenhum alerta de estoque</h2>
      <p class="text-muted small mb-0">
        Todos os produtos estão acima do estoque mínimo.
      </p>
    </div>`;
  }

  const renderGroup = (title, rows, variant) => {
    if (!rows.length) return "";
    return `<section class="sw-panel p-3 mb-3">
      <h2 class="h6 mb-3">
        ${title} <span class="badge text-bg-${variant}">${rows.length}</span>
      </h2>
      ${cardGrid(rows.map((p) => listCard({
        title: p.name,
        badges: `<span class="badge text-bg-${variant}">${escapeHtml(title)}</span>`,
        fields: [
          ["Estoque", escapeHtml(p.stock ?? "—")],
          ["Estoque mínimo", escapeHtml(p.minimum_stock ?? "—")],
        ],
        actions: `<button class="btn btn-sm btn-outline-primary"
                data-action="product-adjust"
                data-id="${p.id}"
                data-name="${escapeHtml(p.name)}"
                data-stock="${p.stock}">Repor</button>`,
      })).join(""))}
    </section>`;
  };

  return (
    renderGroup("Sem estoque", data.out_of_stock || [], "danger") +
    renderGroup("Estoque baixo", data.low_stock || [], "warning")
  );
}

async function viewMerchantMovements() {
  const rows = await api.merchantStockMovements({ limit: 100 });
  return dataCards("Movimentações", rows, {
    columns: [
      "product_name",
      "type",
      "quantity",
      "stock_before",
      "stock_after",
      "reason",
      "created_at",
    ],
  });
}

/**
 * Helper de agendamentos — usado por lojista e prestador.
 * A única diferença era o prefixo da ação (merchant- vs plain).
 */
function appointmentsView({ rows, actionPrefix }) {
  const normalized = rows.map((a) => ({
    id: a.id,
    cliente: a.customer?.name,
    servico: a.service?.name,
    quando: shortDate(a.scheduled_at),
    status: a.status,
  }));

  const a = (rowId, s, label, cls) =>
    `<button class="btn btn-sm ${cls} me-1"
             data-action="${actionPrefix}${s}"
             data-id="${rowId}">${label}</button>`;

  return dataCards("Agendamentos", normalized, {
    actions: (row) => {
      if (row.status === "pending")
        return (
          a(row.id, "confirm", "Confirmar", "btn-outline-primary") +
          a(row.id, "cancel", "Cancelar", "btn-outline-danger")
        );
      if (row.status === "confirmed")
        return (
          a(row.id, "complete", "Concluir", "btn-outline-success") +
          a(row.id, "cancel", "Cancelar", "btn-outline-danger")
        );
      return "";
    },
  });
}

async function viewMerchantAppointments() {
  const rows = await api.merchantAppointments();
  return appointmentsView({ rows, actionPrefix: "merchant-appointment-" });
}

// ═══════════════════════════════════════════════════════════
// Views — prestador
// ═══════════════════════════════════════════════════════════

async function viewProviderOverview() {
  const data = await api.providerDashboard();
  return `${kpiCards({
    services_count: data.services_count,
    pending_appointments: data.pending_appointments,
    completed_appointments: data.completed_appointments,
  })}`;
}

async function viewProviderServices() {
  const rows = await api.providerServices();
  return dataCards("Serviços", rows, {
    columns: [
      "id",
      "title",
      "pricing_model",
      "price",
      "duration_minutes",
      "modality",
      "active",
    ],
  });
}

async function viewProviderAppointments() {
  const rows = await api.providerAppointments();
  return appointmentsView({ rows, actionPrefix: "appointment-" });
}

async function viewProviderProfile() {
  const p = await api.providerProfile();
  return `<div class="sw-panel p-3 mb-3">
    <h2 class="h6">Perfil profissional</h2>
    <form id="sw-provider-form" class="row g-2">
      <div class="col-12"><label class="form-label small">Headline</label>
        <input name="headline" class="form-control" value="${escapeHtml(
          p.headline || ""
        )}"></div>
      <div class="col-12"><label class="form-label small">Bio</label>
        <textarea name="bio" class="form-control" rows="3">${escapeHtml(
          p.bio || ""
        )}</textarea></div>
      <div class="col-4"><label class="form-label small">Cidade</label>
        <input name="city" class="form-control" value="${escapeHtml(
          p.city || ""
        )}"></div>
      <div class="col-2"><label class="form-label small">UF</label>
        <input name="state" class="form-control" maxlength="2" value="${escapeHtml(
          p.state || ""
        )}"></div>
      <div class="col-3"><label class="form-label small">Anos de experiência</label>
        <input name="years_experience" type="number" min="0" class="form-control" value="${
          p.years_experience ?? ""
        }"></div>
      <div class="col-3"><label class="form-label small">Raio (km)</label>
        <input name="service_radius_km" type="number" step="0.01" min="0" class="form-control" value="${
          p.service_radius_km ?? ""
        }"></div>
      <div class="col-12 d-flex gap-3">
        <div class="form-check"><input class="form-check-input" type="checkbox" name="is_available" ${
          p.is_available ? "checked" : ""
        }>
          <label class="form-check-label small">Disponível</label></div>
        <div class="form-check"><input class="form-check-input" type="checkbox" name="offers_remote" ${
          p.offers_remote ? "checked" : ""
        }>
          <label class="form-check-label small">Atende remoto</label></div>
        <div class="form-check"><input class="form-check-input" type="checkbox" name="offers_in_person" ${
          p.offers_in_person ? "checked" : ""
        }>
          <label class="form-check-label small">Atende presencial</label></div>
      </div>
      <div class="col-12"><button class="btn btn-primary">Salvar perfil</button></div>
    </form></div>`;
}

// ═══════════════════════════════════════════════════════════
// Views — motorista
// ═══════════════════════════════════════════════════════════

async function viewDriverOverview() {
  const data = await api.driverDashboard();
  const profile = data.profile || {};
  const isAvailable = Boolean(profile.available);
  const isApproved = Boolean(profile.approved);

  const toggleHtml = `
    <div class="sw-panel p-3 mb-3 d-flex justify-content-between align-items-center">
      <div>
        <div class="fw-semibold">Turno de entregas</div>
        <div class="text-muted small">
          ${
            isApproved
              ? isAvailable
                ? "Você está recebendo entregas."
                : "Você está offline — nenhuma entrega será oferecida."
              : "Aguardando aprovação da administração."
          }
        </div>
      </div>
      <button class="btn ${isAvailable ? "btn-success" : "btn-outline-secondary"}"
        data-action="driver-toggle-availability"
        data-available="${isAvailable}"
        ${isApproved ? "" : "disabled"}>
        <i class="bi bi-${isAvailable ? "toggle-on" : "toggle-off"} me-1"></i>
        ${isAvailable ? "Disponível" : "Indisponível"}
      </button>
    </div>`;

  const active = data.active_deliveries || [];
  const available = data.available_deliveries || [];
  const e = data.earnings || {};

  return `${toggleHtml}
    ${kpiCards({
      today: e.today,
      period: e.period,
      total: e.total,
      completed_in_period: e.completed_in_period,
    })}
    ${dataCards(
      "Entregas ativas",
      active.map((d) => ({
        id: d.id,
        order_id: d.order_id,
        status: d.status,
        delivery_address: d.delivery_address,
        fee: d.delivery_fee,
      })),
      {
        columns: ["id", "order_id", "status", "delivery_address", "fee"],
        actions: (row) => {
          if (row.status === "assigned")
            return `<button class="btn btn-sm btn-outline-primary" data-action="delivery-accept" data-id="${row.id}">Aceitar</button>`;
          if (row.status === "accepted")
            return `<button class="btn btn-sm btn-outline-primary" data-action="delivery-pickup" data-id="${row.id}">Marcar coletado</button>`;
          if (row.status === "picked_up")
            return `<button class="btn btn-sm btn-outline-success" data-action="delivery-complete" data-id="${row.id}" data-order-id="${row.order_id || row.order?.id || ""}">Entregar</button>`;
          return "";
        },
      }
    )}
    ${dataCards(
      "Disponíveis",
      available.map((d) => ({
        id: d.id,
        order_id: d.order_id,
        status: d.status,
        fee: d.delivery_fee,
      })),
      {
        columns: ["id", "order_id", "status", "fee"],
        actions: (row) =>
          `<button class="btn btn-sm btn-outline-primary" data-action="delivery-accept" data-id="${row.id}">Aceitar</button>`,
      }
    )}`;
}

async function viewDriverHistory() {
  const data = await api.driverHistory({ period: "90d", limit: 100 });
  return `${kpiCards({
    total_earnings: data.total_earnings,
    count: data.count,
  })}
  ${dataCards("Histórico", data.items || [], {
    columns: ["order_id", "delivery_address", "delivery_fee", "delivered_at"],
  })}`;
}

// ═══════════════════════════════════════════════════════════
// Views — admin
// ═══════════════════════════════════════════════════════════

async function viewAdminOverview() {
  const data = await api.adminDashboard();
  const kpis = data.kpis || {};
  const roleLabel = { customer: "Clientes", merchant: "Lojistas", provider: "Prestadores", driver: "Motoristas", admin: "Administradores" };
  const cards = [
    ["Usuários", Number(kpis.users || 0), "bi-people", "purple"],
    ["Lojas", Number(kpis.stores || 0), "bi-shop", "blue"],
    ["Pedidos", Number(kpis.orders || 0), "bi-bag-check", "green"],
    ["Motoristas disponíveis", `${Number(kpis.available_drivers || 0)} de ${Number(kpis.drivers || 0)}`, "bi-bicycle", "amber"],
    ["Volume bruto pago (GMV)", money(kpis.gross_revenue || 0), "bi-cart-check", "purple"],
    ["Receita da plataforma", money(kpis.platform_revenue || 0), "bi-graph-up-arrow", "green"],
  ];
  const distribution = (title, dict, labels) => {
    const entries = Object.entries(dict || {});
    if (!entries.length) return "";
    return `<div class="col-12 col-md-4"><div class="sw-panel p-3 h-100">
      <h3 class="h6 mb-2">${escapeHtml(title)}</h3>
      <div class="d-flex flex-wrap gap-1">${entries.map(([key, value]) =>
        `<span class="badge text-bg-light border">${escapeHtml(labels[key] || key)}: <strong>${Number(value || 0)}</strong></span>`).join("")}</div>
    </div></div>`;
  };
  const recent = data.recent_orders || [];
  return `
    <section class="sw-admin-intro sw-panel p-3 p-md-4 mb-3">
      <span class="sw-admin-eyebrow">OPERAÇÃO · SYNCROWAY</span>
      <h2 class="h4 mb-1 mt-1">Visão geral</h2>
      <p class="text-muted small mb-0">Usuários, lojas, pedidos e receita da plataforma em um só lugar.</p>
      <div class="row g-2 mt-2">
        ${cards.map(([label, value, icon, tone]) => `
          <div class="col-6 col-lg-4"><div class="sw-finance-card sw-overview-card sw-finance-${tone} h-100">
            <span class="small"><i class="bi ${icon} me-1"></i>${escapeHtml(label)}</span>
            <strong>${escapeHtml(String(value))}</strong>
          </div></div>`).join("")}
      </div>
    </section>
    <div class="row g-2 mb-3">
      ${distribution("Usuários por perfil", data.users_by_role, roleLabel)}
      ${distribution("Pedidos por status", data.orders_by_status, STATUS_LABEL)}
      ${distribution("Entregas por status", data.deliveries_by_status, STATUS_LABEL)}
    </div>
    <section class="sw-panel p-3 mb-3">
      <h3 class="h6 mb-3">Últimos pedidos</h3>
      ${cardGrid(recent.map((order) => listCard({
        title: order.code || `Pedido #${Number(order.id)}`,
        badges: `${badge(order.status)}${badge(order.payment_status)}`,
        fields: [
          ["Método de pagamento", escapeHtml(paymentMethodLabel(order.payment_method))],
          ["Total", escapeHtml(money(order.total))],
          ["Criado em", escapeHtml(shortDate(order.created_at))],
        ],
        actions: `<button class="btn btn-sm btn-outline-secondary" data-action="order-detail" data-id="${Number(order.id)}">Detalhes</button>`,
      })).join(""), "Nenhum pedido ainda.")}
    </section>`;
}

async function viewAdminFinance() {
  const params = adminFinanceState.dateFrom || adminFinanceState.dateTo
    ? { date_from: adminFinanceState.dateFrom, date_to: adminFinanceState.dateTo }
    : { period: adminFinanceState.period };
  const data = await api.adminFinance(params);
  const period = data.period || {};
  const cards = [
    ["Volume bruto pago (GMV)", data.gmv, "bi-cart-check", "purple"],
    ["Receita da plataforma", data.platform_revenue, "bi-graph-up-arrow", "green"],
    ["Taxas de entrega", data.delivery_fees, "bi-bicycle", "blue"],
    ["Recebíveis de pedidos pendentes", data.pending_receivables, "bi-hourglass-split", "amber"],
    ["Transações liquidadas", data.transactions?.settled_amount, "bi-check-circle", "green"],
    ["Transações pendentes", data.transactions?.open_amount, "bi-clock-history", "amber"],
  ];
  return `
    <section class="sw-admin-intro sw-panel p-3 p-md-4 mb-3">
      <div class="d-flex flex-wrap justify-content-between align-items-start gap-3">
        <div><span class="sw-admin-eyebrow">CONTROLADORIA · SYNCROWAY</span>
          <h2 class="h4 mb-1 mt-1">Visão financeira</h2>
          <p class="text-muted small mb-0">Acompanhe volume transacionado, receita própria e obrigações de repasse.</p></div>
        <span class="badge text-bg-light border">Período: ${escapeHtml(period.date_from || "Todo o histórico")} até ${escapeHtml(period.date_to || "hoje")}</span>
      </div>
      <form id="sw-finance-filter" class="row g-2 align-items-end mt-2">
        <div class="col-12 col-sm-4 col-lg-3"><label class="form-label small" for="sw-finance-period">Período rápido</label>
          <select id="sw-finance-period" name="period" class="form-select">
            <option value="7d" ${adminFinanceState.period==="7d"?"selected":""}>Últimos 7 dias</option>
            <option value="30d" ${adminFinanceState.period==="30d"?"selected":""}>Últimos 30 dias</option>
            <option value="90d" ${adminFinanceState.period==="90d"?"selected":""}>Últimos 90 dias</option>
            <option value="all" ${adminFinanceState.period==="all"?"selected":""}>Todo o histórico</option>
          </select></div>
        <div class="col-6 col-sm-3 col-lg-2"><label class="form-label small" for="sw-finance-from">De</label><input id="sw-finance-from" name="date_from" type="date" class="form-control" value="${escapeHtml(adminFinanceState.dateFrom)}"></div>
        <div class="col-6 col-sm-3 col-lg-2"><label class="form-label small" for="sw-finance-to">Até</label><input id="sw-finance-to" name="date_to" type="date" class="form-control" value="${escapeHtml(adminFinanceState.dateTo)}"></div>
        <div class="col-12 col-sm-2"><button class="btn btn-primary w-100" type="submit"><i class="bi bi-funnel me-1"></i>Aplicar</button></div>
      </form>
    </section>
    <div class="row g-3 mb-3">
      ${cards.map(([label,value,icon,tone])=>`
        <div class="col-6 col-xl-4"><article class="sw-finance-card sw-finance-${tone} h-100">
          <div class="d-flex justify-content-between align-items-start gap-2"><span class="small">${label}</span><i class="bi ${icon}" aria-hidden="true"></i></div>
          <strong>${money(Number(value || 0))}</strong>
        </article></div>`).join("")}
    </div>
    <div class="row g-3 mb-3">
      <div class="col-md-6"><section class="sw-panel p-3 h-100"><h3 class="h6 mb-3">Pedidos no período</h3>
        <div class="d-flex justify-content-between py-2 border-bottom"><span class="text-muted small">Total de pedidos</span><strong>${Number(data.orders?.total || 0)}</strong></div>
        <div class="d-flex justify-content-between py-2 border-bottom"><span class="text-muted small">Pagos</span><strong class="text-success">${Number(data.orders?.paid || 0)}</strong></div>
        <div class="d-flex justify-content-between py-2"><span class="text-muted small">Pendentes</span><strong class="text-warning">${Number(data.orders?.pending || 0)}</strong></div>
      </section></div>
      <div class="col-md-6"><section class="sw-panel p-3 h-100"><h3 class="h6 mb-3">Conciliação de transações</h3>
        <div class="d-flex justify-content-between py-2 border-bottom"><span class="text-muted small">Quantidade de transações</span><strong>${Number(data.transactions?.count || 0)}</strong></div>
        <div class="d-flex justify-content-between py-2 border-bottom"><span class="text-muted small">Valor liquidado</span><strong class="text-success">${money(data.transactions?.settled_amount || 0)}</strong></div>
        <div class="d-flex justify-content-between py-2"><span class="text-muted small">Valor pendente</span><strong class="text-warning">${money(data.transactions?.open_amount || 0)}</strong></div>
      </section></div>
    </div>
    <section class="sw-panel p-3 mb-3">
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div><h3 class="h6 mb-1">Detalhamento e conciliação</h3><p class="small text-muted mb-0">Consulte os lançamentos individuais, beneficiários e motivos de bloqueio antes de liquidar.</p></div>
        <button class="btn btn-sm btn-outline-primary" type="button" data-view="transactions"><i class="bi bi-receipt me-1"></i>Abrir transações</button>
      </div>
      <div class="alert alert-info small mt-3 mb-0"><strong>Critério contábil:</strong> GMV representa o volume dos pedidos pagos; receita da plataforma representa as comissões registradas. Taxas de entrega e valores de repasse não são receita própria. A liquidação continua sujeita às regras do backend e ao status efetivo da entrega/pagamento.</div>
    </section>`;
}

function bindAdminFinance(scope) {
  scope.querySelector("#sw-finance-filter")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    adminFinanceState.period = String(form.get("period") || "30d");
    adminFinanceState.dateFrom = String(form.get("date_from") || "");
    adminFinanceState.dateTo = String(form.get("date_to") || "");
    if (adminFinanceState.dateFrom || adminFinanceState.dateTo) adminFinanceState.period = "";
    refreshCurrentView();
  });
  scope.querySelector('[data-view="transactions"]')?.addEventListener("click", () => {
    currentView = "transactions";
    document.querySelectorAll("#sw-tabs [data-view]").forEach((tab) => {
      const active = tab.dataset.view === "transactions";
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    renderCurrentView();
  });
}

const TX_STATUS_OPTIONS = [
  ["", "Todos os status"],
  ["pending", "Pendente"],
  ["settled", "Liquidado"],
  ["refunded", "Reembolsado"],
  ["failed", "Falhou"],
];
const TX_TYPE_OPTIONS = [
  ["", "Todos os tipos"],
  ["commission", "Comissão"],
  ["store_receivable", "Repasse à loja"],
  ["provider_receivable", "Repasse ao prestador"],
  ["delivery_fee", "Taxa de entrega"],
  ["refund", "Reembolso"],
];

async function viewAdminTransactions() {
  const fetched = await api.adminTransactions(transactionParams(adminTxState));
  const hasNext = fetched.length > adminTxState.pageSize;
  const rows = fetched.slice(0, adminTxState.pageSize);
  const options = (list, current) =>
    list
      .map(
        ([value, label]) =>
          `<option value="${value}"${value === current ? " selected" : ""}>${label}</option>`
      )
      .join("");
  const action = (row) => {
    const state = settleState(row);
    if (state.enabled) {
      return `<button class="btn btn-sm btn-outline-success" data-action="transaction-settle" data-id="${row.id}">Liquidar</button>`;
    }
    return `<button class="btn btn-sm btn-outline-secondary" disabled title="${escapeHtml(state.reason)}">Liquidar</button>
      <div class="small text-muted mt-1">${escapeHtml(state.reason)}</div>`;
  };
  return `<div class="sw-panel p-3 mb-3">
    <h2 class="h6">Transações</h2>
    <form id="sw-tx-filter" class="row g-2 mb-3">
      <div class="col-6 col-md-3"><label class="form-label small">Status</label>
        <select name="status" class="form-select form-select-sm">${options(TX_STATUS_OPTIONS, adminTxState.status)}</select></div>
      <div class="col-6 col-md-3"><label class="form-label small">Tipo</label>
        <select name="type" class="form-select form-select-sm">${options(TX_TYPE_OPTIONS, adminTxState.type)}</select></div>
      <div class="col-6 col-md-3"><label class="form-label small">Pedido (número)</label>
        <input name="order_id" type="number" min="1" class="form-control form-control-sm" value="${escapeHtml(adminTxState.orderId)}" placeholder="Ex.: 30"></div>
      <div class="col-6 col-md-3 d-flex align-items-end gap-2">
        <button class="btn btn-sm btn-primary" type="submit">Filtrar</button>
        <button class="btn btn-sm btn-outline-secondary" type="button" id="sw-tx-clear">Limpar</button></div>
    </form>
    ${cardGrid(rows.map((row) => listCard({
        title: `Pedido #${row.order_id ?? "—"}`,
        subtitle: transactionTypeLabel(row.type),
        badges: badge(row.status),
        fields: [
          ["Beneficiário", escapeHtml(beneficiaryLabel(row.beneficiary))],
          ["Valor", escapeHtml(money(row.amount))],
          ["Criada em", escapeHtml(shortDate(row.created_at))],
        ],
        actions: action(row),
      })).join(""), "Nenhuma transação encontrada com esses filtros.")}
    <div class="d-flex justify-content-between align-items-center mt-3">
      <span class="small text-muted">Página ${adminTxState.page + 1} · ${rows.length} transação(ões) nesta página</span>
      <span class="d-flex gap-2">
        <button class="btn btn-sm btn-outline-secondary" id="sw-tx-prev" ${adminTxState.page === 0 ? "disabled" : ""}>Anterior</button>
        <button class="btn btn-sm btn-outline-secondary" id="sw-tx-next" ${hasNext ? "" : "disabled"}>Próxima</button>
      </span>
    </div>
  </div>`;
}

function bindAdminUsers(scope) {
  scope.querySelector("#sw-user-search")?.addEventListener("change", (event) => { adminUserState.query = event.target.value; refreshCurrentView(); });
  scope.querySelector("#sw-user-role")?.addEventListener("change", (event) => { adminUserState.role = event.target.value; refreshCurrentView(); });
  scope.querySelector("#sw-user-active")?.addEventListener("change", (event) => { adminUserState.active = event.target.value; refreshCurrentView(); });
  scope.querySelector("#sw-user-clear")?.addEventListener("click", () => { Object.assign(adminUserState,{query:"",role:"",active:""}); refreshCurrentView(); });
  scope.querySelector("#sw-user-create")?.addEventListener("click", () => openAdminUserModal());
  scope.querySelectorAll('[data-action="admin-user-edit"]').forEach(button=>button.addEventListener("click",()=>openAdminUserModal({
    id:Number(button.dataset.id),name:button.dataset.name||"",phone:button.dataset.phone||"",role:button.dataset.role||"customer",active:button.dataset.active==="true"
  })));
}

function openAdminUserModal(user = null) {
  document.getElementById("sw-admin-user-modal")?.remove();
  const editing = Boolean(user);
  const roleOptions = [["customer","Cliente"],["merchant","Lojista"],["provider","Prestador"],["admin","Administrador"]];
  document.body.insertAdjacentHTML("beforeend",`
    <div class="modal fade" id="sw-admin-user-modal" tabindex="-1" aria-hidden="true"><div class="modal-dialog modal-dialog-centered"><div class="modal-content">
      <form id="sw-admin-user-form"><div class="modal-header"><h2 class="modal-title h5">${editing?"Editar usuário":"Novo usuário"}</h2><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button></div>
      <div class="modal-body"><div class="mb-3"><label class="form-label">Nome</label><input name="name" class="form-control" maxlength="120" required value="${escapeHtml(user?.name||"")}"></div>
      ${editing?"":'<div class="mb-3"><label class="form-label">E-mail</label><input name="email" type="email" class="form-control" required></div>'}
      <div class="mb-3"><label class="form-label">Telefone</label><input name="phone" class="form-control" maxlength="30" value="${escapeHtml(user?.phone||"")}"></div>
      <div class="mb-3"><label class="form-label">Perfil</label>${editing && user?.role==="driver" ? '<input type="hidden" name="role" value="driver"><input class="form-control" value="Motorista — gerencie aprovação no módulo Motoristas" disabled>' : `<select name="role" class="form-select" ${editing?"":"required"}>${roleOptions.map(([value,label])=>`<option value="${value}" ${user?.role===value?"selected":""}>${label}</option>`).join("")}</select>`}</div>
      ${editing?'<div class="form-check"><input class="form-check-input" type="checkbox" name="active" id="sw-user-modal-active"><label class="form-check-label" for="sw-user-modal-active">Conta ativa</label></div>':'<div class="mb-2"><label class="form-label">Senha inicial</label><input name="password" type="password" minlength="8" class="form-control" required autocomplete="new-password"></div>'}
      <p class="small text-muted mt-3 mb-0">Motoristas devem ser cadastrados no módulo Motoristas para registrar CNH, documento e veículo.</p><div class="small text-danger mt-2" id="sw-admin-user-error" role="alert"></div></div>
      <div class="modal-footer"><button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button><button class="btn btn-primary" type="submit">Salvar usuário</button></div></form>
    </div></div></div>`);
  const element=document.getElementById("sw-admin-user-modal");
  if(editing) element.querySelector('[name="active"]').checked=user.active;
  const modal=new bootstrap.Modal(element);modal.show();element.addEventListener("hidden.bs.modal",()=>element.remove());
  element.querySelector("form").addEventListener("submit",async event=>{
    event.preventDefault();const form=new FormData(event.currentTarget);const button=event.currentTarget.querySelector('[type="submit"]');button.disabled=true;
    try{
      if(editing) await api.adminUpdateUser(user.id,{name:String(form.get("name")||"").trim(),phone:String(form.get("phone")||"").trim()||null,role:String(form.get("role")),active:form.get("active")==="on"});
      else await api.adminCreateUser({name:String(form.get("name")||"").trim(),email:String(form.get("email")||"").trim(),phone:String(form.get("phone")||"").trim()||null,role:String(form.get("role")),password:String(form.get("password")||"")});
      modal.hide();toast(editing?"Usuário atualizado":"Usuário cadastrado","success");await refreshCurrentView();
    }catch(error){element.querySelector("#sw-admin-user-error").textContent=error.message;button.disabled=false;}
  });
}

function bindAdminDrivers(scope) {
  scope.querySelector("#sw-driver-search")?.addEventListener("change",event=>{adminDriverState.query=event.target.value;refreshCurrentView();});
  scope.querySelector("#sw-driver-status")?.addEventListener("change",event=>{adminDriverState.status=event.target.value;refreshCurrentView();});
  scope.querySelector("#sw-driver-clear")?.addEventListener("click",()=>{Object.assign(adminDriverState,{query:"",status:""});refreshCurrentView();});
  scope.querySelector("#sw-driver-create")?.addEventListener("click",()=>openAdminDriverModal());
}

function openAdminDriverModal() {
  document.getElementById("sw-admin-driver-modal")?.remove();
  document.body.insertAdjacentHTML("beforeend",`
    <div class="modal fade" id="sw-admin-driver-modal" tabindex="-1" aria-hidden="true"><div class="modal-dialog modal-lg modal-dialog-centered"><div class="modal-content">
      <form id="sw-admin-driver-form"><div class="modal-header"><h2 class="modal-title h5">Cadastrar motorista</h2><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button></div>
      <div class="modal-body"><div class="row g-3">
        <div class="col-md-6"><label class="form-label">Nome completo</label><input name="name" class="form-control" maxlength="120" required></div>
        <div class="col-md-6"><label class="form-label">E-mail</label><input name="email" type="email" class="form-control" required></div>
        <div class="col-md-6"><label class="form-label">Telefone</label><input name="phone" class="form-control" maxlength="30"></div>
        <div class="col-md-6"><label class="form-label">Senha inicial</label><input name="password" type="password" minlength="8" class="form-control" required autocomplete="new-password"></div>
        <div class="col-md-6"><label class="form-label">CPF / documento</label><input name="document" class="form-control" required></div>
        <div class="col-md-6"><label class="form-label">CNH</label><input name="license_number" class="form-control" required></div>
        <div class="col-md-6"><label class="form-label">Tipo de veículo</label><select name="vehicle_type" class="form-select" required><option value="">Selecione</option><option value="motorcycle">Moto</option><option value="car">Carro</option><option value="bike">Bicicleta</option><option value="van">Van</option></select></div>
        <div class="col-md-6"><label class="form-label">Placa</label><input name="vehicle_plate" class="form-control text-uppercase" maxlength="10" required></div>
        <div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" name="approved" id="sw-driver-approved"><label class="form-check-label" for="sw-driver-approved">Aprovar cadastro após criação</label></div></div>
      </div><div class="small text-danger mt-3" id="sw-admin-driver-error" role="alert"></div><p class="small text-muted mt-2 mb-0">Dados documentais são enviados diretamente à API autenticada e não são exibidos na listagem.</p></div>
      <div class="modal-footer"><button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button><button class="btn btn-primary" type="submit">Cadastrar motorista</button></div></form>
    </div></div></div>`);
  const element=document.getElementById("sw-admin-driver-modal");const modal=new bootstrap.Modal(element);modal.show();element.addEventListener("hidden.bs.modal",()=>element.remove());
  element.querySelector("form").addEventListener("submit",async event=>{
    event.preventDefault();const form=new FormData(event.currentTarget);const button=event.currentTarget.querySelector('[type="submit"]');button.disabled=true;
    try{
      await api.adminCreateDriver({name:String(form.get("name")||"").trim(),email:String(form.get("email")||"").trim(),phone:String(form.get("phone")||"").trim()||null,password:String(form.get("password")||""),document:String(form.get("document")||"").trim(),license_number:String(form.get("license_number")||"").trim(),vehicle_type:String(form.get("vehicle_type")||""),vehicle_plate:String(form.get("vehicle_plate")||"").trim().toUpperCase(),approved:form.get("approved")==="on",available:false});
      modal.hide();toast("Motorista cadastrado","success");await refreshCurrentView();
    }catch(error){element.querySelector("#sw-admin-driver-error").textContent=error.message;button.disabled=false;}
  });
}

function bindAdminTransactions(scope) {
  scope.querySelector("#sw-tx-filter")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    adminTxState.status = String(form.get("status") || "");
    adminTxState.type = String(form.get("type") || "");
    adminTxState.orderId = String(form.get("order_id") || "").trim();
    adminTxState.page = 0;
    refreshCurrentView();
  });
  scope.querySelector("#sw-tx-clear")?.addEventListener("click", () => {
    Object.assign(adminTxState, { page: 0, status: "", type: "", orderId: "" });
    refreshCurrentView();
  });
  scope.querySelector("#sw-tx-prev")?.addEventListener("click", () => {
    if (adminTxState.page > 0) adminTxState.page -= 1;
    refreshCurrentView();
  });
  scope.querySelector("#sw-tx-next")?.addEventListener("click", () => {
    adminTxState.page += 1;
    refreshCurrentView();
  });
}

async function viewAdminUsers() {
  const rows = await api.adminUsers({ limit: 200 });
  const roles = [["","Todos os perfis"],["customer","Clientes"],["merchant","Lojistas"],["provider","Prestadores"],["driver","Motoristas"],["admin","Administradores"]];
  const filtered = rows.filter((user) => {
    const q = adminUserState.query.toLocaleLowerCase("pt-BR");
    return (!q || [user.name,user.email,user.phone,String(user.id)].some(v=>String(v||"").toLocaleLowerCase("pt-BR").includes(q)))
      && (!adminUserState.role || user.role === adminUserState.role)
      && (adminUserState.active === "" || String(Boolean(user.active)) === adminUserState.active);
  });
  const options = roles.map(([value,label])=>`<option value="${value}" ${adminUserState.role===value?"selected":""}>${label}</option>`).join("");
  const counts = rows.reduce((acc,user)=>{acc[user.role]=(acc[user.role]||0)+1;return acc;},{});
  const roleLabel = {customer:"Cliente",merchant:"Lojista",provider:"Prestador",driver:"Motorista",admin:"Administrador"};
  return `
    <section class="sw-admin-intro sw-panel p-3 p-md-4 mb-3">
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-2"><div><span class="sw-admin-eyebrow">ACESSOS E CADASTROS</span><h2 class="h4 mb-1 mt-1">Gestão de usuários</h2><p class="text-muted small mb-0">Pesquise contas, confira permissões e gerencie a situação cadastral.</p></div>
        <button class="btn btn-primary" id="sw-user-create"><i class="bi bi-person-plus me-1"></i>Novo usuário</button></div>
      <div class="row g-2 mt-2">
        ${Object.entries(counts).map(([role,count])=>`<div class="col-6 col-md-4 col-xl"><div class="sw-admin-mini-stat"><span>${escapeHtml(roleLabel[role]||role)}</span><strong>${count}</strong></div></div>`).join("")}
      </div>
    </section>
    <section class="sw-panel p-3 mb-3">
      <div class="row g-2">
        <div class="col-12 col-md-5"><label class="form-label small" for="sw-user-search">Pesquisar</label><input id="sw-user-search" class="form-control" value="${escapeHtml(adminUserState.query)}" placeholder="Nome, e-mail, telefone ou ID"></div>
        <div class="col-6 col-md-3"><label class="form-label small" for="sw-user-role">Perfil</label><select id="sw-user-role" class="form-select">${options}</select></div>
        <div class="col-6 col-md-2"><label class="form-label small" for="sw-user-active">Situação</label><select id="sw-user-active" class="form-select"><option value="" ${adminUserState.active===""?"selected":""}>Todas</option><option value="true" ${adminUserState.active==="true"?"selected":""}>Ativos</option><option value="false" ${adminUserState.active==="false"?"selected":""}>Inativos</option></select></div>
        <div class="col-12 col-md-2 d-flex align-items-end"><button id="sw-user-clear" class="btn btn-outline-secondary w-100">Limpar filtros</button></div>
      </div>
      <div class="d-flex justify-content-between mt-3"><span class="small text-muted">${filtered.length} de ${rows.length} usuários</span><span class="small text-muted">Até 200 registros por consulta</span></div>
      <div class="mt-3">${cardGrid(filtered.map(user => listCard({
        title: user.name || "Usuário",
        subtitle: `#${Number(user.id)}`,
        badges: `<span class="badge text-bg-light border">${escapeHtml(roleLabel[user.role] || "Outro perfil")}</span>${user.active ? '<span class="badge text-bg-success">Ativo</span>' : '<span class="badge text-bg-secondary">Inativo</span>'}`,
        fields: [
          ["E-mail", escapeHtml(cleanDisplayText(user.email) || "—")],
          ["Telefone", escapeHtml(cleanDisplayText(user.phone) || "Telefone não informado")],
        ],
        actions: `<button class="btn btn-sm btn-outline-primary" data-action="admin-user-edit" data-id="${Number(user.id)}" data-name="${escapeHtml(user.name||"")}" data-phone="${escapeHtml(user.phone||"")}" data-role="${escapeHtml(user.role||"customer")}" data-active="${Boolean(user.active)}">Editar</button>
          ${user.id!==session.user?.id?`<button class="btn btn-sm ${user.active?"btn-outline-danger":"btn-outline-success"}" data-action="admin-user-active" data-id="${Number(user.id)}" data-active="${Boolean(user.active)}">${user.active?"Desativar":"Ativar"}</button>`:'<span class="small text-muted align-self-center">Sua conta</span>'}`,
      })).join(""), "Nenhum usuário encontrado para os filtros selecionados.")}</div>
    </section>`;
}

function bindAdminStores(scope) {
  scope.querySelector("#sw-store-search")?.addEventListener("change", (event) => { adminStoreState.query = event.target.value; refreshCurrentView(); });
  scope.querySelector("#sw-store-status")?.addEventListener("change", (event) => { adminStoreState.status = event.target.value; refreshCurrentView(); });
  scope.querySelector("#sw-store-clear")?.addEventListener("click", () => { Object.assign(adminStoreState, { query: "", status: "" }); refreshCurrentView(); });
}

async function viewAdminStores() {
  const rows = await api.adminStores();
  const filtered = rows.filter((store) => {
    const q = adminStoreState.query.toLocaleLowerCase("pt-BR");
    return (!q || [store.name, store.category, store.city, store.owner?.name, store.owner?.email, String(store.id)]
      .some((v) => String(v || "").toLocaleLowerCase("pt-BR").includes(q)))
      && (!adminStoreState.status
        || (adminStoreState.status === "active" ? store.active === true
          : adminStoreState.status === "inactive" ? store.active === false
          : adminStoreState.status === "accepting" ? store.active === true && store.accepts_orders === true
          : adminStoreState.status === "paused" ? store.accepts_orders !== true
          : true));
  });
  const stats = {
    total: rows.length,
    active: rows.filter((s) => s.active === true).length,
    accepting: rows.filter((s) => s.active === true && s.accepts_orders === true).length,
    inactive: rows.filter((s) => s.active === false).length,
  };
  const commission = (store) => {
    const rate = Number(store.commission_rate || 0);
    const percent = rate > 0 && rate <= 1 ? rate * 100 : rate;
    return `${percent.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
  };
  return `
    <section class="sw-admin-intro sw-panel p-3 p-md-4 mb-3">
      <span class="sw-admin-eyebrow">MARKETPLACE · LOJISTAS</span>
      <h2 class="h4 mb-1 mt-1">Gestão de lojas</h2>
      <p class="text-muted small mb-0">Situação cadastral, operação de pedidos, frete e comissão de cada loja.</p>
      <div class="row g-2 mt-2">
        ${[["Cadastradas", stats.total], ["Ativas", stats.active], ["Aceitando pedidos", stats.accepting], ["Inativas", stats.inactive]]
          .map(([title, value]) => `<div class="col-6 col-md"><div class="sw-admin-mini-stat"><span>${title}</span><strong>${value}</strong></div></div>`).join("")}
      </div>
    </section>
    <section class="sw-panel p-3 mb-3">
      <div class="row g-2">
        <div class="col-12 col-md-6"><label class="form-label small" for="sw-store-search">Pesquisar loja</label><input id="sw-store-search" class="form-control" value="${escapeHtml(adminStoreState.query)}" placeholder="Nome, categoria, cidade, dono ou ID"></div>
        <div class="col-12 col-md-4"><label class="form-label small" for="sw-store-status">Situação</label><select id="sw-store-status" class="form-select">
          <option value="" ${!adminStoreState.status ? "selected" : ""}>Todas</option>
          <option value="active" ${adminStoreState.status === "active" ? "selected" : ""}>Ativas</option>
          <option value="accepting" ${adminStoreState.status === "accepting" ? "selected" : ""}>Aceitando pedidos</option>
          <option value="paused" ${adminStoreState.status === "paused" ? "selected" : ""}>Pedidos pausados</option>
          <option value="inactive" ${adminStoreState.status === "inactive" ? "selected" : ""}>Inativas</option>
        </select></div>
        <div class="col-12 col-md-2 d-flex align-items-end"><button id="sw-store-clear" class="btn btn-outline-secondary w-100">Limpar</button></div>
      </div>
      <p class="small text-muted mt-3 mb-2">${filtered.length} de ${rows.length} lojas</p>
      ${cardGrid(filtered.map((store) => {
          const active = store.active === true;
          const accepting = store.accepts_orders === true;
          const cityState = [store.city, store.state].filter(Boolean).join("/");
          return listCard({
            title: store.name || "Loja",
            subtitle: `${cleanDisplayText(store.category) || "Sem categoria"} · #${Number(store.id)}`,
            badges: `${active ? '<span class="badge text-bg-success">Ativa</span>' : '<span class="badge text-bg-danger">Inativa</span>'}${accepting ? '<span class="badge text-bg-success">Pedidos abertos</span>' : '<span class="badge text-bg-secondary">Pedidos pausados</span>'}`,
            fields: [
              ["Dono", escapeHtml(cleanDisplayText(store.owner?.name) || "—")],
              ["E-mail do dono", escapeHtml(cleanDisplayText(store.owner?.email) || "E-mail não informado")],
              ["Local", escapeHtml(cityState || "Não informado")],
              ["Endereço", escapeHtml(cleanDisplayText(store.address) || "—")],
              ["Frete", escapeHtml(money(store.delivery_fee))],
              ["Comissão", escapeHtml(commission(store))],
            ],
            actions: `<button class="btn btn-sm btn-outline-primary" data-action="admin-store-orders" data-id="${Number(store.id)}" data-accepts="${accepting}" ${!active ? 'disabled title="Ative a loja antes de abrir pedidos"' : ""}>${accepting ? "Pausar pedidos" : "Abrir pedidos"}</button>
              <button class="btn btn-sm ${active ? "btn-outline-danger" : "btn-outline-success"}" data-action="admin-store-active" data-id="${Number(store.id)}" data-active="${active}">${active ? "Desativar" : "Ativar"}</button>`,
          });
        }).join(""), "Nenhuma loja encontrada para os filtros selecionados.")}
    </section>`;
}

async function viewAdminDrivers() {
  const rows = await api.adminDrivers();
  const filtered = rows.filter((driver) => {
    const profile = driver.driver_profile || driver;
    const q = adminDriverState.query.toLocaleLowerCase("pt-BR");
    return (!q || [driver.name,driver.email,driver.phone,profile.vehicle_plate,profile.document,String(driver.id)].some(v=>String(v||"").toLocaleLowerCase("pt-BR").includes(q)))
      && (!adminDriverState.status || (adminDriverState.status==="approved" ? profile.approved===true : adminDriverState.status==="pending" ? profile.approved!==true : adminDriverState.status==="available" ? profile.available===true : adminDriverState.status==="unavailable" ? profile.available!==true : adminDriverState.status==="inactive" ? driver.active===false : true));
  });
  const profiles = rows.map(driver=>driver.driver_profile||driver);
  const stats = {
    total: rows.length,
    approved: profiles.filter(profile=>profile.approved===true).length,
    waiting: profiles.filter(profile=>profile.approved!==true).length,
    available: profiles.filter(profile=>profile.available===true).length,
    inactive: rows.filter(driver=>driver.active===false).length
  };
  const label = {car:"Carro",motorcycle:"Moto",bike:"Bicicleta",van:"Van"};
  return `
    <section class="sw-admin-intro sw-panel p-3 p-md-4 mb-3">
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-2"><div><span class="sw-admin-eyebrow">OPERAÇÃO LOGÍSTICA</span><h2 class="h4 mb-1 mt-1">Central de motoristas</h2><p class="text-muted small mb-0">Aprovação cadastral, disponibilidade e situação dos entregadores.</p></div>
        <button class="btn btn-primary" id="sw-driver-create"><i class="bi bi-person-plus me-1"></i>Cadastrar motorista</button></div>
      <div class="row g-2 mt-2">
        ${[["Cadastrados",stats.total,"total"],["Aprovados",stats.approved,"approved"],["Aguardando aprovação",stats.waiting,"waiting"],["Disponíveis",stats.available,"available"],["Inativos",stats.inactive,"inactive"]].map(([title,value,key])=>`<div class="col-6 col-md"><div class="sw-admin-mini-stat"><span>${title}</span><strong>${value}</strong></div></div>`).join("")}
      </div>
    </section>
    <section class="sw-panel p-3 mb-3">
      <div class="row g-2"><div class="col-12 col-md-6"><label class="form-label small" for="sw-driver-search">Pesquisar motorista</label><input id="sw-driver-search" class="form-control" value="${escapeHtml(adminDriverState.query)}" placeholder="Nome, e-mail, placa, documento ou ID"></div>
      <div class="col-12 col-md-4"><label class="form-label small" for="sw-driver-status">Situação</label><select id="sw-driver-status" class="form-select">
        <option value="" ${!adminDriverState.status?"selected":""}>Todos</option><option value="approved" ${adminDriverState.status==="approved"?"selected":""}>Aprovados</option><option value="pending" ${adminDriverState.status==="pending"?"selected":""}>Aguardando aprovação</option><option value="available" ${adminDriverState.status==="available"?"selected":""}>Disponíveis</option><option value="unavailable" ${adminDriverState.status==="unavailable"?"selected":""}>Indisponíveis</option><option value="inactive" ${adminDriverState.status==="inactive"?"selected":""}>Inativos</option>
      </select></div><div class="col-12 col-md-2 d-flex align-items-end"><button id="sw-driver-clear" class="btn btn-outline-secondary w-100">Limpar</button></div></div>
      <p class="small text-muted mt-3 mb-2">${filtered.length} de ${rows.length} motoristas</p>
      ${cardGrid(filtered.map(driver=>{const profile=driver.driver_profile||driver;const approved=profile.approved===true;const available=profile.available===true;const active=driver.active!==false;return listCard({
        title: driver.name || "Motorista",
        subtitle: `#${Number(driver.id)}`,
        badges: `${approved?'<span class="badge text-bg-success">Aprovado</span>':'<span class="badge text-bg-warning">Pendente</span>'}${available?'<span class="badge text-bg-success">Disponível</span>':'<span class="badge text-bg-secondary">Indisponível</span>'}${active?'<span class="badge text-bg-success">Conta ativa</span>':'<span class="badge text-bg-danger">Conta inativa</span>'}`,
        fields: [
          ["E-mail", escapeHtml(cleanDisplayText(driver.email) || "—")],
          ["Veículo", escapeHtml(label[profile.vehicle_type] || "Não informado")],
          ["Placa", escapeHtml(cleanDisplayText(profile.vehicle_plate) || "Placa não informada")],
        ],
        actions: `<button class="btn btn-sm ${approved?"btn-outline-warning":"btn-outline-success"}" data-action="admin-driver-approve" data-id="${Number(driver.id)}" data-approved="${approved}">${approved?"Revogar aprovação":"Aprovar"}</button>
        <button class="btn btn-sm btn-outline-primary" data-action="admin-driver-available" data-id="${Number(driver.id)}" data-available="${available}" ${!approved||!active?"disabled title=\"Aprove e ative o cadastro antes de disponibilizar\"":""}>${available?"Tornar indisponível":"Disponibilizar"}</button>
        <button class="btn btn-sm ${active?"btn-outline-danger":"btn-outline-success"}" data-action="admin-driver-active" data-id="${Number(driver.id)}" data-active="${active}">${active?"Desativar":"Ativar"}</button>`,
      })}).join(""), "Nenhum motorista encontrado.")}
    </section>`;
}

async function viewAdminDeliveries() {
  const rows = await api.adminDeliveries();
  const normalized = rows.map((d) => ({
    id: d.id,
    order_id: d.order_id,
    status: d.status,
    driver: d.driver?.name || "Sem motorista",
    delivery_address: d.delivery_address,
    fee: d.delivery_fee,
  }));
  return dataCards("Entregas", normalized, {
    columns: ["id", "order_id", "status", "driver", "delivery_address", "fee"],
  });
}

async function viewAdminOrders() {
  const rows = await api.adminOrders();
  return dataCards("Pedidos", rows, {
    columns: ["id", "code", "status", "payment_status", "total", "created_at"],
    actions: (row) => `
      <button class="btn btn-sm btn-outline-secondary" data-action="order-detail" data-id="${Number(row.id)}">Detalhes</button>
      ${
        row.status !== "cancelled" && row.payment_status === "pending"
          ? `<button class="btn btn-sm btn-outline-primary" data-action="manage-payment" data-id="${Number(row.id)}" data-value="${escapeHtml(row.payment_method)}">Gerenciar pagamento</button>`
          : ""
      }
      ${
        canRefund(row, session.role)
          ? `<button class="btn btn-sm btn-outline-warning" data-action="order-refund" data-id="${Number(row.id)}" data-code="${escapeHtml(String(row.code || row.id))}" data-total="${escapeHtml(String(row.total ?? ""))}" data-refunded="${escapeHtml(String(row.refunded_amount ?? "0"))}" data-method="${escapeHtml(String(row.payment_method || ""))}">Estornar</button>`
          : ""
      }`,
  });
}

async function openOrderDetailModal(id) {
  document.getElementById("sw-order-modal")?.remove();
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="modal fade" id="sw-order-modal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-lg modal-dialog-centered"><div class="modal-content">
        <div class="modal-header"><h2 class="modal-title h5">Detalhe do pedido ${id}</h2>
        <button class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button></div>
        <div class="modal-body" id="sw-order-body">Carregando...</div>
      </div></div></div>`
  );
  const el = document.getElementById("sw-order-modal");
  const modal = new bootstrap.Modal(el);
  modal.show();
  el.addEventListener("hidden.bs.modal", () => el.remove());
  const body = el.querySelector("#sw-order-body");
  try {
    const order = await api.adminOrder(id);
    const items = (order.items || [])
      .map((item) => listCard({
        title: item.item_name || "Item",
        fields: [
          ["Quantidade", escapeHtml(item.quantity ?? "—")],
          ["Preço unitário", escapeHtml(money(item.unit_price))],
          ["Total", escapeHtml(money(item.total_price))],
        ],
      }))
      .join("");
    body.innerHTML = `
      <div class="row g-3 small">
        <div class="col-md-6"><strong>Código:</strong> ${escapeHtml(order.code || "—")}<br>
          <strong>Loja:</strong> ${escapeHtml(order.store_name || "Não informada")}<br>
          <strong>Cliente:</strong> ${escapeHtml(order.customer?.name || "Não informado")}
          ${order.customer?.email ? `(${escapeHtml(order.customer.email)})` : ""}<br>
          <strong>Endereço:</strong> ${escapeHtml(formatAddress(order.address))}</div>
        <div class="col-md-6"><strong>Status do pedido:</strong> ${badge(order.status)}<br>
          <strong>Pagamento:</strong> ${badge(order.payment_status)}
          · ${escapeHtml(paymentMethodLabel(order.payment_method))}<br>
          <strong>Criado em:</strong> ${escapeHtml(shortDate(order.created_at))}</div>
      </div>
      <h3 class="h6 mt-3">Itens</h3>
      ${
        items
          ? cardGrid(items)
          : '<p class="small text-muted">Nenhum item registrado neste pedido.</p>'
      }
      <dl class="row small mt-3 mb-0">
        <dt class="col-8">Subtotal</dt><dd class="col-4 text-end">${money(order.subtotal)}</dd>
        <dt class="col-8">Frete</dt><dd class="col-4 text-end">${money(order.delivery_fee)}</dd>
        <dt class="col-8">Desconto</dt><dd class="col-4 text-end">${money(order.discount_amount)}</dd>
        <dt class="col-8">Total</dt><dd class="col-4 text-end fw-bold">${money(order.total)}</dd>
      </dl>`;
  } catch (error) {
    body.innerHTML = alertBox(
      `Não foi possível carregar o detalhe do pedido: ${error.message}`
    );
  }
}

async function viewAdminMediaAssets() {
  const result = await api.adminMediaAssets({ q: mediaSearchTerm });
  const items = result.items || [];

  const CATEGORIES = [
    ["geral", "Geral"],
    ["servicos", "Serviços"],
    ["eletronicos", "Eletrônicos"],
    ["moda", "Moda"],
    ["alimentacao", "Alimentação"],
    ["esportes", "Esportes"],
    ["lojas", "Lojas"],
    ["banners", "Banners"],
  ];

  return `
    <div class="sw-panel p-3 mb-3">
      <h2 class="h6"><i class="bi bi-images me-2"></i>Biblioteca de mídia</h2>
      <p class="small text-muted">Cadastre uma URL HTTPS uma vez e reutilize a imagem em produtos, serviços e lojas. Os arquivos ficam no serviço de imagens; o Neon guarda os metadados e o endereço.</p>
      <form id="sw-media-form" class="row g-2">
        <div class="col-12 col-md-6"><label class="form-label small">Nome da imagem</label><input name="name" class="form-control" maxlength="160" required placeholder="Ex.: Manutenção de computadores"></div>
        <div class="col-6 col-md-3"><label class="form-label small">Categoria</label><select name="category" class="form-select">${CATEGORIES.map(
          ([value, label]) => `<option value="${value}">${label}</option>`
        ).join("")}</select></div>
        <div class="col-6 col-md-3"><label class="form-label small">Origem/licença</label><input name="license" class="form-control" placeholder="Ex.: Unsplash License"></div>
        <div class="col-12"><label class="form-label small">URL HTTPS da imagem</label><input name="image_url" type="url" pattern="https://.+" class="form-control" required placeholder="https://..."></div>
        <div class="col-12 col-md-6"><label class="form-label small">Tags (separadas por vírgula)</label><input name="tags" class="form-control" placeholder="informática, assistência, técnico"></div>
        <div class="col-12 col-md-6"><label class="form-label small">Texto alternativo</label><input name="alt_text" class="form-control" maxlength="300" placeholder="Descrição acessível da imagem"></div>
        <div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" name="is_default" id="sw-media-default"><label class="form-check-label small" for="sw-media-default">Definir como imagem padrão desta categoria</label></div></div>
        <div class="col-12 d-flex gap-2 align-items-center"><img id="sw-media-preview" alt="Pré-visualização" class="rounded border d-none" style="width:72px;height:72px;object-fit:cover"><button class="btn btn-primary" type="submit"><i class="bi bi-plus-lg me-1"></i>Cadastrar imagem</button><span class="small text-muted">Upload de arquivo será ativado após configurar o provedor de armazenamento.</span></div>
        <div id="sw-media-error" class="col-12 small text-danger" role="alert"></div>
      </form>
    </div>
    <div class="sw-panel p-3 mb-3">
      <form id="sw-media-search-form" class="d-flex gap-2"><input id="sw-media-search" class="form-control" value="${escapeHtml(mediaSearchTerm)}" placeholder="Pesquisar por nome, código ou categoria"><button class="btn btn-outline-primary">Pesquisar</button></form>
      <div class="small text-muted mt-2">${items.length} imagem(ns) ativas</div>
    </div>
    <div class="row g-3">${
      items
        .map((item) => {
          const imgUrl = safeImg(item.image_url);
          return `
      <div class="col-6 col-md-4 col-xl-3"><article class="sw-panel p-2 h-100">
        ${
          imgUrl
            ? `<img src="${imgUrl}" alt="${escapeHtml(
                item.alt_text || item.name
              )}" loading="lazy" class="w-100 rounded" style="aspect-ratio:4/3;object-fit:cover" onerror="this.style.display='none'">`
            : `<div class="sw-thumb-empty" style="aspect-ratio:4/3" role="img" aria-label="Imagem indisponível"><i class="bi bi-image" aria-hidden="true"></i></div>`
        }
        <div class="p-1"><div class="fw-semibold small mt-2">${escapeHtml(
          item.name
        )}</div>
          <div class="small text-muted">${escapeHtml(item.category)} · ${escapeHtml(
            item.slug
          )}</div>
          ${
            item.is_default
              ? '<span class="badge text-bg-success my-1">Padrão</span>'
              : ""
          }
          <form class="media-update-form mt-2" data-asset-id="${item.id}">
            <label class="form-label small mb-1">Atualizar URL central</label>
            <input name="image_url" type="url" pattern="https://.+" class="form-control form-control-sm" required value="${escapeHtml(
              item.image_url
            )}" aria-label="Nova URL da imagem">
            <button class="btn btn-sm btn-outline-primary w-100 mt-1" type="submit">Salvar nova URL</button>
          </form>
          <div class="d-flex flex-wrap gap-1 mt-2">
            <button class="btn btn-sm btn-outline-secondary" data-action="media-copy" data-url="${escapeHtml(
              item.image_url
            )}"><i class="bi bi-clipboard me-1"></i>URL</button>
            ${
              item.is_default
                ? ""
                : `<button class="btn btn-sm btn-outline-primary" data-action="media-default" data-id="${item.id}">Tornar padrão</button>`
            }
            <button class="btn btn-sm btn-outline-danger" data-action="media-archive" data-id="${item.id}">Arquivar</button>
          </div>
          <form class="media-usage-form mt-3 border-top pt-2" data-asset-id="${item.id}">
            <label class="form-label small mb-1">Vincular imagem a um registro</label>
            <div class="d-flex gap-1 mb-1">
              <select name="entity_type" class="form-select form-select-sm" aria-label="Tipo de registro">
                <option value="product">Produto</option><option value="service">Serviço</option><option value="store">Loja</option>
              </select>
              <input name="entity_id" type="number" min="1" class="form-control form-control-sm" required placeholder="ID" aria-label="ID do registro">
            </div>
            <button class="btn btn-sm btn-primary w-100" type="submit">Aplicar imagem</button>
          </form>
        </div>
      </article></div>`;
        })
        .join("") ||
      '<div class="col-12"><div class="alert alert-light border">Nenhuma imagem cadastrada. Adicione a primeira usando uma URL HTTPS.</div></div>'
    }</div>`;
}

function bindMediaLibrary(scope) {
  const form = scope.querySelector("#sw-media-form");
  const previewInput = form?.elements.image_url;

  previewInput?.addEventListener("input", () => {
    const img = scope.querySelector("#sw-media-preview");
    const url = safeImg(previewInput.value);
    if (url) {
      img.src = url;
      img.classList.remove("d-none");
    } else {
      img.removeAttribute("src");
      img.classList.add("d-none");
    }
  });

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const error = scope.querySelector("#sw-media-error");
    const data = new FormData(form);
    submit.disabled = true;
    error.textContent = "";
    try {
      await api.adminCreateMediaAsset({
        name: String(data.get("name") || "").trim(),
        image_url: String(data.get("image_url") || "").trim(),
        category: String(data.get("category") || "geral"),
        license: String(data.get("license") || "").trim() || null,
        tags: String(data.get("tags") || "")
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        alt_text: String(data.get("alt_text") || "").trim() || null,
        is_default: data.get("is_default") === "on",
      });
      toast("Imagem cadastrada na biblioteca.", "success");
      await refreshCurrentView();
    } catch (err) {
      error.textContent = err.message;
      submit.disabled = false;
    }
  });

  scope.querySelectorAll(".media-update-form").forEach((updateForm) => {
    updateForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = updateForm.querySelector('button[type="submit"]');
      const formData = new FormData(updateForm);
      button.disabled = true;
      try {
        await api.adminUpdateMediaAsset(Number(updateForm.dataset.assetId), {
          image_url: String(formData.get("image_url") || "").trim(),
        });
        toast(
          "URL atualizada. Registros vinculados foram sincronizados.",
          "success"
        );
        await refreshCurrentView();
      } catch (error) {
        toast(error.message, "danger");
        button.disabled = false;
      }
    });
  });

  scope.querySelectorAll(".media-usage-form").forEach((linkForm) => {
    linkForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = linkForm.querySelector('button[type="submit"]');
      const formData = new FormData(linkForm);
      button.disabled = true;
      try {
        await api.adminLinkMediaAssetUsage(Number(linkForm.dataset.assetId), {
          entity_type: String(formData.get("entity_type")),
          entity_id: Number(formData.get("entity_id")),
          role: "primary",
        });
        toast(
          "Imagem vinculada. Alterações futuras na biblioteca serão sincronizadas.",
          "success"
        );
        await refreshCurrentView();
      } catch (error) {
        toast(error.message, "danger");
        button.disabled = false;
      }
    });
  });

  scope
    .querySelector("#sw-media-search-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      mediaSearchTerm =
        scope.querySelector("#sw-media-search")?.value?.trim() || "";
      await refreshCurrentView();
    });
}

// ═══════════════════════════════════════════════════════════
// Modais
// ═══════════════════════════════════════════════════════════

function openRefundModal({ id, code, total, refunded, method }) {
  const order = {
    total,
    refunded_amount: refunded,
    payment_method: method,
    payment_status: "paid",
  };
  const balance = refundableAmount(order);
  const reasonRequired = refundReasonRequired(order);
  document.getElementById("sw-refund-modal")?.remove();

  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="modal fade" id="sw-refund-modal" tabindex="-1" aria-hidden="true"><div class="modal-dialog modal-dialog-centered"><div class="modal-content">
    <div class="modal-header"><h2 class="modal-title h5">Estornar pedido ${escapeHtml(code)}</h2><button class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button></div>
    <form class="modal-body" id="sw-refund-form" novalidate>
      <p class="small text-muted">Saldo estornável: <strong>${money(balance)}</strong>${
        Number(refunded) > 0
          ? ` (já estornado: ${money(refunded)})`
          : ""
      }</p>
      <div class="form-check mb-2">
        <input class="form-check-input" type="radio" name="kind" id="sw-refund-total" value="total" checked>
        <label class="form-check-label" for="sw-refund-total">Estorno total do saldo (${money(balance)})</label>
      </div>
      <div class="form-check mb-3">
        <input class="form-check-input" type="radio" name="kind" id="sw-refund-partial" value="partial">
        <label class="form-check-label" for="sw-refund-partial">Estorno parcial</label>
      </div>
      <label class="form-label" for="sw-refund-amount">Valor parcial (R$)</label>
      <input id="sw-refund-amount" name="amount" type="text" inputmode="decimal" autocomplete="off" class="form-control mb-3" placeholder="Ex.: 12,50" disabled>
      <label class="form-label" for="sw-refund-reason">Motivo${reasonRequired ? " (obrigatório em dinheiro/cartão na entrega)" : " (opcional)"}</label>
      <input id="sw-refund-reason" name="reason" class="form-control mb-3" maxlength="255" ${reasonRequired ? "required" : ""}>
      <label class="d-flex gap-2 mb-3"><input type="checkbox" name="confirm" required>Conferi o valor e confirmo o estorno.</label>
      <div data-error class="text-danger mb-2" role="alert"></div>
      <button class="btn btn-warning" type="submit">Confirmar estorno</button>
    </form></div></div></div>`
  );

  const el = document.getElementById("sw-refund-modal");
  const modal = new bootstrap.Modal(el);
  modal.show();
  el.addEventListener("hidden.bs.modal", () => el.remove());

  const amountInput = el.querySelector("#sw-refund-amount");
  attachMoneyMask(amountInput, { max: balance });
  el.querySelectorAll('input[name="kind"]').forEach((radio) =>
    radio.addEventListener("change", () => {
      amountInput.disabled =
        el.querySelector('input[name="kind"]:checked')?.value !== "partial";
      if (!amountInput.disabled) amountInput.focus();
    })
  );

  el.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const errorBox = el.querySelector("[data-error]");
    const button = e.currentTarget.querySelector('button[type="submit"]');
    errorBox.textContent = "";

    const partial = form.get("kind") === "partial";
    const amount = partial ? parseMoneyInput(form.get("amount")) : null;
    const reason = String(form.get("reason") || "").trim();

    if (partial) {
      const amountError = refundAmountError(amount, order);
      if (amountError) {
        errorBox.textContent = amountError;
        amountInput.focus();
        return;
      }
    }
    if (reasonRequired && !reason) {
      errorBox.textContent =
        "Estorno em dinheiro/cartão na entrega exige motivo.";
      el.querySelector("#sw-refund-reason").focus();
      return;
    }
    if (!form.get("confirm")) {
      errorBox.textContent = "Marque a confirmação para estornar.";
      return;
    }

    button.disabled = true;
    try {
      await api.adminRefundOrder(id, {
        amount: partial ? amount : undefined,
        reason: reason || undefined,
      });
      modal.hide();
      toast("Estorno registrado.", "success");
      await refreshCurrentView();
    } catch (error) {
      // Mensagem do backend já é pt-BR e sem detalhe do gateway;
      // saldo atualizado, quando vier, ajuda a corrigir o valor.
      const refundable = error?.data?.refundable_amount;
      errorBox.textContent =
        (error?.message || "Não foi possível estornar.") +
        (refundable != null
          ? ` Saldo estornável atual: ${money(refundable)}.`
          : "");
      button.disabled = false;
    }
  });
}


function openPaymentModal(id, method) {
  document.getElementById("sw-payment-modal")?.remove();
  const offline = ["cash", "card_on_delivery"].includes(method);

  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="modal fade" id="sw-payment-modal" tabindex="-1" aria-hidden="true"><div class="modal-dialog modal-dialog-centered"><div class="modal-content">
    <div class="modal-header"><h2 class="modal-title h5">Pagamento do pedido ${id}</h2><button class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button></div>
    <form class="modal-body" id="sw-payment-form">
      <label class="form-label">Operação</label><select name="operation" class="form-select mb-3">
      ${
        offline
          ? '<option value="offline">Confirmar recebimento na entrega</option>'
          : '<option value="reconcile">Conciliar cobrança existente</option><option value="cancel">Cancelar cobrança pendente no gateway</option>'
      }</select>
      <label class="form-label">${
        offline
          ? "Referência do comprovante/recebimento"
          : "ID externo da cobrança (pay_..., para conciliação)"
      }</label>
      <input name="reference" class="form-control mb-3" maxlength="255" ${
        offline ? "required" : ""
      }>
      <label class="d-flex gap-2 mb-3"><input type="checkbox" required>Conferi os dados e confirmo esta operação.</label>
      <p class="small text-muted">Liquidação interna não comprova transferência bancária.</p>
      <div data-error class="text-danger mb-2" role="alert"></div><button class="btn btn-primary" type="submit">Executar</button>
    </form></div></div></div>`
  );

  const el = document.getElementById("sw-payment-modal");
  const modal = new bootstrap.Modal(el);
  modal.show();
  el.addEventListener("hidden.bs.modal", () => el.remove());
  el.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = e.currentTarget.querySelector("button");
    button.disabled = true;
    const form = new FormData(e.currentTarget);
    try {
      if (form.get("operation") === "offline")
        await api.adminConfirmOfflinePayment(id, form.get("reference"));
      else if (form.get("operation") === "cancel")
        await api.adminCancelPayment(id);
      else await api.adminReconcilePayment(id, form.get("reference"));
      modal.hide();
      toast("Operação concluída", "success");
      await refreshCurrentView();
    } catch (error) {
      el.querySelector("[data-error]").textContent = error.message;
      button.disabled = false;
    }
  });
}

async function openProductModal() {
  let categories = [];
  let stores = [];

  try {
    const [cats, dashboard] = await Promise.all([
      api.categories(),
      api.merchantDashboard(),
    ]);
    categories = cats;
    stores = dashboard.stores || [];
  } catch (error) {
    toast(error.message, "danger");
    return;
  }

  if (!stores.length) {
    toast("Nenhuma loja disponível para cadastrar produtos.", "warning");
    return;
  }

  document.getElementById("sw-product-modal")?.remove();

  const storeSelector =
    stores.length > 1
      ? `<div class="col-12">
           <label class="form-label small">Loja</label>
           <select name="store_id" class="form-select" required>
             ${stores
               .map(
                 (s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`
               )
               .join("")}
           </select>
         </div>`
      : `<input type="hidden" name="store_id" value="${stores[0].id}">`;

  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="modal fade" id="sw-product-modal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-lg modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">Novo produto</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
          </div>
          <form id="sw-product-form" class="modal-body row g-2">
            ${storeSelector}
            <div class="col-12">
              <label class="form-label small">Nome</label>
              <input name="name" class="form-control" required maxlength="160">
            </div>
            <div class="col-6">
              <label class="form-label small">Categoria</label>
              <select name="category_id" class="form-select" required>
                <option value="">Selecione…</option>
                ${categories
                  .map(
                    (c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="col-3">
              <label class="form-label small">Preço (R$)</label>
              <input name="price" type="text" inputmode="decimal" class="form-control" required autocomplete="off" placeholder="0,00">
            </div>
            <div class="col-3">
              <label class="form-label small">SKU</label>
              <input name="sku" class="form-control" maxlength="80">
            </div>
            <div class="col-4">
              <label class="form-label small">Estoque inicial</label>
              <input name="stock" type="number" min="0" value="0" class="form-control" required>
            </div>
            <div class="col-4">
              <label class="form-label small">Estoque mínimo</label>
              <input name="minimum_stock" type="number" min="0" value="5" class="form-control">
            </div>
            <div class="col-4">
              <label class="form-label small">Imagem (URL)</label>
              <input name="image_url" type="url" class="form-control">
            </div>
            <div class="col-12">
              <label class="form-label small">Descrição</label>
              <textarea name="description" class="form-control" rows="2"></textarea>
            </div>
            <div class="col-12">
              <div id="sw-product-error" class="text-danger small" role="alert"></div>
            </div>
            <div class="col-12 d-flex justify-content-end gap-2">
              <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
              <button type="submit" class="btn btn-primary">Salvar produto</button>
            </div>
          </form>
        </div>
      </div>
    </div>`
  );

  const modalEl = document.getElementById("sw-product-modal");
  const modal = new bootstrap.Modal(modalEl);
  modal.show();

  modalEl.addEventListener("hidden.bs.modal", () => modalEl.remove());

  const form = document.getElementById("sw-product-form");
  const errorBox = document.getElementById("sw-product-error");
  const submitBtn = form.querySelector('button[type="submit"]');

  // input type="text" + inputmode="decimal" → a máscara funciona.
  // Com type="number", o browser descarta a vírgula e "12,50" vira 1250.
  attachMoneyMask(form.querySelector('input[name="price"]'));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.textContent = "";
    submitBtn.disabled = true;
    const original = submitBtn.innerHTML;
    submitBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>Salvando…`;

    const f = new FormData(form);
    const storeId = Number(f.get("store_id"));
    // attachMoneyMask normaliza vírgula → ponto no blur.
    const rawPrice = String(f.get("price") || "").replace(",", ".");
    const payload = {
      name: (f.get("name") || "").trim(),
      category_id: Number(f.get("category_id")),
      price: Number(rawPrice),
      stock: Number(f.get("stock") || 0),
      minimum_stock: Number(f.get("minimum_stock") || 5),
      sku: (f.get("sku") || "").trim() || null,
      image_url: (f.get("image_url") || "").trim() || null,
      description: (f.get("description") || "").trim() || null,
    };

    try {
      await api.merchantCreateProduct(storeId, payload);
      modal.hide();
      toast("Produto criado", "success");
      await refreshCurrentView();
    } catch (error) {
      errorBox.textContent = error.message;
      submitBtn.disabled = false;
      submitBtn.innerHTML = original;
    }
  });
}

async function openAdjustmentModal(productId, productName, currentStock) {
  document.getElementById("sw-adjust-modal")?.remove();

  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="modal fade" id="sw-adjust-modal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">Ajustar estoque</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
          </div>
          <form id="sw-adjust-form" class="modal-body row g-2">
            <div class="col-12">
              <div class="fw-semibold">${escapeHtml(productName)}</div>
              <div class="text-muted small">Estoque atual: <strong>${currentStock}</strong></div>
            </div>
            <div class="col-12">
              <label class="form-label small">Motivo do movimento</label>
              <select name="type" class="form-select" required>
                ${MOVEMENT_TYPES.map(
                  (t) => `<option value="${t.value}">${t.label}</option>`
                ).join("")}
              </select>
            </div>
            <div class="col-6">
              <label class="form-label small">Quantidade</label>
              <input name="quantity" type="number" min="1" value="1" class="form-control" required>
            </div>
            <div class="col-6 d-flex align-items-end">
              <div class="small text-muted">
                Novo estoque: <strong id="sw-adjust-preview">${currentStock}</strong>
              </div>
            </div>
            <div class="col-12">
              <label class="form-label small">
                Observação <span class="text-danger" id="sw-adjust-req" hidden>*</span>
              </label>
              <input name="reason" class="form-control" placeholder="Opcional">
            </div>
            <div class="col-12">
              <div id="sw-adjust-error" class="text-danger small" role="alert"></div>
            </div>
            <div class="col-12 d-flex justify-content-end gap-2">
              <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
              <button type="submit" class="btn btn-primary">Aplicar</button>
            </div>
          </form>
        </div>
      </div>
    </div>`
  );

  const modalEl = document.getElementById("sw-adjust-modal");
  const modal = new bootstrap.Modal(modalEl);
  modal.show();
  modalEl.addEventListener("hidden.bs.modal", () => modalEl.remove());

  const form = document.getElementById("sw-adjust-form");
  const typeSel = form.elements.type;
  const qtyEl = form.elements.quantity;
  const reasonEl = form.elements.reason;
  const preview = document.getElementById("sw-adjust-preview");
  const reqMark = document.getElementById("sw-adjust-req");
  const errorBox = document.getElementById("sw-adjust-error");
  const submitBtn = form.querySelector('button[type="submit"]');

  function refreshPreview() {
    const q = Number(qtyEl.value) || 0;
    const signed = ENTRY_TYPES.has(typeSel.value) ? q : -q;
    preview.textContent = currentStock + signed;
    const needsReason = REASON_REQUIRED.has(typeSel.value);
    reasonEl.required = needsReason;
    reasonEl.placeholder = needsReason ? "Obrigatório" : "Opcional";
    reqMark.hidden = !needsReason;
  }

  typeSel.addEventListener("change", refreshPreview);
  qtyEl.addEventListener("input", refreshPreview);
  refreshPreview();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.textContent = "";
    submitBtn.disabled = true;
    const original = submitBtn.innerHTML;
    submitBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>Aplicando…`;

    try {
      await api.merchantCreateMovement(productId, {
        type: typeSel.value,
        quantity: Number(qtyEl.value),
        reason: reasonEl.value.trim() || null,
      });
      modal.hide();
      toast("Estoque atualizado", "success");
      await refreshCurrentView();
    } catch (error) {
      errorBox.textContent = error.message;
      submitBtn.disabled = false;
      submitBtn.innerHTML = original;
    }
  });
}

// ═══════════════════════════════════════════════════════════
// Routing
// ═══════════════════════════════════════════════════════════

const VIEWS = {
  customer: {
    orders: viewCustomerOrders,
    appointments: viewCustomerAppointments,
  },
  merchant: {
    overview: viewMerchantOverview,
    alerts: viewMerchantAlerts,
    products: viewMerchantProducts,
    inventory: viewMerchantInventory,
    movements: viewMerchantMovements,
    appointments: viewMerchantAppointments,
  },
  provider: {
    overview: viewProviderOverview,
    services: viewProviderServices,
    appointments: viewProviderAppointments,
    profile: viewProviderProfile,
  },
  driver: {
    overview: viewDriverOverview,
    history: viewDriverHistory,
  },
  admin: {
    overview: viewAdminOverview,
    finance: viewAdminFinance,
    transactions: viewAdminTransactions,
    users: viewAdminUsers,
    stores: viewAdminStores,
    drivers: viewAdminDrivers,
    deliveries: viewAdminDeliveries,
    orders: viewAdminOrders,
    media: viewAdminMediaAssets,
  },
};

// Declarado antes de qualquer view rodar. Antes vivia ~800 linhas
// abaixo, criando TDZ se algum dia load() fosse movido para cima.
let currentView = "";
let mediaSearchTerm = "";
const adminFinanceState = { period: "30d", dateFrom: "", dateTo: "" };
const adminUserState = { query: "", role: "", active: "" };
const adminDriverState = { query: "", status: "" };
const adminStoreState = { query: "", status: "" };
const adminTxState = { page: 0, pageSize: 50, status: "", type: "", orderId: "" };

async function renderCurrentView() {
  const role = session.role;
  const views = VIEWS[role] || {};
  const fn = views[currentView];
  const body = document.getElementById("sw-body");
  if (!body) return;

  // aria-live no próprio #sw-body: ao trocar de aba, o SR anuncia
  // o conteúdo novo. aria-busy=true durante o fetch evita anúncio
  // prematuro do placeholder "Carregando...".
  body.setAttribute("aria-busy", "true");
  body.textContent = "Carregando...";

  let html;
  try {
    html = fn ? await fn() : "";
  } catch (error) {
    body.textContent = "";
    body.innerHTML = alertBox(error.message);
    body.setAttribute("aria-busy", "false");
    toast(error.message, "danger");
    return;
  }

  body.innerHTML = html || alertBox("Sem dados para exibir ainda.", "light");
  body.setAttribute("aria-busy", "false");

  bindActionButtons(body);
  bindCustomActions(body);
  bindMediaLibrary(body);
  bindAdminTransactions(body);
  bindAdminFinance(body);
  bindAdminUsers(body);
  bindAdminDrivers(body);
  bindAdminStores(body);

  body.querySelector("#sw-provider-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api.providerUpdateProfile({
        headline: f.get("headline") || null,
        bio: f.get("bio") || null,
        city: f.get("city") || null,
        state: f.get("state") || null,
        years_experience: f.get("years_experience")
          ? Number(f.get("years_experience"))
          : null,
        service_radius_km: f.get("service_radius_km")
          ? Number(f.get("service_radius_km"))
          : null,
        is_available: f.get("is_available") === "on",
        offers_remote: f.get("offers_remote") === "on",
        offers_in_person: f.get("offers_in_person") === "on",
      });
      toast("Perfil atualizado", "success");
    } catch (error) {
      toast(error.message, "danger");
    }
  });
}

function refreshCurrentView() {
  return renderCurrentView();
}

function renderShell() {
  const user = session.user;
  const role = user.role;
  const tabs = NAV[role] || [];
  if (!currentView) currentView = tabs[0]?.id || "";

  host.innerHTML = `
    <div class="sw-panel p-4 mb-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
      <div>
        <h1 class="h5 mb-1">Olá, ${escapeHtml(user.name)}</h1>
        <span class="badge text-bg-dark">${escapeHtml(
          ROLE_LABEL[role] || role
        )}</span>
      </div>
      <button class="btn btn-sm btn-outline-secondary" id="sw-refresh">
        <i class="bi bi-arrow-clockwise me-1" aria-hidden="true"></i>Atualizar
      </button>
    </div>
    <ul class="nav nav-pills mb-3 gap-1 flex-wrap" id="sw-tabs" role="tablist">
      ${tabs
        .map(
          (t) =>
            `<li class="nav-item" role="presentation">
              <button class="nav-link ${
                t.id === currentView ? "active" : ""
              }" data-view="${t.id}" role="tab" aria-selected="${
                t.id === currentView
              }">${escapeHtml(t.label)}</button>
            </li>`
        )
        .join("")}
    </ul>
    <div id="sw-body" class="text-muted" aria-live="polite" aria-busy="false">Carregando dados...</div>`;

  host.querySelectorAll("[data-view]").forEach((btn) =>
    btn.addEventListener("click", () => {
      currentView = btn.dataset.view;
      host.querySelectorAll("[data-view]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      renderCurrentView();
    })
  );

  document
    .getElementById("sw-refresh")
    ?.addEventListener("click", renderCurrentView);

  renderCurrentView();
}

function load() {
  const user = session.user;
  if (!user) {
    host.innerHTML = `<div class="sw-panel p-4">${alertBox(
      "Entre para ver seu painel.",
      "info"
    )}
      <a class="btn btn-primary" href="./entrar.html">Entrar</a></div>`;
    return;
  }
  renderShell();
}

load();