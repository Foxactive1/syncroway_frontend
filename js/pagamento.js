/* SyncroWay — pagamento.js
   Checkout PIX consolidado e cartão online via página segura Asaas.
   Dados de cartão nunca são capturados ou armazenados neste frontend. */
import { api, session } from "./api.js";
import {
  renderHeader, renderFooter, escapeHtml, money, toast, alertBox,
} from "./ui.js";

renderHeader();
renderFooter();

const host = document.getElementById("sw-payments");
const params = new URLSearchParams(location.search);
const ids = [...new Set((params.get("ids") || "").split(",")
  .map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 20);
const rawCheckoutId = Number(params.get("checkout"));
let checkoutId = Number.isSafeInteger(rawCheckoutId) && rawCheckoutId > 0
  ? rawCheckoutId
  : null;
let loading = false;
let pollTimer = null;
let pollFailures = 0;
const lastKnownPaymentStatus = new Map();

const TERMINAL = new Set(["paid", "cancelled", "refunded", "failed"]);
const PAYMENT_LABEL = {
  pending: "Pendente", paid: "Pago", cancelled: "Cancelado",
  refunded: "Reembolsado", failed: "Falhou",
};
const GATEWAY_LABEL = {
  pending: "Aguardando pagamento", overdue: "Cobrança vencida",
  paid: "Paga", cancelled: "Cancelada", refunded: "Reembolsada",
  failed: "Falhou", unknown: "Conciliação necessária",
};

function announce(message) {
  const el = document.getElementById("sw-payment-status");
  if (el) el.textContent = message;
}

function normalizeCpfCnpj(value) {
  return String(value || "").replace(/\D/g, "");
}

function isValidCpfCnpj(digits) {
  if (![11, 14].includes(digits.length)) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  return true;
}

function renderLoadError(message) {
  if (!host) return;
  host.innerHTML = `
    <div class="sw-panel p-4">
      ${alertBox(message || "Não foi possível carregar os dados de pagamento.", "danger")}
      <button class="btn btn-outline-primary mt-2" type="button" data-retry-load>
        Tentar novamente
      </button>
    </div>`;
  host.querySelector("[data-retry-load]")?.addEventListener("click", () => {
    pollFailures = 0;
    load();
  });
}

function invoiceLink(value, method) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !["asaas.com", "www.asaas.com", "asaas.com.br", "www.asaas.com.br"].some(
      (domain) => url.hostname === domain || url.hostname.endsWith("." + domain)
    )) return "";
    const label = method === "card_online"
      ? "Pagar com cartão no ambiente seguro Asaas"
      : "Abrir cobrança segura";
    return `<a class="btn btn-primary" href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  } catch {
    return "";
  }
}

function copyText(value, button) {
  if (!value) return;
  const original = button.textContent;
  const done = () => {
    button.textContent = "Copiado!";
    window.setTimeout(() => { button.textContent = original; }, 1800);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(value).then(done).catch(() => {
      const field = button.closest("[data-pix-box]")?.querySelector("textarea");
      field?.focus();
      field?.select();
      try { document.execCommand("copy"); done(); } catch { toast("Selecione e copie o código Pix.", "warning"); }
    });
    return;
  }
  const field = button.closest("[data-pix-box]")?.querySelector("textarea");
  field?.focus();
  field?.select();
  try { document.execCommand("copy"); done(); } catch { toast("Selecione e copie o código Pix.", "warning"); }
}

function renderPixContent(target, qr, suffix) {
  target.replaceChildren();
  const payloadText = qr?.payload || qr?.br_code || qr?.emv || "";
  const rawImage = String(qr?.encodedImage || qr?.encoded_image || "").trim();
  const cleanBase64 = rawImage
    .replace(/^data:image\/(?:png|jpeg|jpg);base64,/i, "")
    .replace(/\s+/g, "");
  const expiryValue = qr?.expirationDate || qr?.expiration_date || "";

  const box = document.createElement("div");
  box.className = "sw-pix-payment mt-3 p-3 rounded border";
  box.dataset.pixBox = "true";
  const heading = document.createElement("h3");
  heading.className = "h6";
  heading.textContent = "Pague com Pix";
  box.append(heading);

  if (cleanBase64 && /^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    const image = document.createElement("img");
    image.src = `data:image/png;base64,${cleanBase64}`;
    image.alt = "QR Code Pix para pagamento";
    image.width = 240;
    image.height = 240;
    image.className = "d-block mx-auto mb-3";
    image.loading = "eager";
    box.append(image);
  } else if (payloadText) {
    const note = document.createElement("p");
    note.className = "small text-muted mb-2";
    note.textContent = "Imagem do QR Code indisponível no momento; use o código Pix copia e cola abaixo.";
    box.append(note);
  }

  if (payloadText) {
    const label = document.createElement("label");
    label.className = "form-label small fw-semibold";
    label.htmlFor = `pix-copy-${suffix}`;
    label.textContent = "Pix copia e cola";
    const field = document.createElement("textarea");
    field.id = label.htmlFor;
    field.className = "form-control mb-2";
    field.readOnly = true;
    field.rows = 3;
    field.value = payloadText;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-outline-primary";
    button.textContent = "Copiar código Pix";
    button.addEventListener("click", () => copyText(payloadText, button));
    box.append(label, field, button);
  } else if (!cleanBase64) {
    const empty = document.createElement("p");
    empty.className = "small text-warning mb-0";
    empty.textContent = "QR Code e código Pix ainda não retornados pela API. Clique em Atualizar status.";
    box.append(empty);
  }

  if (expiryValue) {
    const expiry = document.createElement("p");
    expiry.className = "small text-muted mt-2 mb-0";
    expiry.textContent = `Validade: ${new Date(expiryValue).toLocaleString("pt-BR")}`;
    box.append(expiry);
  }
  target.append(box);
}

async function renderConsolidatedPix(orders) {
  const panel = document.createElement("section");
  panel.className = "sw-panel p-3 p-md-4 mb-3";
  panel.innerHTML = `
    <div class="d-flex align-items-center gap-2 mb-2">
      <span class="badge text-bg-success">PIX único</span>
      <span class="small text-muted">${orders.length} pedido(s)</span>
    </div>
    <h2 class="h5 mb-1">Pagamento consolidado</h2>
    <p class="small text-muted">Uma cobrança para todos os pedidos selecionados.</p>
    <div data-checkout-status class="mb-2"></div>
    <div data-checkout-qr></div>
    <div class="d-flex gap-2 flex-wrap mt-3">
      <button class="btn btn-outline-primary" type="button" data-checkout-refresh>Atualizar pagamento</button>
    </div>`;
  const statusHost = panel.querySelector("[data-checkout-status]");
  const qrHost = panel.querySelector("[data-checkout-qr]");
  const checkout = await api.consolidatedCheckout(checkoutId);
  const linkedIds = (checkout.orders || []).map((item) => Number(item.order_id)).sort((a, b) => a - b);
  const requestedIds = orders.map((item) => Number(item.id)).sort((a, b) => a - b);
  if (linkedIds.length !== requestedIds.length || linkedIds.some((id, index) => id !== requestedIds[index])) {
    throw new Error("A cobrança não corresponde aos pedidos exibidos. Volte ao painel e abra o pagamento correto.");
  }
  statusHost.innerHTML = alertBox(
    `Cobrança: ${GATEWAY_LABEL[checkout.state] || checkout.state} · Total: ${money(checkout.amount)}`,
    checkout.state === "paid" ? "success" : "info"
  );
  if (checkout.state === "pending" && checkoutId) {
    try {
      const qr = await api.consolidatedPix(checkoutId);
      renderPixContent(qrHost, qr, `checkout-${checkoutId}`);
    } catch (error) {
      qrHost.innerHTML = alertBox(error.message || "Não foi possível carregar o QR Code Pix.", "warning");
    }
  } else if (checkout.state === "paid") {
    qrHost.innerHTML = alertBox("Pagamento confirmado. Seus pedidos serão atualizados automaticamente.", "success");
  } else if (["unknown", "paid_after_cancel_review", "paid_after_refund_review", "cancel_review", "partial_refund_review"].includes(checkout.state)) {
    qrHost.innerHTML = alertBox("Esta cobrança exige conciliação. Não gere outro pagamento.", "warning");
  } else {
    qrHost.innerHTML = alertBox("A cobrança não está disponível para pagamento. Atualize o status ou contate o suporte.", "warning");
  }
  panel.querySelector("[data-checkout-refresh]")?.addEventListener("click", () => load());
  return { panel, live: !["paid", "cancelled", "refunded", "overdue"].includes(checkout.state), checkout };
}

function renderConsolidatedPixForm(orders) {
  const panel = document.createElement("section");
  panel.className = "sw-panel p-3 p-md-4 mb-3";
  const total = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  panel.innerHTML = `
    <span class="badge text-bg-success">PIX único</span>
    <h2 class="h5 mt-2">Pagar todos os pedidos com um único Pix</h2>
    <p class="text-muted small">O QR Code será gerado para o total dos pedidos abaixo.</p>
    <div class="d-flex justify-content-between border-bottom py-2 mb-3">
      <span>${orders.length} pedido(s)</span><strong>${money(total)}</strong>
    </div>
    <form data-consolidated-form novalidate>
      <label class="form-label" for="sw-checkout-cpf">CPF/CNPJ do pagador</label>
      <input id="sw-checkout-cpf" class="form-control mb-3" name="cpf" inputmode="numeric" autocomplete="off" maxlength="18" required placeholder="Informe CPF ou CNPJ">
      <button class="btn btn-primary w-100" type="submit">Gerar QR Code Pix</button>
    </form>
    <p class="small text-muted mt-3 mb-0">O documento é enviado diretamente à API de pagamento e não é salvo no navegador.</p>`;
  panel.querySelector("[data-consolidated-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const cpfInput = form.querySelector('input[name="cpf"]');
    const cpfDigits = normalizeCpfCnpj(new FormData(form).get("cpf"));
    if (!isValidCpfCnpj(cpfDigits)) {
      cpfInput?.setCustomValidity("Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.");
      form.reportValidity();
      cpfInput?.focus();
      return;
    }
    cpfInput?.setCustomValidity("");
    const button = form.querySelector("button[type=submit]");
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "Gerando cobrança segura...";
    try {
      const result = await api.createConsolidatedCheckout(ids, cpfDigits);
      const nextCheckoutId = Number(result?.id);
      if (!Number.isSafeInteger(nextCheckoutId) || nextCheckoutId <= 0) {
        throw new Error("A API não retornou um identificador válido do checkout.");
      }
      checkoutId = nextCheckoutId;
      params.set("checkout", String(checkoutId));
      history.replaceState(null, "", `${location.pathname}?${params.toString()}`);
      announce("Cobrança Pix consolidada criada.");
      await load();
    } catch (error) {
      toast(error.message || "Não foi possível gerar o Pix.", "danger");
      button.disabled = false;
      button.textContent = original;
      if (error.status === 502 || error.status === 409) {
        form.insertAdjacentHTML("beforeend", alertBox("Se a cobrança ficou inconclusiva, não tente gerar outra. Solicite conciliação ao suporte.", "warning"));
      }
    }
  });
  return { panel, live: false };
}

async function renderOrder(id, suppressIndividualPayment = false) {
  const order = await api.order(id);
  const online = ["pix", "card_online"].includes(order.payment_method);
  let pay = null;
  if (online && !suppressIndividualPayment) {
    try { pay = await api.payment(id); }
    catch (error) { if (error.status !== 404) throw error; }
  }
  const paid = order.payment_status === "paid";
  const cancelled = order.status === "cancelled";
  const showCpfForm = online && !suppressIndividualPayment && !pay && !paid && !cancelled;
  const showInvoice = pay && !paid && !cancelled && ["pending", "overdue"].includes(pay.state);
  const needsReconcile = pay && !["paid", "pending", "overdue", "cancelled", "refunded"].includes(pay.state);
  const panel = document.createElement("section");
  panel.className = "sw-panel p-3 mb-3";
  panel.dataset.orderId = String(order.id);
  panel.innerHTML = `
    <h2 class="h5">Pedido ${escapeHtml(order.code)} — ${money(order.total)}</h2>
    <p class="mb-2">Status: <strong>${escapeHtml(order.status)}</strong> · Pagamento: <strong>${escapeHtml(PAYMENT_LABEL[order.payment_status] || order.payment_status || "—")}</strong></p>
    ${paid ? alertBox("Pagamento confirmado.", "success") : ""}
    ${cancelled ? alertBox("Pedido cancelado.", "warning") : ""}
    ${!online && !cancelled && !paid ? alertBox("Pagamento será recebido na entrega.", "info") : ""}
    ${suppressIndividualPayment && !paid ? alertBox("Este pedido está incluído na cobrança Pix consolidada acima.", "info") : ""}
    ${pay ? `<p class="mb-2">Cobrança: <strong>${escapeHtml(GATEWAY_LABEL[pay.state] || pay.state)}</strong></p>` : ""}
    ${showInvoice ? invoiceLink(pay.invoice_url, order.payment_method) : ""}
    ${needsReconcile ? alertBox("Cobrança precisa de conciliação pelo suporte. Não gere outro pagamento.", "warning") : ""}
    ${showCpfForm ? `
      <form class="mt-3" data-pay novalidate>
        <label class="form-label" for="sw-cpf-${order.id}">CPF/CNPJ do pagador</label>
        <input id="sw-cpf-${order.id}" class="form-control mb-2" name="cpf" inputmode="numeric" autocomplete="off" required maxlength="18" placeholder="Usado pelo gateway; não salvo neste navegador">
        <button class="btn btn-primary" type="submit">${order.payment_method === "card_online" ? "Gerar link para pagar com cartão" : "Gerar cobrança Pix"}</button>
      </form>` : ""}
    ${order.payment_method === "card_online" ? '<p class="small text-muted mt-2 mb-0">Os dados do cartão serão informados somente na página segura do Asaas. Não digitamos nem armazenamos dados do cartão nesta loja.</p>' : ""}
    <div data-qr class="mt-3"></div>
    <div class="d-flex gap-2 mt-3 flex-wrap">
      <button class="btn btn-outline-primary" type="button" data-refresh>Atualizar status</button>
      ${!suppressIndividualPayment && !paid && !cancelled && (!pay || pay.state === "cancelled") ? '<button class="btn btn-outline-danger" type="button" data-cancel>Cancelar pedido</button>' : ""}
    </div>`;
  panel.querySelector("[data-refresh]")?.addEventListener("click", () => load());
  panel.querySelector("[data-pay]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const cpfInput = form.querySelector('input[name="cpf"]');
    const cpfDigits = normalizeCpfCnpj(new FormData(form).get("cpf"));
    if (!isValidCpfCnpj(cpfDigits)) {
      cpfInput?.setCustomValidity("Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.");
      form.reportValidity();
      cpfInput?.focus();
      return;
    }
    cpfInput?.setCustomValidity("");
    const button = form.querySelector("button[type=submit]");
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "Gerando...";
    try {
      await api.createPayment(order.id, cpfDigits);
      await load();
    } catch (error) {
      toast(error.message || "Não foi possível gerar a cobrança.", "danger");
      button.disabled = false;
      button.textContent = original;
    }
  });
  panel.querySelector("[data-cancel]")?.addEventListener("click", async (event) => {
    if (!window.confirm("Cancelar este pedido? A ação não pode ser desfeita.")) return;
    const button = event.currentTarget;
    button.disabled = true;
    try { await api.cancelOrder(order.id); await load(); }
    catch (error) { toast(error.message, "danger"); button.disabled = false; }
  });
  if (pay?.billing_type === "PIX" && pay.state === "pending" && !paid && !cancelled) {
    const qrHost = panel.querySelector("[data-qr]");
    try { renderPixContent(qrHost, await api.pix(order.id), `order-${order.id}`); }
    catch (error) { qrHost.textContent = error.message; }
  }
  return { panel, live: !TERMINAL.has(order.payment_status), order };
}

function stopPolling() {
  if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; }
}
function startPolling() {
  stopPolling();
  pollFailures = 0;
  pollTimer = window.setInterval(() => {
    if (document.hidden || document.querySelector("[data-pay] input:focus, [data-consolidated-form] input:focus")) return;
    load();
  }, 15000);
}

async function load() {
  if (loading || !host) return;
  if (session.role !== "customer") {
    host.innerHTML = `<div class="sw-panel p-4">${alertBox("Entre como cliente para acessar seus pedidos.", "info")}<a class="btn btn-primary mt-2" href="./entrar.html">Entrar</a></div>`;
    stopPolling(); return;
  }
  if (!ids.length) {
    host.innerHTML = `<div class="sw-panel p-4">${alertBox("Selecione um pedido no painel.", "info")}</div>`;
    stopPolling(); return;
  }
  loading = true;
  host.setAttribute("aria-busy", "true");
  try {
    const orders = await Promise.all(ids.map((id) => api.order(id)));
    const allPix = orders.length > 0 && orders.every((order) => order.payment_method === "pix");
    const allPending = orders.every((order) => order.payment_status === "pending" && order.status !== "cancelled");
    const results = [];

    if (allPix && checkoutId) {
      const consolidated = await renderConsolidatedPix(orders);
      results.push(consolidated);
    } else if (allPix && allPending) {
      results.push(renderConsolidatedPixForm(orders));
    }

    const suppressIndividual = allPix && (Boolean(checkoutId) || allPending);
    const orderResults = await Promise.all(orders.map(async (order) => {
      try { return await renderOrder(order.id, suppressIndividual); }
      catch (error) {
        const el = document.createElement("div");
        el.innerHTML = alertBox(error.message || "Não foi possível carregar o pedido.");
        return { panel: el, live: false, order: null };
      }
    }));
    results.push(...orderResults);

    let changed = false;
    orderResults.forEach(({ order }) => {
      if (!order) return;
      const previous = lastKnownPaymentStatus.get(order.id);
      if (previous !== undefined && previous !== order.payment_status) changed = true;
      lastKnownPaymentStatus.set(order.id, order.payment_status);
    });
    const panels = results.map((item) => item?.panel).filter(Boolean);
    host.replaceChildren(...panels);
    if (changed) announce("Status de pagamento atualizado.");

    const anyLive = orderResults.some((item) => item.live)
      || results.some((item) => item.checkout?.state && !["paid", "cancelled", "refunded", "overdue"].includes(item.checkout.state));
    if (!anyLive) stopPolling();
    else if (!pollTimer) startPolling();
    pollFailures = 0;
  } catch (error) {
    pollFailures += 1;
    if (pollFailures >= 3) stopPolling();
    if (host.childElementCount === 0) {
      renderLoadError(error.message);
    } else if (pollFailures === 1) {
      toast(error.message || "Erro ao atualizar pagamentos.", "danger");
    }
  } finally {
    loading = false;
    host.setAttribute("aria-busy", "false");
  }
}

load();
window.addEventListener("pagehide", stopPolling);
