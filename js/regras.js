/* ═══════════════════════════════════════════════════════════════
   SyncroWay — regras.js
   Regras de negócio puras (sem DOM), compartilhadas entre painel,
   checkout e pagamento. Espelham os lotes 1/2 do backend:
   • entrega cash/card_on_delivery não paga exige cash_received
   • estorno admin total/parcial contra o saldo (total - estornado)
   • estados novos de cobrança/pagamento com rótulo pt-BR
   • cliente cancela só pedido não pago e não enviado/entregue;
     cobrança morta/expirada é retomada gerando nova cobrança
   • cartão online: mínimo de R$ 20,00 por pedido (por loja)
   Testável isolado: tests/regras.test.mjs
   ═══════════════════════════════════════════════════════════════ */

export const CARD_MINIMUM_AMOUNT = 20;

export const OFFLINE_METHODS = new Set(["cash", "card_on_delivery"]);
export const ONLINE_METHODS = new Set(["pix", "card_online"]);

// ─── Rótulos de status (pedido, pagamento, entrega, cobrança) ──

export const STATUS_LABEL = {
  pending: "Pendente",
  processing: "Processando",
  confirmed: "Confirmado",
  scheduled: "Agendado",
  preparing: "Em preparo",
  ready: "Pronto",
  picked_up: "Coletado",
  out_for_delivery: "Em rota",
  delivered: "Entregue",
  completed: "Concluído",
  cancelled: "Cancelado",
  expired: "Expirado",
  paid: "Pago",
  held: "Retido",
  failed: "Falhou",
  refused: "Recusado",
  overdue: "Vencido",
  refunded: "Estornado",
  partially_refunded: "Estornado parcialmente",
  chargeback: "Chargeback",
  chargeback_review: "Chargeback em análise",
  gateway_review: "Em revisão no gateway",
  partial_refund_review: "Estorno parcial em revisão",
  paid_after_cancel_review: "Pago após cancelamento (revisão)",
  cancel_review: "Cancelamento em revisão",
  unknown: "Inconclusivo",
  under_review: "Em análise",
  awaiting_driver: "Aguardando motorista",
  assigned: "Atribuído",
  accepted: "Aceito",
  settled: "Liquidado",
  sent: "Enviado",
  rejected: "Rejeitado",
  withdrawn: "Retirado",
};

export const STATUS_BADGE = {
  pending: "text-bg-warning",
  processing: "text-bg-info",
  confirmed: "text-bg-info",
  scheduled: "text-bg-info",
  preparing: "text-bg-info",
  ready: "text-bg-info",
  picked_up: "text-bg-primary",
  out_for_delivery: "text-bg-primary",
  delivered: "text-bg-success",
  completed: "text-bg-success",
  cancelled: "text-bg-danger",
  expired: "text-bg-secondary",
  paid: "text-bg-success",
  held: "text-bg-warning",
  failed: "text-bg-danger",
  refused: "text-bg-danger",
  overdue: "text-bg-warning",
  refunded: "text-bg-secondary",
  partially_refunded: "text-bg-warning",
  chargeback: "text-bg-danger",
  chargeback_review: "text-bg-danger",
  gateway_review: "text-bg-warning",
  partial_refund_review: "text-bg-warning",
  paid_after_cancel_review: "text-bg-warning",
  cancel_review: "text-bg-warning",
  unknown: "text-bg-warning",
  under_review: "text-bg-warning",
  awaiting_driver: "text-bg-warning",
  assigned: "text-bg-info",
  accepted: "text-bg-info",
  settled: "text-bg-success",
  sent: "text-bg-info",
  rejected: "text-bg-danger",
  withdrawn: "text-bg-secondary",
};

/** Rótulo pt-BR; status desconhecido nunca aparece cru em inglês. */
export function statusLabel(status) {
  if (!status) return "—";
  return STATUS_LABEL[status] || "Em processamento";
}

export function statusBadgeClass(status) {
  return STATUS_BADGE[status] || "text-bg-light";
}

