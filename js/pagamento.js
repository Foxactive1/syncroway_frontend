/* ═══════════════════════════════════════════════════════════════
   SyncroWay — pagamento.js  (fluxo por pedido)
   Pix e cartão online via Asaas, uma cobrança por pedido.

   Compatível com o backend que expõe:
     GET  /payments/orders/:id          POST /payments/orders/:id
     GET  /payments/orders/:id/pix      POST /payments/orders/:id/refresh (opcional)

   Segurança:
   - Nenhum dado de cartão passa pelo frontend.
   - CPF/CNPJ validado antes do envio e mantido só em memória.
   - Confirmação financeira depende do backend/webhook.

   Correções desta versão:
   • load() concorrente é enfileirado (antes era descartado e o
     formulário "voltava" após criar a cobrança)
   • QR com retry (Asaas pode levar segundos) e cache por pedido
   • Campos do QR tolerantes a variações de nome
   • Imagem do QR com fallback para copia e cola
   • CPF inválido não trava mais o formulário (setCustomValidity)
   • Polling não recria a tela durante digitação nem envio
   • Erro real do backend aparece no formulário (422/409/502)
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
  QR_RETRIES: 4,
});

const TERMINAL_PAYMENT_STATES = new Set(["paid", "cancelled", "refunded", "failed"]);

const RECONCILIATION_STATES = new Set([
  "unknown",
  "paid_after_cancel_review",
  "paid_after_refund_review",
  "cancel_review",
  "partial_refund_review",
  "gateway_review",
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
  overdue: "Cobrança vencida",
  paid: "Paga",
  cancelled: "Cancelada",
  refunded: "Reembolsada",
  failed: "Falhou",
  unknown: "Conciliação necessária",
};

let loading = false;
let reloadQueued = false;
let pollTimer = null;
let pollFailures = 0;
let pollInterval = CONFIG.POLL_INITIAL;

const lastKnownPaymentStatus = new Map();
const submittingOrders = new Set();
const qrCache = new Map();
let rememberedDocument = ""; // só em memória; nunca em storage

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
    const first = calculateDigit(digits.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const second = calculateDigit(digits.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    return first === Number(digits[9]) && second === Number(digits[10]);
  }

  if (digits.length === 14) {
    const first = calculateDigit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    const second = calculateDigit(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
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

const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Repete chamadas que podem falhar logo após a criação da cobrança. */
async function withRetry(fn, tries = CONFIG.QR_RETRIES) {
  let last;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      const status = error?.status;
      const retryable = !status || [404, 409, 425, 429].includes(status) || status >= 500;
      if (!retryable || attempt === tries - 1) break;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw last;
}

function safeAsaasUrl(value) {
  try {
    const url = new URL(value);
    const domains = ["asaas.com", "asaas.com.br"];
    const ok =
      url.protocol === "https:" &&
      domains.some((d) => url.hostname === d || url.hostname.endsWith("." + d));
    return ok ? url.href : "";
  } catch {
    return "";
  }
}

function invoiceLink(value, method) {
  const href = safeAsaasUrl(value);
  if (!href) return null;

  const link = document.createElement("a");
  link.className = "btn btn-primary";
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent =
    method === "card_online"
      ? "Pagar com cartão no ambiente seguro Asaas"
      : "Abrir cobrança segura";
  return link;
}

/* ═══════════════════════════════════════════════════════════════
   PIX
   ═══════════════════════════════════════════════════════════════ */

function pickQr(raw) {
  const q = raw?.pix ?? raw?.data ?? raw ?? {};
  return {
    payload: String(
      q.payload || q.br_code || q.emv || q.copy_paste || q.qr_code || ""
    ).trim(),
    image: String(
      q.encodedImage || q.encoded_image || q.qr_code_base64 || q.image || ""
    ).trim(),
    expiry: q.expirationDate || q.expiration_date || q.expires_at || "",
  };
}

