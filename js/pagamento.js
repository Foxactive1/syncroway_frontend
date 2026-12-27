/* SyncroWay — pagamento consolidado: um QR Pix para todos os pedidos do checkout. */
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
} from "./regras.js";

renderHeader();
renderFooter();

const host = document.getElementById("sw-payments");
const params = new URLSearchParams(location.search);
const paymentMethod = params.get("method") || "pix";
let checkoutId = Number(params.get("checkout") || 0);
const orderIds = [...new Set((params.get("ids") || "")
  .split(",").map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, 20);

let pollTimer = null;
let busy = false;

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

function showOrders(orders) {
  const total = orders.reduce((sum, order) => sum + Number(order.total ?? order.total_amount ?? 0), 0);
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5 mb-2">Pagamento Pix consolidado</h1>
      <p class="text-muted">Um único Pix quita todos os pedidos selecionados. A confirmação será recebida pelo SyncroWay via Asaas.</p>
      <div class="mb-3">
        ${orders.map((order) => `
          <div class="d-flex justify-content-between border-bottom py-2 gap-3">
            <span>Pedido ${escapeHtml(String(order.code || order.id))}</span>
            <strong>${money(order.total ?? order.total_amount ?? 0)}</strong>
          </div>`).join("")}
        <div class="d-flex justify-content-between pt-3">
          <strong>Total consolidado</strong><strong>${money(total)}</strong>
        </div>
      </div>
      <form id="sw-consolidated-form" class="mt-3" novalidate>
        <label class="form-label" for="sw-cpf-cnpj">CPF/CNPJ do pagador</label>
        <input id="sw-cpf-cnpj" name="cpf_cnpj" class="form-control mb-3"
          inputmode="numeric" autocomplete="off" maxlength="18"
          placeholder="Somente números ou com pontuação" required>
        <button class="btn btn-primary" type="submit">Gerar QR Code Pix único</button>
      </form>
      <p class="small text-muted mt-3 mb-0">O valor é calculado pelo backend. Não atualize nem repita a solicitação se a criação ficar inconclusiva; o suporte deverá conciliá-la no Asaas.</p>
    </section>`;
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
            ? `<a class="btn btn-primary mt-3" href="./pagamento.html?method=pix&ids=${resumeIds.join(",")}">Gerar nova cobrança Pix</a>
               <a class="btn btn-link mt-3" href="./painel.html">Ver meus pedidos</a>`
            : `<a class="btn btn-link mt-3" href="./painel.html">Ver meus pedidos</a>`
        }
      </section>`;
    return;
  }

  const encoded = qr?.encodedImage || qr?.encoded_image || "";
  const imageSrc = encoded
    ? (encoded.startsWith("data:") ? encoded : `data:image/png;base64,${encoded}`)
    : "";
  const payload = qr?.payload || qr?.copy_paste || qr?.br_code || "";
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
        <button id="sw-copy-pix" class="btn btn-outline-primary mt-2" type="button">Copiar código Pix</button>
      ` : `<div class="alert alert-warning mt-3">O QR Code ainda não foi disponibilizado. Atualize em instantes.</div>`}
      <p class="small text-muted mt-3 mb-0">A tela será atualizada automaticamente após a confirmação do webhook. Não feche esta página até concluir o pagamento.</p>
    </section>`;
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


/* Cartão online: usa a página hospedada pelo Asaas por pedido/loja.
   Dados do cartão nunca são coletados ou processados pelo SyncroWay. */
function safeAsaasInvoice(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "asaas.com" || url.hostname.endsWith(".asaas.com") ||
       url.hostname === "asaas.com.br" || url.hostname.endsWith(".asaas.com.br"))
      ? url.href : "";
  } catch { return ""; }
}

