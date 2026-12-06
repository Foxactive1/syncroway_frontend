/* ═══════════════════════════════════════════════════════════════
   SyncroWay — pagamento.js
   Checkout individual PIX / cartão online via Asaas.

   ── Alinhamento com payment_routes (backend) ────────────────────
   • POST /payments/orders/<id> aceita SOMENTE "pix" e
     "card_online". Boleto e checkout consolidado NÃO existem
     no backend fornecido e foram removidos do frontend.
   • _apply_asaas_state_to_order produz estes pay.state:
         pending | paid | refunded | cancelled | expired
         partial_refund_review | chargeback_review | under_review
         unknown:<estado_asaas>
   • OVERDUE  → "expired"   (não "overdue")
   • PENDING  → order.payment_status continua PENDING; UI deve
     manter QR/link visível para pagamento tardio.
   ───────────────────────────────────────────────────────────────

   Segurança:
   - Nenhum dado de cartão é capturado pelo frontend.
   - CPF/CNPJ validado antes do envio.
   - Confirmação financeira depende do backend/webhook.
   ═══════════════════════════════════════════════════════════════ */

import { api, session } from "./api.js";
import {
  renderHeader,
  renderFooter,
  escapeHtml,
  money,
  toast,
  alertBox,
} from "./ui.js";

renderHeader();
renderFooter();

const host = document.getElementById("sw-payments");

const params = new URLSearchParams(location.search);

const ids = [
  ...new Set(
    (params.get("ids") || "")
      .split(",")
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0)
  ),
].slice(0, 20);

const CONFIG = Object.freeze({
  POLL_INITIAL: 15000,
  POLL_MAX: 60000,
  POLL_MAX_FAILURES: 5,
  MAX_ORDERS: 20,
});

/* ── Conjuntos alinhados ao backend ──────────────────────────── */

// Order.payment_status terminais (PaymentStatus enum do backend)
const TERMINAL_ORDER_PAYMENT_STATES = new Set([
  "paid",
  "cancelled",
  "refunded",
  "failed",
]);

// Métodos com cobrança online suportados por POST /payments/orders/<id>
const ONLINE_METHODS = new Set(["pix", "card_online"]);

// pay.state em que faz sentido exibir QR/invoice
const PAY_STATES_PAYABLE = new Set(["pending", "expired"]);

// pay.state que exigem ação do suporte (não gerar outra cobrança)
const PAY_STATES_RECONCILE = new Set([
  "partial_refund_review",
  "chargeback_review",
  "under_review",
]);

const PAYMENT_LABEL = {
  pending: "Pendente",
  paid: "Pago",
  cancelled: "Cancelado",
  refunded: "Reembolsado",
  failed: "Falhou",
};

const GATEWAY_LABEL = {
  pending: "Aguardando pagamento",
  expired: "Cobrança vencida",
  paid: "Paga",
  cancelled: "Cancelada",
  refunded: "Reembolsada",
  partial_refund_review: "Reembolso parcial em conciliação",
  chargeback_review: "Contestação em conciliação",
  under_review: "Em análise pelo gateway",
};

function isReconciliationState(state) {
  if (!state) return false;
  if (PAY_STATES_RECONCILE.has(state)) return true;
  return state.startsWith("unknown:");
}

function gatewayLabel(state) {
  if (!state) return "—";
  return GATEWAY_LABEL[state] || escapeHtml(state);
}

/* ── Estado do módulo ────────────────────────────────────────── */

let loading = false;
let pollTimer = null;
let pollFailures = 0;
let pollInterval = CONFIG.POLL_INITIAL;

const lastKnownPaymentStatus = new Map();
const submittingOrders = new Set();

/* ═══════════════════════════════════════════════════════════════
   UTILITÁRIOS
   ═══════════════════════════════════════════════════════════════ */

function announce(message) {
  const element = document.getElementById("sw-payment-status");
  if (element) element.textContent = message;
}

function normalizeCpfCnpj(value) {
  return String(value || "").replace(/\D/g, "");
}

