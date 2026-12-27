/* SyncroWay — pagamento: Pix consolidado, cartão online, dinheiro
   na entrega e troca de método de pedido já criado e não pago
   (POST /orders/:id/payment-method, sem cancelar/refazer). */
import { api, session } from "./api.js";
import { renderHeader, renderFooter, money, escapeHtml, toast, alertBox } from "./ui.js";
import {
  checkoutStateMessage,
  DEAD_CHARGE_STATES,
  CARD_MINIMUM_AMOUNT,
  cardMinimumMessage,
  orderCardMinimumViolations,
  isCardMinimumError,
  cardMinimumViolationsFromError,
  canSwitchPaymentMethod,
  availableSwitchMethods,
  switchMethodLabel,
  paymentFlowForMethod,
  paymentSwitchErrorMessage,
  createPaymentMethodSwitcher,
} from "./regras.js";

renderHeader();
renderFooter();

const host = document.getElementById("sw-payments");
const params = new URLSearchParams(location.search);
let paymentMethod = params.get("method") || "pix";
let checkoutId = Number(params.get("checkout") || 0);
const orderIds = [...new Set((params.get("ids") || "")
  .split(",").map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, 20);

let pollTimer = null;
let busy = false;
let publicConfig = null;
// Pedidos completos do checkout consolidado em tela (buscados uma
// vez) para saber se a troca de método pode ser oferecida no QR.
let checkoutOrders = null;

const switcher = createPaymentMethodSwitcher({
  switchMethod: (id, method) => api.changePaymentMethod(id, method),
});

const SWITCH_BUTTON_LABEL = {
  pix: "Pagar com Pix",
  card_online: "Pagar com cartão online",
  cash: "Pagar em dinheiro na entrega",
};

function announce(message) {
  const node = document.getElementById("sw-payment-status");
  if (node) node.textContent = message;
}

function digitsOnly(value) {
  return String(value || "").replace(/\D/g, "");
}

function setMessage(message, type = "info") {
  host.innerHTML = `<section class="sw-panel p-4">${alertBox(message, type)}</section>`;
}

function stopPolling() {
  if (pollTimer) window.clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePolling() {
  stopPolling();
  if (document.hidden) return;
  pollTimer = window.setTimeout(() => loadCheckout(true), 15000);
}

function ordersTotal(orders) {
  return orders.reduce((sum, order) => sum + Number(order.total ?? order.total_amount ?? 0), 0);
}

function ordersListHtml(orders) {
  return `
    <div class="mb-3">
      ${orders.map((order) => `
        <div class="d-flex justify-content-between border-bottom py-2 gap-3">
          <span>Pedido ${escapeHtml(String(order.code || order.id))}</span>
          <strong>${money(order.total ?? order.total_amount ?? 0)}</strong>
        </div>`).join("")}
      <div class="d-flex justify-content-between pt-3">
        <strong>Total</strong><strong>${money(ordersTotal(orders))}</strong>
      </div>
    </div>`;
}

/* ─── Troca de método de pagamento ─────────────────────────────
   Só pedido pendente não pago (canSwitchPaymentMethod), destinos
   conforme a config pública, botões grandes e clique duplo
   travado (busy + single-flight do switcher): nenhuma cobrança
   nem pedido é duplicado. */

function switchMethodSection(orders) {
  if (!orders?.length || !orders.every(canSwitchPaymentMethod)) return "";
  const current = orders[0].payment_method;
  if (!orders.every((order) => order.payment_method === current)) return "";
  const methods = availableSwitchMethods(current, publicConfig);
  if (!methods.length) return "";
  return `
    <div class="border-top mt-4 pt-3">
      <h2 class="h6">Trocar método de pagamento</h2>
      <p class="small text-muted">Método atual: ${escapeHtml(switchMethodLabel(current))}.
        A troca vale para ${orders.length > 1 ? "estes pedidos" : "este pedido"},
        sem cancelar nem refazer a compra.</p>
      <div class="d-grid gap-2">
        ${methods.map((method) => `
          <button type="button" class="btn btn-outline-primary btn-lg"
            data-switch-method="${method}">${SWITCH_BUTTON_LABEL[method]}</button>`).join("")}
      </div>
      <p id="sw-switch-error" class="small text-danger mt-2 mb-0" role="alert"></p>
    </div>`;
}

function bindSwitchMethods(orders) {
  document.querySelectorAll("[data-switch-method]").forEach((button) =>
    button.addEventListener("click", () =>
      performSwitch(orders, button.dataset.switchMethod)
    )
  );
}

async function performSwitch(orders, method) {
  if (busy) return;
  busy = true;
  const buttons = [...host.querySelectorAll("button")];
  const labels = buttons.map((button) => button.textContent);
  buttons.forEach((button) => { button.disabled = true; });
  const clicked = buttons.find(
    (button) => button.dataset.switchMethod === method
  );
  if (clicked) clicked.textContent = "Trocando método...";
  try {
    await switcher.switchOrders(orders, method);
    stopPolling();
    checkoutId = 0;
    checkoutOrders = null;
    paymentMethod = method;
    const ids = orders.map((order) => Number(order.id)).join(",");
    history.replaceState(
      null, "",
      `${location.pathname}?method=${encodeURIComponent(method)}&ids=${encodeURIComponent(ids)}`
    );
    toast(`Método de pagamento alterado para ${switchMethodLabel(method)}.`, "success");
    announce(`Método de pagamento alterado para ${switchMethodLabel(method)}.`);
    busy = false;
    showMethodFlow(method, orders);
  } catch (error) {
    let message = paymentSwitchErrorMessage(error, money);
    if (error?.switchedOrderIds?.length) {
      message += " Parte dos pedidos já foi alterada; tocar de novo só tenta os que faltam.";
    }
    announce(message);
    // Slot + toast: no QR consolidado o poll re-renderiza a tela e
    // apagaria o slot; o toast garante que o erro seja visto.
    const slot = document.getElementById("sw-switch-error");
    if (slot) slot.textContent = message;
    toast(message, "danger");
    buttons.forEach((button, index) => {
      button.disabled = false;
      button.textContent = labels[index];
    });
    busy = false;
    if (checkoutId > 0) schedulePolling();
  }
}

/** Depois da troca (ou na entrada), segue o fluxo do método atual. */
function showMethodFlow(method, orders) {
  const flow = paymentFlowForMethod(method);
  if (flow === "pix-consolidated") {
    showOrders(orders);
  } else if (flow === "card-link") {
    const violations = orderCardMinimumViolations(orders);
    if (violations.length) showCardMinimumPanel(orders, violations);
    else showCardOnline(orders);
  } else if (flow === "cash-confirmation") {
    showCashConfirmation(orders);
  } else {
    setMessage("Método de pagamento não reconhecido para estes pedidos.", "warning");
  }
}

/* ─── Pix consolidado ────────────────────────────────────────── */

function showOrders(orders) {
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5 mb-2">Pagamento Pix consolidado</h1>
      <p class="text-muted">Um único Pix quita todos os pedidos selecionados. A confirmação será recebida pelo SyncroWay via Asaas.</p>
      ${ordersListHtml(orders)}
      <form id="sw-consolidated-form" class="mt-3" novalidate>
        <label class="form-label" for="sw-cpf-cnpj">CPF/CNPJ do pagador</label>
        <input id="sw-cpf-cnpj" name="cpf_cnpj" class="form-control mb-3"
          inputmode="numeric" autocomplete="off" maxlength="18"
          placeholder="Somente números ou com pontuação" required>
        <button class="btn btn-primary btn-lg w-100" type="submit">Gerar QR Code Pix único</button>
      </form>
      <p class="small text-muted mt-3 mb-0">O valor é calculado pelo backend. Não atualize nem repita a solicitação se a criação ficar inconclusiva; o suporte deverá conciliá-la no Asaas.</p>
      ${switchMethodSection(orders)}
    </section>`;
  bindSwitchMethods(orders);
  const form = document.getElementById("sw-consolidated-form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const cpf = digitsOnly(new FormData(form).get("cpf_cnpj"));
    if (![11, 14].includes(cpf.length) || /^(\d)\1+$/.test(cpf)) {
      toast("Informe um CPF ou CNPJ válido.", "warning");
      form.elements.cpf_cnpj.focus();
      return;
    }
    busy = true;
    const button = form.querySelector("button");
    button.disabled = true;
    button.textContent = "Criando cobrança única...";
    try {
      const result = await api.createConsolidatedCheckout(orderIds, cpf);
      if (!result?.id || !Number.isSafeInteger(Number(result.id)) || Number(result.id) <= 0) {
        throw new Error("O backend não retornou um identificador válido do checkout.");
      }
      checkoutId = Number(result.id);
      history.replaceState(null, "", `${location.pathname}?checkout=${encodeURIComponent(checkoutId)}`);
      busy = false;
      await loadCheckout(false);
    } catch (error) {
      toast(error?.message || "Não foi possível criar o Pix consolidado.", "danger");
      button.disabled = false;
      button.textContent = "Gerar QR Code Pix único";
    } finally {
      busy = false;
    }
  });
}

function showCheckout(checkout, qr) {
  const amount = checkout.amount || "0.00";
  const isPaid = checkout.state === "paid" ||
    (Array.isArray(checkout.orders) && checkout.orders.length &&
      checkout.orders.every((order) => order.payment_status === "paid"));
  if (isPaid) {
    stopPolling();
    host.innerHTML = `
      <section class="sw-panel p-4 text-center">
        <i class="bi bi-check-circle-fill text-success fs-1" aria-hidden="true"></i>
        <h1 class="h5 mt-3">Pagamento confirmado</h1>
        <p class="text-muted">O Pix consolidado de ${money(amount)} foi confirmado pelo Asaas.</p>
        <p class="small text-muted mb-0">Checkout #${escapeHtml(String(checkout.id))}</p>
      </section>`;
    announce("Pagamento Pix confirmado.");
    return;
  }

  if (checkout.state !== "pending") {
    stopPolling();
    const message = checkoutStateMessage(checkout.state);
    announce(message);
    // Cobrança morta (expirada/vencida/cancelada/recusada): o retry
    // substitui a cobrança no backend, então oferecer nova geração
    // em vez de beco sem saída. Inconclusivo/revisão não reemite.
    const resumeIds = DEAD_CHARGE_STATES.has(checkout.state)
      ? (checkout.orders || [])
          .map((order) => Number(order.id))
          .filter((id) => Number.isSafeInteger(id) && id > 0)
      : [];
    host.innerHTML = `
      <section class="sw-panel p-4">
        ${alertBox(message, "warning")}
        ${
          resumeIds.length
            ? `<a class="btn btn-primary btn-lg mt-3" href="./pagamento.html?method=pix&ids=${resumeIds.join(",")}">Gerar nova cobrança Pix</a>
               <a class="btn btn-link btn-lg mt-3" href="./painel.html">Ver meus pedidos</a>`
            : `<a class="btn btn-link btn-lg mt-3" href="./painel.html">Ver meus pedidos</a>`
        }
      </section>`;
    return;
  }

  const encoded = qr?.encodedImage || qr?.encoded_image || "";
  const imageSrc = encoded
    ? (encoded.startsWith("data:") ? encoded : `data:image/png;base64,${encoded}`)
    : "";
  const payload = qr?.payload || qr?.copy_paste || qr?.br_code || "";
  const switchOrders =
    checkoutOrders?.checkoutId === checkout.id ? checkoutOrders.orders : null;
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5 mb-2">Pague uma única vez via Pix</h1>
      <p class="text-muted">Checkout consolidado #${escapeHtml(String(checkout.id))}</p>
      <div class="d-flex justify-content-between border-bottom py-2">
        <span>Total</span><strong>${money(amount)}</strong>
      </div>
      ${imageSrc ? `<div class="text-center my-4"><img src="${imageSrc}" alt="QR Code Pix consolidado" class="img-fluid" style="max-width:280px"></div>` : ""}
      ${payload ? `
        <label class="form-label" for="sw-pix-payload">Pix Copia e Cola</label>
        <textarea id="sw-pix-payload" class="form-control" rows="4" readonly>${escapeHtml(payload)}</textarea>
        <button id="sw-copy-pix" class="btn btn-outline-primary btn-lg mt-2" type="button">Copiar código Pix</button>
      ` : `<div class="alert alert-warning mt-3">O QR Code ainda não foi disponibilizado. Atualize em instantes.</div>`}
      <p class="small text-muted mt-3 mb-0">A tela será atualizada automaticamente após a confirmação do webhook. Não feche esta página até concluir o pagamento.</p>
      ${switchOrders ? switchMethodSection(switchOrders) : ""}
    </section>`;
  if (switchOrders) bindSwitchMethods(switchOrders);
  document.getElementById("sw-copy-pix")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(payload);
      toast("Código Pix copiado.", "success");
    } catch {
      document.getElementById("sw-pix-payload")?.select();
      toast("Selecione e copie o código Pix.", "info");
    }
  });
  schedulePolling();
}