// ─── Estado do checkout consolidado (página de pagamento) ──────

const CHECKOUT_STATE_MESSAGE = {
  unknown:
    "A criação do pagamento ficou inconclusiva. Não gere outro Pix; solicite conciliação ao suporte.",
  gateway_review:
    "O pagamento está em revisão no gateway. Não gere outra cobrança; aguarde a conciliação ou fale com o suporte.",
  expired:
    "Esta cobrança expirou. Gere uma nova cobrança para concluir o pagamento.",
  overdue:
    "Esta cobrança venceu. Gere uma nova cobrança para concluir o pagamento.",
  cancelled:
    "Esta cobrança foi cancelada. Gere uma nova cobrança para concluir o pagamento.",
  refused:
    "A cobrança foi recusada. Gere uma nova cobrança ou escolha outra forma de pagamento.",
  chargeback:
    "Este pagamento sofreu chargeback. Entre em contato com o suporte.",
  chargeback_review:
    "Este pagamento está com chargeback em análise. Entre em contato com o suporte.",
  refunded: "Este pagamento foi estornado.",
  partially_refunded:
    "Este pagamento foi estornado parcialmente. Entre em contato com o suporte se precisar de ajuda.",
};

/** Cobrança morta: pode gerar outra (reemissão do lote 2). */
export const DEAD_CHARGE_STATES = new Set([
  "expired",
  "overdue",
  "cancelled",
  "refused",
]);

export function checkoutStateMessage(state) {
  return (
    CHECKOUT_STATE_MESSAGE[state] ||
    "Não foi possível concluir este pagamento agora. Entre em contato com o suporte se precisar de ajuda."
  );
}

// ─── Motorista: confirmação de recebimento na entrega ──────────

/**
 * Entrega offline (dinheiro/cartão na entrega) ainda não paga só
 * conclui com cash_received=true confirmado pelo motorista.
 */
export function needsCashConfirmation(order) {
  return (
    OFFLINE_METHODS.has(order?.payment_method) &&
    order?.payment_status !== "paid"
  );
}

export function cashConfirmationMessage(order, formatMoney) {
  const method =
    order?.payment_method === "card_on_delivery"
      ? "o pagamento com cartão na entrega"
      : "o dinheiro";
  const total = Number(order?.total ?? order?.total_amount);
  const amount =
    Number.isFinite(total) && total > 0 && formatMoney
      ? ` de ${formatMoney(total)}`
      : "";
  return `Você recebeu ${method}${amount} deste pedido? Só confirme se o pagamento já estiver com você.`;
}

// ─── Estorno (admin) ───────────────────────────────────────────

const cents = (value) => Math.round(Number(value || 0) * 100) / 100;

/** Saldo ainda estornável: total - já estornado (nunca negativo). */
export function refundableAmount(order) {
  const total = Number(order?.total ?? order?.total_amount ?? 0);
  const refunded = Number(order?.refunded_amount ?? 0);
  return Math.max(0, cents(total - refunded));
}

/**
 * Só admin estorna, e só pedido pago com saldo. Estorno parcial
 * mantém payment_status=paid no backend, então o saldo manda.
 */
export function canRefund(order, role) {
  return (
    role === "admin" &&
    order?.payment_status === "paid" &&
    refundableAmount(order) > 0
  );
}

/** Valida o valor digitado contra o saldo; devolve erro pt-BR ou null. */
export function refundAmountError(amount, order) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) {
    return "Informe um valor de estorno maior que zero.";
  }
  if (cents(value) > refundableAmount(order)) {
    return "Valor acima do saldo estornável deste pedido.";
  }
  return null;
}

/** Estorno offline é registro manual: motivo obrigatório. */
export function refundReasonRequired(order) {
  return OFFLINE_METHODS.has(order?.payment_method);
}