function calculateDigit(base, weights) {
  const sum = [...base].reduce(
    (total, digit, index) => total + Number(digit) * weights[index],
    0
  );
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

function isValidCpfCnpj(value) {
  const digits = normalizeCpfCnpj(value);
  if (/^(\d)\1+$/.test(digits)) return false;

  if (digits.length === 11) {
    const first = calculateDigit(
      digits.slice(0, 9),
      [10, 9, 8, 7, 6, 5, 4, 3, 2]
    );
    const second = calculateDigit(
      digits.slice(0, 10),
      [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]
    );
    return first === Number(digits[9]) && second === Number(digits[10]);
  }

  if (digits.length === 14) {
    const first = calculateDigit(
      digits.slice(0, 12),
      [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    );
    const second = calculateDigit(
      digits.slice(0, 13),
      [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    );
    return first === Number(digits[12]) && second === Number(digits[13]);
  }

  return false;
}

function safeError(error, fallback) {
  return error?.message || fallback;
}

function setButtonLoading(button, message) {
  if (!button) return;
  button.dataset.originalText = button.textContent;
  button.disabled = true;
  button.textContent = message;
}

function restoreButton(button) {
  if (!button) return;
  button.disabled = false;
  button.textContent = button.dataset.originalText || "Tentar novamente";
}

function validateDocument(form) {
  const input = form.querySelector('input[name="cpf"]');
  const digits = normalizeCpfCnpj(new FormData(form).get("cpf"));

  if (!isValidCpfCnpj(digits)) {
    input?.setCustomValidity("Informe um CPF ou CNPJ válido.");
    form.reportValidity();
    input?.focus();
    return null;
  }

  input?.setCustomValidity("");
  return digits;
}

/* ═══════════════════════════════════════════════════════════════
   LINK DE PAGAMENTO (Asaas seguro)
   ═══════════════════════════════════════════════════════════════ */

function invoiceLink(value, method) {
  try {
    const url = new URL(value);
    const allowedDomains = ["asaas.com", "asaas.com.br"];
    const allowed =
      url.protocol === "https:" &&
      allowedDomains.some(
        (d) => url.hostname === d || url.hostname.endsWith("." + d)
      );
    if (!allowed) return null;

    const label =
      method === "card_online"
        ? "Pagar com cartão no ambiente seguro Asaas"
        : "Abrir cobrança segura";

    const link = document.createElement("a");
    link.className = "btn btn-primary";
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = label;
    return link;
  } catch {
    return null;
  }
}

/* ═══════════════════════════════════════════════════════════════
   PIX — COPIAR CÓDIGO
   ═══════════════════════════════════════════════════════════════ */

async function copyText(value, button) {
  if (!value || !button) return;
  const original = button.textContent;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const field = button
        .closest("[data-pix-box]")
        ?.querySelector("textarea");
      if (!field) throw new Error("Campo Pix indisponível.");
      field.focus();
      field.select();
      if (!document.execCommand("copy")) {
        throw new Error("Não foi possível copiar.");
      }
    }
    button.textContent = "Copiado!";
    window.setTimeout(() => {
      button.textContent = original;
    }, 1800);
  } catch {
    toast(
      "Não foi possível copiar automaticamente. Selecione o código Pix.",
      "warning"
    );
  }
}

/* ═══════════════════════════════════════════════════════════════
   PIX — RENDERIZAÇÃO DO QR CODE
   ═══════════════════════════════════════════════════════════════ */

function renderPixContent(target, qr, suffix) {
  if (!target) return;
  target.replaceChildren();

  const payload = qr?.payload || qr?.br_code || qr?.emv || "";

  const rawImage = String(qr?.encodedImage || qr?.encoded_image || "").trim();
  const dataUriMatch = rawImage.match(
    /^data:image\/(png|jpeg|jpg);base64,/i
  );
  const mime = dataUriMatch
    ? dataUriMatch[1].toLowerCase() === "png"
      ? "image/png"
      : "image/jpeg"
    : "image/png";

  const cleanBase64 = rawImage
    .replace(/^data:image\/(?:png|jpeg|jpg);base64,/i, "")
    .replace(/\s+/g, "");

  const validImage =
    cleanBase64.length > 0 &&
    cleanBase64.length < 2_000_000 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64);

  const box = document.createElement("div");
  box.className = "sw-pix-payment mt-3 p-3 rounded border";
  box.dataset.pixBox = "true";

  const heading = document.createElement("h3");
  heading.className = "h6";
  heading.textContent = "Pague com Pix";
  box.append(heading);

  if (validImage) {
    const image = document.createElement("img");
    image.src = `data:${mime};base64,${cleanBase64}`;
    image.alt = "QR Code Pix para pagamento";
    image.width = 240;
    image.height = 240;
    image.className = "d-block mx-auto mb-3";
    image.loading = "eager";
    image.decoding = "async";
    box.append(image);
  } else if (payload) {
    const note = document.createElement("p");
    note.className = "small text-muted";
    note.textContent =
      "QR Code visual indisponível. Utilize o código Pix copia e cola.";
    box.append(note);
  }

  if (payload) {
    const label = document.createElement("label");
    label.className = "form-label small fw-semibold";
    label.htmlFor = `pix-copy-${suffix}`;
    label.textContent = "Pix copia e cola";

    const field = document.createElement("textarea");
    field.id = label.htmlFor;
    field.className = "form-control mb-2";
    field.readOnly = true;
    field.rows = 3;
    field.value = payload;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-outline-primary";
    button.textContent = "Copiar código Pix";
    button.addEventListener("click", () => copyText(payload, button));

    box.append(label, field, button);
  } else if (!validImage) {
    const empty = document.createElement("p");
    empty.className = "small text-warning";
    empty.textContent =
      "QR Code ainda não disponível. Atualize o pagamento.";
    box.append(empty);
  }

  const expiry = qr?.expirationDate || qr?.expiration_date;
  if (expiry) {
    const date = new Date(expiry);
    if (!Number.isNaN(date.getTime())) {
      const info = document.createElement("p");
      info.className = "small text-muted mt-2 mb-0";
      info.textContent = `Validade: ${date.toLocaleString("pt-BR")}`;
      box.append(info);
    }
  }

  target.append(box);
}