async function copyText(value, button, fallbackField) {
  if (!value || !button) return;
  const original = button.textContent;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      if (!fallbackField) throw new Error("Campo Pix indisponível.");
      fallbackField.focus();
      fallbackField.select();
      if (!document.execCommand("copy")) throw new Error("Não foi possível copiar.");
    }

    button.textContent = "Copiado!";
    window.setTimeout(() => {
      button.textContent = original;
    }, 1800);
  } catch {
    toast("Não foi possível copiar automaticamente. Selecione o código Pix.", "warning");
  }
}

function renderPixContent(target, qr, suffix) {
  if (!target) return;
  target.replaceChildren();

  const { payload, image: rawImage, expiry } = pickQr(qr);

  if (!payload && !rawImage) {
    target.innerHTML = alertBox(
      "Resposta do Pix sem campos reconhecidos: " +
        escapeHtml(Object.keys(qr || {}).join(", ") || "vazia"),
      "warning"
    );
    return;
  }

  const mimeMatch = rawImage.match(/^data:image\/(png|jpeg|jpg);base64,/i);
  const mime = mimeMatch
    ? mimeMatch[1].toLowerCase() === "png"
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
    image.decoding = "async";
    image.addEventListener("error", () => {
      image.remove();
      const note = document.createElement("p");
      note.className = "small text-muted";
      note.textContent = "Não foi possível exibir o QR Code. Use o Pix copia e cola.";
      heading.after(note);
    });
    box.append(image);
  } else if (payload) {
    const note = document.createElement("p");
    note.className = "small text-muted";
    note.textContent = "QR Code visual indisponível. Utilize o código Pix copia e cola.";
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
    button.addEventListener("click", () => copyText(payload, button, field));

    box.append(label, field, button);
  }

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

async function loadPixInto(target, orderId) {
  const cached = qrCache.get(orderId);
  if (cached) {
    renderPixContent(target, cached, `order-${orderId}`);
    return;
  }

  target.innerHTML = `<p class="small text-muted mb-0">
    <span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
    Gerando QR Code…</p>`;

  try {
    const qr = await withRetry(() => api.pix(orderId));
    qrCache.set(orderId, qr);
    renderPixContent(target, qr, `order-${orderId}`);
  } catch (error) {
    console.error("[Pix]", error?.status, error?.message);
    target.innerHTML = alertBox(
      `Pix indisponível [${error?.status ?? "rede"}]: ${escapeHtml(
        safeError(error, "tente atualizar em instantes.")
      )}`,
      "warning"
    );
  }
}

/* ═══════════════════════════════════════════════════════════════
   PEDIDO
   ═══════════════════════════════════════════════════════════════ */

function addAlert(panel, message, type) {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = alertBox(message, type);
  panel.append(wrapper);
}

function buildPaymentForm(order, panel) {
  const form = document.createElement("form");
  form.className = "mt-3";
  form.dataset.pay = "";
  form.noValidate = true;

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
  input.value = rememberedDocument;
  input.addEventListener("input", () => input.setCustomValidity(""));

  const button = document.createElement("button");
  button.type = "submit";
  button.className = "btn btn-primary";
  button.textContent =
    order.payment_method === "card_online"
      ? "Gerar link para pagar com cartão"
      : "Gerar QR Code Pix";

  form.append(label, input, button);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submittingOrders.has(order.id)) return;

    const digits = validateDocument(form);
    if (!digits) return;

    submittingOrders.add(order.id);
    setButtonLoading(button, "Gerando cobrança...");
    form.querySelector("[data-err]")?.remove();

    try {
      await api.createPayment(order.id, digits);
      rememberedDocument = digits;
      qrCache.delete(order.id);
      announce("Cobrança criada.");
      submittingOrders.delete(order.id);
      await load();
    } catch (error) {
      const message = safeError(error, "Não foi possível gerar a cobrança.");
      toast(message, "danger");
      restoreButton(button);

      const box = document.createElement("div");
      box.dataset.err = "";
      box.className = `alert alert-${error?.status === 502 ? "warning" : "danger"} mt-3 mb-0`;
      box.textContent =
        error?.status === 502
          ? `${message} Não gere outra cobrança sem conferir a anterior.`
          : message;
      form.append(box);
    } finally {
      submittingOrders.delete(order.id);
    }
  });

  panel.append(form);
}