function showCardMinimumPanel(orders, violations) {
  const message = cardMinimumMessage(violations, money);
  announce(message);
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5">Pagamento com cartão online</h1>
      ${alertBox(message, "warning")}
      <p class="small text-muted">Nenhuma cobrança foi gerada. Para pagar com Pix, cancele este pedido e refaça a compra escolhendo Pix — o estoque é liberado na hora.</p>
      <div class="d-grid gap-2">
        <button type="button" class="btn btn-primary btn-lg" id="sw-min-pix">Cancelar e refazer com Pix</button>
        <a class="btn btn-outline-primary btn-lg" href="./painel.html">Ver meus pedidos</a>
        <button type="button" class="btn btn-outline-secondary btn-lg" id="sw-min-cancel">Cancelar pedido</button>
      </div>
    </section>`;
  const cancelAll = async (redirect) => {
    if (busy) return;
    if (!window.confirm("Cancelar o(s) pedido(s)? O estoque volta para a loja.")) return;
    busy = true;
    try {
      for (const order of orders) await api.cancelOrder(order.id);
      toast("Pedido(s) cancelado(s).", "success");
      window.location.href = redirect;
    } catch (error) {
      toast(error?.message || "Não foi possível cancelar.", "danger");
    } finally { busy = false; }
  };
  document.getElementById("sw-min-pix")?.addEventListener("click", () => cancelAll("./index.html"));
  document.getElementById("sw-min-cancel")?.addEventListener("click", () => cancelAll("./painel.html"));
}

async function initCardOnline() {
  if (session.role !== "customer") {
    setMessage("Entre como cliente para acessar seus pagamentos.", "info");
    return;
  }
  if (!orderIds.length) {
    setMessage("Nenhum pedido válido foi selecionado para pagamento.", "warning");
    return;
  }
  let orders;
  try {
    orders = await Promise.all(orderIds.map((id) => api.order(id)));
  } catch (error) {
    setMessage(error?.message || "Não foi possível carregar os pedidos.", "danger");
    return;
  }
  if (orders.some((order) => order.payment_method !== "card_online" ||
      !["pending", "processing", "failed", "refused", "expired", "overdue"].includes(order.payment_status) ||
      ["cancelled", "delivered", "completed"].includes(order.status))) {
    setMessage("Os pedidos selecionados não estão pendentes para cartão online.", "warning");
    return;
  }
  const total = orders.reduce((sum, order) => sum + Number(order.total ?? order.total_amount ?? 0), 0);
  // Reavaliação antes do Asaas: pedido abaixo do mínimo não gera
  // cobrança; oferece Pix (cancelar e refazer), pedidos ou cancelar.
  const violations = orderCardMinimumViolations(orders);
  if (violations.length) {
    showCardMinimumPanel(orders, violations);
    return;
  }
  host.innerHTML = `
    <section class="sw-panel p-3 p-md-4">
      <h1 class="h5">Pagamento com cartão online</h1>
      <p class="text-muted">O pagamento será concluído em ambiente seguro do Asaas. Para carrinhos com mais de uma loja, será gerada uma cobrança por pedido, com valor mínimo de ${money(CARD_MINIMUM_AMOUNT)} por pedido.</p>
      <div class="d-flex justify-content-between mb-3"><strong>Total</strong><strong>${money(total)}</strong></div>
      <form id="sw-card-form">
        <label class="form-label" for="sw-card-cpf">CPF/CNPJ do pagador</label>
        <input id="sw-card-cpf" name="cpf_cnpj" class="form-control mb-3"
          inputmode="numeric" autocomplete="off" maxlength="18" required>
        <button class="btn btn-primary" type="submit">Gerar cobrança segura</button>
      </form>
      <div id="sw-card-links" class="mt-3"></div>
    </section>`;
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
        anchor.className = "btn btn-primary btn-sm";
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

async function init() {
  if (session.role !== "customer") {
    setMessage("Entre como cliente para acessar seus pagamentos.", "info");
    return;
  }
  if (paymentMethod === "card_online") {
    await initCardOnline();
    return;
  }
  if (checkoutId > 0) {
    await loadCheckout(false);
    return;
  }
  if (!orderIds.length) {
    setMessage("Nenhum pedido válido foi selecionado para pagamento.", "warning");
    return;
  }
  try {
    const orders = await Promise.all(orderIds.map((id) => api.order(id)));
    if (orders.some((order) => order.payment_method !== "pix" ||
        !["pending", "failed", "refused", "expired", "overdue"].includes(order.payment_status) ||
        ["cancelled", "delivered", "completed"].includes(order.status))) {
      setMessage("Todos os pedidos devem estar pendentes e selecionados para pagamento via Pix.", "warning");
      return;
    }
    showOrders(orders);
  } catch (error) {
    if (error?.status === 401) {
      session.clear?.();
      window.location.href = "./entrar.html?next=%2Fpagamento.html";
      return;
    }
    setMessage(error?.message || "Não foi possível carregar os pedidos.", "danger");
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPolling();
  else if (checkoutId > 0) loadCheckout(true);
});
window.addEventListener("pagehide", stopPolling);
init();