/* ═══════════════════════════════════════════════════════════════
   PEDIDO INDIVIDUAL
   ═══════════════════════════════════════════════════════════════ */

async function renderOrder(id) {
  const order = await api.order(id);

  const online = ONLINE_METHODS.has(order.payment_method);

  let pay = null;
  if (online) {
    try {
      pay = await api.payment(id);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  const paid = order.payment_status === "paid";
  const cancelled = order.status === "cancelled";

  const showCpfForm = online && !pay && !paid && !cancelled;
  const payable = pay && PAY_STATES_PAYABLE.has(pay.state) && !paid && !cancelled;
  const needsReconcile = pay && isReconciliationState(pay.state) && !paid && !cancelled;

  const panel = document.createElement("section");
  panel.className = "sw-panel p-3 mb-3";
  panel.dataset.orderId = String(order.id);

  const heading = document.createElement("h2");
  heading.className = "h5";
  heading.textContent = `Pedido ${order.code} — ${money(order.total)}`;

  const description = document.createElement("p");
  description.className = "mb-2";
  description.textContent =
    `Status: ${order.status} · Pagamento: ${
      PAYMENT_LABEL[order.payment_status] || order.payment_status || "—"
    }`;

  panel.append(heading, description);

  const addAlert = (message, type) => {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = alertBox(message, type);
    panel.append(wrapper);
  };

  if (paid) addAlert("Pagamento confirmado.", "success");
  if (cancelled) addAlert("Pedido cancelado.", "warning");

  if (!online && !cancelled && !paid) {
    addAlert("Pagamento será recebido na entrega.", "info");
  }

  if (pay) {
    const status = document.createElement("p");
    status.className = "mb-2";
    status.textContent = `Cobrança: ${gatewayLabel(pay.state)}`;
    panel.append(status);
  }

  if (payable) {
    const link = invoiceLink(pay.invoice_url, order.payment_method);
    if (link) panel.append(link);
  }

  if (needsReconcile) {
    addAlert(
      "Cobrança exige conciliação pelo suporte. Não gere outro pagamento.",
      "warning"
    );
  }

  if (showCpfForm) {
    const form = document.createElement("form");
    form.className = "mt-3";
    form.dataset.pay = "";

    const label = document.createElement("label");
    label.className = "form-label";
    label.htmlFor = `sw-cpf-${order.id}`;
    label.textContent = "CPF/CNPJ do pagador";

    const input = document.createElement("input");
    input.id = label.htmlFor;
    input.className = "form-control mb-2";
    input.name = "cpf";
    input.inputMode = "numeric";
    input.autocomplete = "off";
    input.required = true;
    input.maxLength = 18;
    input.placeholder = "Informe CPF ou CNPJ";

    const button = document.createElement("button");
    button.type = "submit";
    button.className = "btn btn-primary";
    button.textContent =
      order.payment_method === "card_online"
        ? "Gerar link para pagar com cartão"
        : "Gerar cobrança Pix";

    form.append(label, input, button);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submittingOrders.has(order.id)) return;

      const cpfDigits = validateDocument(form);
      if (!cpfDigits) return;

      submittingOrders.add(order.id);
      setButtonLoading(button, "Gerando cobrança...");

      try {
        await api.createPayment(order.id, cpfDigits);
        await load();
      } catch (error) {
        toast(
          safeError(error, "Não foi possível gerar a cobrança."),
          "danger"
        );
        restoreButton(button);
      } finally {
        submittingOrders.delete(order.id);
      }
    });

    panel.append(form);
  }

  if (order.payment_method === "card_online") {
    const note = document.createElement("p");
    note.className = "small text-muted mt-2";
    note.textContent =
      "Os dados do cartão serão informados exclusivamente na página segura do Asaas. Nenhum dado de cartão é capturado ou armazenado nesta loja.";
    panel.append(note);
  }

  const qrHost = document.createElement("div");
  qrHost.className = "mt-3";
  qrHost.dataset.qr = "";
  panel.append(qrHost);

  if (payable && pay.billing_type === "PIX") {
    try {
      const qr = await api.pix(order.id);
      renderPixContent(qrHost, qr, `order-${order.id}`);
    } catch (error) {
      qrHost.textContent = safeError(
        error,
        "Não foi possível carregar o QR Code Pix."
      );
    }
  }

  const actions = document.createElement("div");
  actions.className = "d-flex gap-2 mt-3 flex-wrap";

  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "btn btn-outline-primary";
  refresh.textContent = "Atualizar status";
  refresh.addEventListener("click", () => load());
  actions.append(refresh);

  const canCancel =
    !paid &&
    !cancelled &&
    (!pay || pay.state === "cancelled");

  if (canCancel) {
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-outline-danger";
    cancel.textContent = "Cancelar pedido";

    cancel.addEventListener("click", async () => {
      if (
        !window.confirm("Cancelar este pedido? A ação não pode ser desfeita.")
      ) return;

      cancel.disabled = true;
      try {
        await api.cancelOrder(order.id);
        await load();
      } catch (error) {
        toast(
          safeError(error, "Não foi possível cancelar o pedido."),
          "danger"
        );
        cancel.disabled = false;
      }
    });

    actions.append(cancel);
  }

  panel.append(actions);

  return {
    panel,
    live: !TERMINAL_ORDER_PAYMENT_STATES.has(order.payment_status),
    order,
  };
}