async function renderOrder(order) {
  const online = ["pix", "card_online"].includes(order.payment_method);

  let pay = null;
  if (online) {
    try {
      pay = await api.payment(order.id);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  const paid = order.payment_status === "paid";
  const cancelled = order.status === "cancelled";

  const panel = document.createElement("section");
  panel.className = "sw-panel p-3 mb-3";
  panel.dataset.orderId = String(order.id);

  const heading = document.createElement("h2");
  heading.className = "h5";
  heading.textContent = `Pedido ${order.code} — ${money(order.total)}`;

  const description = document.createElement("p");
  description.className = "mb-2";
  description.textContent = `Status: ${order.status} · Pagamento: ${
    PAYMENT_LABEL[order.payment_status] || order.payment_status || "—"
  }`;

  panel.append(heading, description);

  if (paid) addAlert(panel, "Pagamento confirmado.", "success");
  if (cancelled) addAlert(panel, "Pedido cancelado.", "warning");
  if (!online && !cancelled && !paid) {
    addAlert(panel, "Pagamento será recebido na entrega.", "info");
  }

  if (pay) {
    const status = document.createElement("p");
    status.className = "mb-2";
    status.textContent = `Cobrança: ${GATEWAY_LABEL[pay.state] || pay.state}`;
    panel.append(status);
  }

  const open = online && !paid && !cancelled;

  if (open && !pay) buildPaymentForm(order, panel);

  if (open && pay?.state === "overdue") {
    addAlert(panel, "Cobrança vencida. Cancele o pedido ou fale com o suporte.", "warning");
  }

  if (pay && RECONCILIATION_STATES.has(pay.state)) {
    addAlert(
      panel,
      "Cobrança exige conciliação pelo suporte. Não gere outro pagamento.",
      "warning"
    );
  }

  const qrHost = document.createElement("div");
  qrHost.className = "mt-3";
  panel.append(qrHost);

  if (open && pay?.state === "pending") {
    if (order.payment_method === "card_online") {
      const link = invoiceLink(pay.invoice_url, order.payment_method);
      if (link) qrHost.append(link);

      const note = document.createElement("p");
      note.className = "small text-muted mt-2";
      note.textContent =
        "Os dados do cartão são informados somente na página segura do Asaas. Nenhum dado de cartão é capturado ou armazenado nesta loja.";
      qrHost.append(note);
    } else if (pay.billing_type === "PIX") {
      // Não bloqueia a renderização dos demais pedidos.
      loadPixInto(qrHost, order.id);
    }
  }

  const actions = document.createElement("div");
  actions.className = "d-flex gap-2 mt-3 flex-wrap";

  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "btn btn-outline-primary";
  refresh.textContent = "Atualizar status";
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try {
      if (pay && typeof api.refreshPayment === "function") {
        await api.refreshPayment(order.id);
      }
    } catch (error) {
      if (error?.status !== 429) {
        toast(safeError(error, "Não foi possível atualizar."), "warning");
      }
    }
    await load();
  });
  actions.append(refresh);

  const canCancel = !paid && !cancelled && (!pay || pay.state === "cancelled");
  if (canCancel) {
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-outline-danger";
    cancel.textContent = "Cancelar pedido";
    cancel.addEventListener("click", async () => {
      if (!window.confirm("Cancelar este pedido? A ação não pode ser desfeita.")) return;
      cancel.disabled = true;
      try {
        await api.cancelOrder(order.id);
        await load();
      } catch (error) {
        toast(safeError(error, "Não foi possível cancelar o pedido."), "danger");
        cancel.disabled = false;
      }
    });
    actions.append(cancel);
  }

  panel.append(actions);

  return {
    panel,
    order,
    live: !TERMINAL_PAYMENT_STATES.has(order.payment_status) && order.status !== "cancelled",
  };
}