async function ensureCheckoutOrders(checkout) {
  if (checkout.state !== "pending") return;
  if (checkoutOrders?.checkoutId === checkout.id) return;
  const ids = (checkout.orders || [])
    .map((order) => Number(order.id))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  if (!ids.length) return;
  try {
    checkoutOrders = {
      checkoutId: checkout.id,
      orders: await Promise.all(ids.map((id) => api.order(id))),
    };
  } catch {
    checkoutOrders = null;
  }
}

async function loadCheckout(isPoll) {
  if (!host || busy) return;
  try {
    const checkout = await api.consolidatedCheckout(checkoutId);
    let qr = null;
    if (checkout.state === "pending") {
      try { qr = await api.consolidatedPix(checkoutId); }
      catch (error) {
        if (error?.status !== 409) throw error;
      }
      await ensureCheckoutOrders(checkout);
    }
    showCheckout(checkout, qr);
  } catch (error) {
    if (error?.status === 401) {
      session.clear?.();
      window.location.href = "./entrar.html?next=%2Fpagamento.html";
      return;
    }
    if (isPoll) {
      toast(error?.message || "Não foi possível atualizar o pagamento.", "warning");
      schedulePolling();
    } else {
      setMessage(error?.message || "Não foi possível carregar o checkout.", "danger");
    }
  }
}