/* ═══════════════════════════════════════════════════════════════
   POLLING — ATUALIZAÇÃO AUTOMÁTICA
   ═══════════════════════════════════════════════════════════════ */

function stopPolling() {
  if (pollTimer) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function schedulePolling() {
  stopPolling();
  if (document.hidden) return;
  if (pollFailures >= CONFIG.POLL_MAX_FAILURES) return;

  pollTimer = window.setTimeout(async () => {
    if (
      document.hidden ||
      document.querySelector("[data-pay] input:focus")
    ) {
      schedulePolling();
      return;
    }
    await load();
  }, pollInterval);
}

function resetPolling() {
  pollFailures = 0;
  pollInterval = CONFIG.POLL_INITIAL;
  schedulePolling();
}

function increasePollingDelay() {
  pollFailures++;
  pollInterval = Math.min(pollInterval * 2, CONFIG.POLL_MAX);

  if (pollFailures >= CONFIG.POLL_MAX_FAILURES) {
    stopPolling();
    toast(
      "Não foi possível atualizar automaticamente. Utilize o botão Atualizar status.",
      "warning"
    );
    return;
  }
  schedulePolling();
}

/* ═══════════════════════════════════════════════════════════════
   ERRO DE CARREGAMENTO
   ═══════════════════════════════════════════════════════════════ */

function renderLoadError(message) {
  if (!host) return;

  host.innerHTML = `
    <div class="sw-panel p-4">
      ${alertBox(
        message || "Não foi possível carregar os pagamentos.",
        "danger"
      )}
      <button
        class="btn btn-outline-primary mt-2"
        type="button"
        data-retry-load
      >
        Tentar novamente
      </button>
    </div>
  `;

  host.querySelector("[data-retry-load]")?.addEventListener("click", () => {
    pollFailures = 0;
    pollInterval = CONFIG.POLL_INITIAL;
    load();
  });
}

/* ═══════════════════════════════════════════════════════════════
   CARREGAMENTO PRINCIPAL
   ═══════════════════════════════════════════════════════════════ */

async function load() {
  if (loading || !host) return;

  if (session.role !== "customer") {
    host.innerHTML = `
      <div class="sw-panel p-4">
        ${alertBox(
          "Entre como cliente para acessar seus pedidos.",
          "info"
        )}
        <a class="btn btn-primary mt-2" href="./entrar.html">Entrar</a>
      </div>
    `;
    stopPolling();
    return;
  }

  if (!ids.length || ids.length > CONFIG.MAX_ORDERS) {
    host.innerHTML = `
      <div class="sw-panel p-4">
        ${alertBox("Selecione pedidos válidos no painel.", "info")}
      </div>
    `;
    stopPolling();
    return;
  }

  loading = true;
  host.setAttribute("aria-busy", "true");

  try {
    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          return await renderOrder(id);
        } catch (error) {
          const element = document.createElement("div");
          element.innerHTML = alertBox(
            safeError(error, "Erro ao carregar pedido."),
            "danger"
          );
          return { panel: element, live: true, order: null };
        }
      })
    );

    let changed = false;
    results.forEach(({ order }) => {
      if (!order) return;
      const previous = lastKnownPaymentStatus.get(order.id);
      if (previous !== undefined && previous !== order.payment_status) {
        changed = true;
      }
      lastKnownPaymentStatus.set(order.id, order.payment_status);
    });

    const panels = results.map((r) => r.panel).filter(Boolean);
    host.replaceChildren(...panels);

    if (changed) announce("Status de pagamento atualizado.");

    const anyLive = results.some((item) => item.live);
    if (!anyLive) stopPolling();
    else resetPolling();
  } catch (error) {
    increasePollingDelay();
    if (host.childElementCount === 0) {
      renderLoadError(safeError(error, "Erro ao carregar pagamentos."));
    } else {
      toast(safeError(error, "Erro ao atualizar pagamentos."), "danger");
    }
  } finally {
    loading = false;
    host.setAttribute("aria-busy", "false");
  }
}

/* ═══════════════════════════════════════════════════════════════
   EVENTOS DE PÁGINA
   ═══════════════════════════════════════════════════════════════ */

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopPolling();
  } else if (!loading) {
    load();
  }
});

window.addEventListener("pagehide", stopPolling);

load();