/* ═══════════════════════════════════════════════════════════════
   POLLING
   ═══════════════════════════════════════════════════════════════ */

function stopPolling() {
  if (pollTimer) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function userIsTyping() {
  const el = document.activeElement;
  return Boolean(
    el && host?.contains(el) && ["INPUT", "TEXTAREA"].includes(el.tagName)
  );
}

function schedulePolling() {
  stopPolling();
  if (document.hidden) return;
  if (pollFailures >= CONFIG.POLL_MAX_FAILURES) return;

  pollTimer = window.setTimeout(async () => {
    if (document.hidden || userIsTyping() || submittingOrders.size > 0) {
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
   CARREGAMENTO
   ═══════════════════════════════════════════════════════════════ */

function renderLoadError(message) {
  if (!host) return;
  host.innerHTML = `
    <div class="sw-panel p-4">
      ${alertBox(message || "Não foi possível carregar os pagamentos.", "danger")}
      <button class="btn btn-outline-primary mt-2" type="button" data-retry-load>
        Tentar novamente
      </button>
    </div>`;

  host.querySelector("[data-retry-load]")?.addEventListener("click", () => {
    pollFailures = 0;
    pollInterval = CONFIG.POLL_INITIAL;
    load();
  });
}

async function load() {
  if (!host) return;

  // Chamada concorrente não é descartada: roda assim que a atual termina.
  if (loading) {
    reloadQueued = true;
    return;
  }

  if (session.role !== "customer") {
    host.innerHTML = `
      <div class="sw-panel p-4">
        ${alertBox("Entre como cliente para acessar seus pedidos.", "info")}
        <a class="btn btn-primary mt-2" href="./entrar.html">Entrar</a>
      </div>`;
    stopPolling();
    return;
  }

  if (!ids.length || ids.length > CONFIG.MAX_ORDERS) {
    host.innerHTML = `
      <div class="sw-panel p-4">
        ${alertBox("Selecione pedidos válidos no painel.", "info")}
      </div>`;
    stopPolling();
    return;
  }

  loading = true;
  host.setAttribute("aria-busy", "true");

  try {
    const orders = await Promise.all(ids.map((id) => api.order(id)));

    const results = await Promise.all(
      orders.map(async (order) => {
        try {
          return await renderOrder(order);
        } catch (error) {
          if (error?.status === 401) throw error;
          const element = document.createElement("div");
          element.innerHTML = alertBox(safeError(error, "Erro ao carregar pedido."), "danger");
          return { panel: element, live: true, order: null };
        }
      })
    );

    let changed = false;
    for (const { order } of results) {
      if (!order) continue;
      const previous = lastKnownPaymentStatus.get(order.id);
      if (previous !== undefined && previous !== order.payment_status) changed = true;
      lastKnownPaymentStatus.set(order.id, order.payment_status);
    }

    host.replaceChildren(...results.map((item) => item.panel));
    if (changed) announce("Status de pagamento atualizado.");

    if (results.some((item) => item.live)) {
      resetPolling();
    } else {
      stopPolling();
    }
  } catch (error) {
    if (error?.status === 401) {
      session.clear?.();
      window.location.href = "./entrar.html?next=%2Fpagamento.html";
      return;
    }

    increasePollingDelay();

    if (host.childElementCount === 0) {
      renderLoadError(safeError(error, "Erro ao carregar pagamentos."));
    } else {
      toast(safeError(error, "Erro ao atualizar pagamentos."), "danger");
    }
  } finally {
    loading = false;
    host.setAttribute("aria-busy", "false");

    if (reloadQueued) {
      reloadQueued = false;
      load();
    }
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