/* ─── Cartão online ──────────────────────────────────────────────
   Usa a página hospedada pelo Asaas por pedido/loja. Dados do
   cartão nunca são coletados ou processados pelo SyncroWay. */

function safeAsaasInvoice(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "asaas.com" || url.hostname.endsWith(".asaas.com") ||
       url.hostname === "asaas.com.br" || url.hostname.endsWith(".asaas.com.br"))
      ? url.href : "";
  } catch { return ""; }
}

/**
 * Pedido já criado abaixo do mínimo do cartão: "Pagar com Pix"
 * troca o método de verdade pelo endpoint (sem cancelar/refazer);
 * cancelar continua como opção separada.
 */
function showCardMinimumPanel(orders, violations) {
  const message = cardMinimumMessage(violations, money);
  announce(message);
  const methods = orders.every(canSwitchPaymentMethod)
    ? availableSwitchMethods("card_online", publicConfig)
    : [];
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5">Pagamento com cartão online</h1>
      ${alertBox(message, "warning")}
      <p class="small text-muted">Nenhuma cobrança foi gerada e o pedido continua válido:
        troque o método agora, sem cancelar nem refazer a compra.</p>
      <div class="d-grid gap-2">
        ${methods.map((method) => `
          <button type="button" class="btn ${method === "pix" ? "btn-primary" : "btn-outline-primary"} btn-lg"
            data-switch-method="${method}">${SWITCH_BUTTON_LABEL[method]}</button>`).join("")}
        <a class="btn btn-outline-primary btn-lg" href="./painel.html">Ver meus pedidos</a>
        <button type="button" class="btn btn-outline-secondary btn-lg" id="sw-min-cancel">Cancelar pedido</button>
      </div>
      <p id="sw-switch-error" class="small text-danger mt-2 mb-0" role="alert"></p>
    </section>`;
  bindSwitchMethods(orders);
  document.getElementById("sw-min-cancel")?.addEventListener("click", async () => {
    if (busy) return;
    if (!window.confirm("Cancelar o(s) pedido(s)? O estoque volta para a loja.")) return;
    busy = true;
    try {
      for (const order of orders) await api.cancelOrder(order.id);
      toast("Pedido(s) cancelado(s).", "success");
      window.location.href = "./painel.html";
    } catch (error) {
      toast(error?.message || "Não foi possível cancelar.", "danger");
    } finally { busy = false; }
  });
}

function showCardOnline(orders) {
  const total = ordersTotal(orders);
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5">Pagamento com cartão online</h1>
      <p class="text-muted">O pagamento será concluído em ambiente seguro do Asaas. Para carrinhos com mais de uma loja, será gerada uma cobrança por pedido, com valor mínimo de ${money(CARD_MINIMUM_AMOUNT)} por pedido.</p>
      <div class="d-flex justify-content-between mb-3"><strong>Total</strong><strong>${money(total)}</strong></div>
      <form id="sw-card-form">
        <label class="form-label" for="sw-card-cpf">CPF/CNPJ do pagador</label>
        <input id="sw-card-cpf" name="cpf_cnpj" class="form-control mb-3"
          inputmode="numeric" autocomplete="off" maxlength="18" required>
        <button class="btn btn-primary btn-lg w-100" type="submit">Gerar cobrança segura</button>
      </form>
      <div id="sw-card-links" class="mt-3"></div>
      ${switchMethodSection(orders)}
    </section>`;
  bindSwitchMethods(orders);
  const form = document.getElementById("sw-card-form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const cpf = digitsOnly(new FormData(form).get("cpf_cnpj"));
    if (![11, 14].includes(cpf.length) || /^(\d)\1+$/.test(cpf)) {
      toast("Informe um CPF ou CNPJ válido.", "warning");
      form.elements.cpf_cnpj.focus();
      return;
    }
    busy = true;
    const button = form.querySelector("button");
    button.disabled = true;
    button.textContent = "Preparando cobranças...";
    try {
      const links = [];
      for (const order of orders) {
        let payment = await api.createPayment(order.id, cpf, orderIds);
        if (!payment?.invoice_url && !payment?.payment?.invoice_url) {
          payment = await api.payment(order.id);
        }
        const href = safeAsaasInvoice(payment?.invoice_url || payment?.payment?.invoice_url);
        if (!href) throw new Error("O Asaas não retornou uma URL segura para o pedido " + order.id + ".");
        links.push({ code: order.code || order.id, href });
      }
      const container = document.getElementById("sw-card-links");
      container.replaceChildren();
      for (const item of links) {
        const row = document.createElement("div");
        row.className = "d-flex justify-content-between align-items-center gap-2 border-top py-3";
        const label = document.createElement("span");
        label.textContent = "Pedido " + item.code;
        const anchor = document.createElement("a");
        anchor.className = "btn btn-primary btn-lg";
        anchor.href = item.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.textContent = "Pagar no Asaas";
        row.append(label, anchor);
        container.append(row);
      }
      form.remove();
      announce("Cobranças seguras geradas. Conclua o pagamento no Asaas.");
    } catch (error) {
      if (isCardMinimumError(error)) {
        const fromError = cardMinimumViolationsFromError(error);
        showCardMinimumPanel(orders, fromError.length ? fromError : orderCardMinimumViolations(orders));
        return;
      }
      toast(error?.message || "Não foi possível preparar o pagamento.", "danger");
      button.disabled = false;
      button.textContent = "Tentar novamente";
    } finally {
      busy = false;
    }
  });
}

