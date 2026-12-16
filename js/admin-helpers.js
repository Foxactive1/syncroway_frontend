/* Helpers puros da Etapa 1 do painel administrativo.
   Sem DOM: testáveis em Node (tests/admin-helpers.test.mjs). */

export const ADDRESS_NOT_INFORMED = "Endereço não informado";

const ADDRESS_KEYS = {
  street: ["street", "logradouro", "rua", "address", "endereco", "endereço"],
  number: ["number", "numero", "número", "num"],
  complement: ["complement", "complemento"],
  neighborhood: ["neighborhood", "bairro", "district"],
  city: ["city", "cidade"],
  state: ["state", "uf", "estado"],
  zipcode: ["zipcode", "zip_code", "cep", "postal_code"],
};

function cleanPart(value) {
  if (value == null) return "";
  const text = String(value).trim();
  if (!text || /^(null|none|undefined|nan)$/i.test(text)) return "";
  return text;
}

function pick(obj, keys) {
  for (const key of keys) {
    const value = cleanPart(obj?.[key]);
    if (value) return value;
  }
  return "";
}

function composeAddress(obj) {
  const street = pick(obj, ADDRESS_KEYS.street);
  const number = pick(obj, ADDRESS_KEYS.number);
  const complement = pick(obj, ADDRESS_KEYS.complement);
  const neighborhood = pick(obj, ADDRESS_KEYS.neighborhood);
  const city = pick(obj, ADDRESS_KEYS.city);
  const state = pick(obj, ADDRESS_KEYS.state);
  const zipcode = pick(obj, ADDRESS_KEYS.zipcode);

  const line1 = [street, number].filter(Boolean).join(", ");
  const cityState = [city, state].filter(Boolean).join("/");
  const parts = [line1, complement, neighborhood, cityState,
                 zipcode ? `CEP ${zipcode}` : ""].filter(Boolean);
  return parts.join(" · ");
}

/** Extrai campos de um dicionário Python/JSON gravado como texto. */
function parseAddressText(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed;
  } catch { /* tenta o formato Python abaixo */ }
  const obj = {};
  const pattern = /['"]([a-zA-Z_À-ÿ]+)['"]\s*:\s*(?:['"]([^'"]*)['"]|(\d[\d.-]*))/g;
  for (const match of text.matchAll(pattern)) {
    obj[match[1]] = match[2] ?? match[3];
  }
  return Object.keys(obj).length ? obj : null;
}

/**
 * Nunca devolve NULL nem dicionário/JSON cru para a tela.
 * Aceita objeto, texto simples ou dicionário serializado (legado).
 */
export function formatAddress(value) {
  if (value && typeof value === "object") {
    return composeAddress(value) || ADDRESS_NOT_INFORMED;
  }
  const text = cleanPart(value);
  if (!text) return ADDRESS_NOT_INFORMED;
  if (/^[{\[]/.test(text)) {
    const parsed = parseAddressText(text);
    const composed = parsed ? composeAddress(parsed) : "";
    return composed || ADDRESS_NOT_INFORMED;
  }
  return text;
}

/**
 * Estado do botão Liquidar a partir de can_settle/settle_blocked_reason
 * do backend. Sem can_settle (backend antigo), só libera com pagamento
 * confirmado conhecido; na dúvida, bloqueia com motivo visível.
 */
export function settleState(row = {}) {
  if (row.can_settle === true) return { enabled: true, reason: "" };
  if (row.can_settle === false) {
    return {
      enabled: false,
      reason: cleanPart(row.settle_blocked_reason || row.reason) ||
        "Liquidação indisponível no momento",
    };
  }
  if (row.status === "settled") {
    return { enabled: false, reason: "já liquidada" };
  }
  if (row.order_payment_status === "paid" && row.status === "pending") {
    return { enabled: true, reason: "" };
  }
  return {
    enabled: false,
    reason: "pedido ainda não foi pago pelo cliente",
  };
}

/** Parâmetros da rota GET /admin/transactions (limit+1 detecta próxima página). */
export function transactionParams({ page = 0, pageSize = 50, status = "",
                                    type = "", orderId = "" } = {}) {
  const params = { limit: pageSize + 1, offset: page * pageSize };
  if (cleanPart(status)) params.status = cleanPart(status);
  if (cleanPart(type)) params.type = cleanPart(type);
  const order = cleanPart(orderId);
  if (order) params.order_id = order;
  return params;
}

export const PAYMENT_METHOD_LABEL = {
  cash: "Dinheiro na entrega",
  pix: "Pix",
  card_online: "Cartão online",
  card_on_delivery: "Cartão na entrega",
};

export function paymentMethodLabel(method) {
  return PAYMENT_METHOD_LABEL[method] || cleanPart(method) ||
    "Não informado";
}