/** "12,50" / "12.50" / "1.234,56" → número; inválido → NaN. */
export function parseMoneyInput(raw) {
  const text = String(raw ?? "").trim().replace(/\s/g, "");
  if (!text) return NaN;
  const normalized = text.includes(",")
    ? text.replace(/\./g, "").replace(",", ".")
    : text;
  return Number(normalized);
}

// ─── Cliente: cancelar / retomar cobrança ──────────────────────

export const FINAL_ORDER_STATUSES = new Set([
  "cancelled",
  "delivered",
  "completed",
  "expired",
]);

const CANCELLABLE_STATUSES = new Set([
  "pending",
  "scheduled",
  "confirmed",
  "preparing",
  "ready",
]);

/**
 * Cliente cancela pedido não pago e ainda não enviado/entregue.
 * Pago não cancela sem estorno (regra do backend, 409) — por isso
 * o botão nem aparece; o caminho é o suporte/estorno.
 */
export function canCustomerCancel(order) {
  return (
    CANCELLABLE_STATUSES.has(order?.status) &&
    ["pending", "failed", "refused", "expired"].includes(
      order?.payment_status
    )
  );
}

const RESUMABLE_PAYMENT_STATUSES = new Set([
  "pending",
  "failed",
  "refused",
  "expired",
  "overdue",
]);

/**
 * Retomar = gerar nova cobrança na página de pagamento (o backend
 * substitui a cobrança morta no retry). Só método online, pedido
 * vivo e pagamento ainda não concluído.
 */
export function canResumePayment(order) {
  return (
    ONLINE_METHODS.has(order?.payment_method) &&
    !FINAL_ORDER_STATUSES.has(order?.status) &&
    RESUMABLE_PAYMENT_STATUSES.has(order?.payment_status)
  );
}

// ─── Cartão online: mínimo por pedido/loja no checkout ─────────

/**
 * groups: [{ store_name, total }] com total por loja já incluindo
 * frete. Devolve os grupos abaixo do mínimo (vazio = ok).
 */
export function cardMinimumViolations(groups, minimum = CARD_MINIMUM_AMOUNT) {
  return (groups || [])
    .filter((group) => cents(group?.total) < cents(minimum))
    .map((group) => ({
      ...group,
      total: cents(group.total),
      missing_amount: cents(minimum - cents(group.total)),
    }));
}

/** Pedidos já criados abaixo do mínimo (página de pagamento). */
export function orderCardMinimumViolations(orders) {
  return cardMinimumViolations(
    (orders || []).map((order) => ({
      store_name: order.store_name || order.code || `pedido ${order.id}`,
      code: order.code,
      order_id: order.id,
      total: order.total ?? order.total_amount ?? 0,
    }))
  );
}

/** Erro estruturado do backend (corrida/preço mudou após a pré-validação). */
export function isCardMinimumError(error) {
  return error?.code === "card_minimum_not_met" ||
    error?.data?.code === "card_minimum_not_met";
}

export function cardMinimumViolationsFromError(error) {
  const orders = error?.data?.orders;
  if (!Array.isArray(orders) || !orders.length) return [];
  return orders.map((item) => ({
    store_name: item.store_name || item.code || "loja",
    code: item.code,
    total: cents(item.amount ?? item.total),
    missing_amount: cents(
      item.missing_amount ?? CARD_MINIMUM_AMOUNT - cents(item.amount ?? item.total)
    ),
  }));
}

export function cardMinimumMessage(violations, formatMoney) {
  const fmt = formatMoney || ((v) => `R$ ${Number(v).toFixed(2)}`);
  const details = violations
    .map(
      (group) =>
        `${group.store_name || "loja"}: ${fmt(group.total)} ` +
        `(faltam ${fmt(group.missing_amount ?? CARD_MINIMUM_AMOUNT - group.total)})`
    )
    .join("; ");
  return (
    `Cartão online exige no mínimo ${fmt(CARD_MINIMUM_AMOUNT)} por pedido, ` +
    `pois é gerada uma cobrança por loja (${details}). ` +
    "Adicione itens dessa loja ou pague com Pix."
  );
}