/* ─── Dinheiro / cartão na entrega ─────────────────────────────── */

function showCashConfirmation(orders) {
  const method = orders[0]?.payment_method;
  const title = method === "card_on_delivery"
    ? "Pagamento com cartão na entrega"
    : "Pagamento em dinheiro na entrega";
  const instruction = method === "card_on_delivery"
    ? "O pagamento será feito com cartão ao motorista, na entrega. Não é preciso pagar nada agora."
    : "O pagamento será feito em dinheiro ao motorista, na entrega. Não é preciso pagar nada agora.";
  announce(`${title}. ${instruction}`);
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5 mb-2">${title}</h1>
      <p class="text-muted">${instruction}</p>
      ${ordersListHtml(orders)}
      <div class="d-grid gap-2">
        <a class="btn btn-primary btn-lg" href="./painel.html">Ver meus pedidos</a>
      </div>
      ${switchMethodSection(orders)}
    </section>`;
  bindSwitchMethods(orders);
}

/* ─── Entrada ────────────────────────────────────────────────────
   O método que vale é o do pedido no backend (o ?method= da URL é
   só uma dica de origem): link antigo após uma troca em outra aba
   cai no fluxo certo, com a opção de trocar de novo. */

async function initOrders() {
  let orders;
  try {
    orders = await Promise.all(orderIds.map((id) => api.order(id)));
  } catch (error) {
    if (error?.status === 401) {
      session.clear?.();
      window.location.href = "./entrar.html?next=%2Fpagamento.html";
      return;
    }
    setMessage(error?.message || "Não foi possível carregar os pedidos.", "danger");
    return;
  }
  const method = orders[0]?.payment_method;
  if (!orders.length || !orders.every((order) => order.payment_method === method)) {
    setMessage(
      "Estes pedidos estão com métodos de pagamento diferentes. Troque o método de um pedido por vez em Meus pedidos.",
      "warning"
    );
    return;
  }
  const finalOrPaid = orders.some((order) =>
    ["cancelled", "delivered", "completed"].includes(order.status) ||
    order.payment_status === "paid"
  );
  if (finalOrPaid) {
    setMessage(
      "Estes pedidos não estão pendentes de pagamento, por isso o método não pode ser trocado.",
      "warning"
    );
    return;
  }
  const resumable = ["pending", "failed", "refused", "expired", "overdue"];
  if (method === "card_online") {
    if (!orders.every((order) =>
      [...resumable, "processing"].includes(order.payment_status))) {
      setMessage("Os pedidos selecionados não estão pendentes para cartão online.", "warning");
      return;
    }
  } else if (method === "pix") {
    if (!orders.every((order) => resumable.includes(order.payment_status))) {
      setMessage("Todos os pedidos devem estar pendentes e selecionados para pagamento via Pix.", "warning");
      return;
    }
  } else if (!["cash", "card_on_delivery"].includes(method)) {
    setMessage("Método de pagamento não reconhecido para estes pedidos.", "warning");
    return;
  }
  paymentMethod = method;
  showMethodFlow(method, orders);
}

async function init() {
  if (session.role !== "customer") {
    setMessage("Entre como cliente para acessar seus pagamentos.", "info");
    return;
  }
  // Destinos da troca conforme a config pública; se a leitura
  // falhar, oferece todos e o backend recusa com 409 pt-BR.
  try {
    publicConfig = await api.publicConfig();
  } catch {
    publicConfig = null;
  }
  if (checkoutId > 0) {
    await loadCheckout(false);
    return;
  }
  if (!orderIds.length) {
    setMessage("Nenhum pedido válido foi selecionado para pagamento.", "warning");
    return;
  }
  await initOrders();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPolling();
  else if (checkoutId > 0) loadCheckout(true);
});
window.addEventListener("pagehide", stopPolling);
init();
