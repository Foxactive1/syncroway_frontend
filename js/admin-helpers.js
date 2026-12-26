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
  return cleanDisplayText(text) || ADDRESS_NOT_INFORMED;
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
  return PAYMENT_METHOD_LABEL[method] || "Não informado";
}

// ─── Cards do painel: rótulos e formatação pt-BR ───────────────

/** Remove NULL/None/undefined soltos de textos legados. */
export function cleanDisplayText(value) {
  if (value == null) return "";
  return String(value)
    .replace(/\b(?:null|none|undefined|nan)\b/gi, " ")
    .replace(/\s*[,·]\s*(?=[,·]|$)/g, "")
    .replace(/^\s*[,·]\s*/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export const FIELD_LABEL = {
  id: "Nº", order_id: "Pedido", code: "Código", status: "Status",
  payment_status: "Pagamento", payment_method: "Método de pagamento",
  total: "Total", total_amount: "Total", subtotal: "Subtotal",
  amount: "Valor", price: "Preço", fee: "Taxa de entrega",
  delivery_fee: "Taxa de entrega", delivery_address: "Endereço de entrega",
  address: "Endereço", created_at: "Criado em", updated_at: "Atualizado em",
  delivered_at: "Entregue em", scheduled_at: "Agendado para",
  name: "Nome", title: "Título", product_name: "Produto",
  stock: "Estoque", minimum_stock: "Estoque mínimo",
  stock_status: "Situação do estoque", inventory_value: "Valor em estoque",
  active: "Situação", type: "Tipo", beneficiary: "Beneficiário",
  quantity: "Quantidade", stock_before: "Estoque antes",
  stock_after: "Estoque depois", reason: "Motivo",
  pricing_model: "Modelo de preço", duration_minutes: "Duração (min)",
  modality: "Modalidade", driver: "Motorista", store: "Loja",
  customer: "Cliente", servico: "Serviço", cliente: "Cliente",
  quando: "Quando", notas: "Notas", email: "E-mail", phone: "Telefone",
  role: "Perfil", category: "Categoria", city: "Cidade", state: "UF",
  products: "Produtos", services: "Serviços", orders: "Pedidos",
  low_stock: "Estoque baixo", revenue: "Receita",
  today: "Hoje", period: "Período", completed_in_period: "Entregas no período",
  total_earnings: "Ganhos totais", count: "Quantidade",
  services_count: "Serviços", pending_appointments: "Agendamentos pendentes",
  completed_appointments: "Agendamentos concluídos",
};

/** Rótulo pt-BR do campo; chave desconhecida nunca aparece crua. */
export function fieldLabel(key) {
  return FIELD_LABEL[key] || "Detalhe";
}

export const TRANSACTION_TYPE_LABEL = {
  commission: "Comissão", store_receivable: "Repasse à loja",
  provider_receivable: "Repasse ao prestador",
  driver_receivable: "Repasse ao motorista",
  delivery_fee: "Taxa de entrega", refund: "Estorno",
  purchase: "Compra (entrada)", return_in: "Devolução do cliente (entrada)",
  return_out: "Devolução ao fornecedor (saída)",
  loss: "Perda / avaria / vencimento (saída)",
  internal_use: "Consumo interno (saída)", sale: "Venda (saída)",
  adjustment: "Ajuste de estoque",
};

export function transactionTypeLabel(type) {
  return TRANSACTION_TYPE_LABEL[type] || "Outro lançamento";
}

export const BENEFICIARY_LABEL = {
  driver: "Motorista", store: "Loja", platform: "Plataforma",
  provider: "Prestador", customer: "Cliente",
};

export function beneficiaryLabel(beneficiary) {
  if (beneficiary && typeof beneficiary === "object") {
    return cleanDisplayText(beneficiary.name) || "Não identificado";
  }
  const key = cleanPart(beneficiary);
  if (!key) return "Não identificado";
  return BENEFICIARY_LABEL[key] ||
    (/^[a-z]+(?:_[a-z]+)*$/.test(key) ? "Outro beneficiário" : cleanDisplayText(key));
}

const VALUE_LABEL = {
  fixed: "Preço fixo", hourly: "Por hora", per_hour: "Por hora",
  per_session: "Por sessão", session: "Por sessão", package: "Pacote",
  online: "Online", remote: "Remoto", in_person: "Presencial",
  presential: "Presencial", hybrid: "Híbrido", at_home: "Em domicílio",
  ok: "Normal", normal: "Normal", low: "Baixo", critical: "Crítico",
  out_of_stock: "Sem estoque", in_stock: "Em estoque",
};

/** Valor enumerado conhecido em pt-BR; desconhecido vira texto limpo. */
export function enumValueLabel(value) {
  const key = cleanPart(value);
  if (!key) return "—";
  return VALUE_LABEL[key] ||
    (/^[a-z]+(?:_[a-z]+)*$/.test(key) ? "Outro" : cleanDisplayText(key));
}

const MONEY_FIELDS = new Set([
  "total", "total_amount", "subtotal", "amount", "price", "fee",
  "delivery_fee", "inventory_value", "revenue", "discount_amount",
  "refunded_amount", "unit_price", "total_price",
]);
export const isMoneyField = (key) => MONEY_FIELDS.has(key);
export const isDateField = (key) => /_at$/.test(String(key || ""));

/** Data pt-BR; inválida/ausente vira —, nunca ISO cru. */
export function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", {
    dateStyle: "short", timeStyle: "short",
  });
}
