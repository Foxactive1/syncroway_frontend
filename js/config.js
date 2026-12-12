/* ═══════════════════════════════════════════════════════════════
   SyncroWay — config.js
   Boot config: resolve API base URL e ícones de categoria.
   A API Flask registra suas rotas sob /api; o sufixo é normalizado
   aqui também, como defesa para variáveis do Vercel sem o caminho.
   ═══════════════════════════════════════════════════════════════ */

const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);

function readLocalOverride() {
  if (!isLocal) return null;
  try {
    return localStorage.getItem("syncroway_api");
  } catch {
    return null;
  }
}

const fallback = isLocal
  ? "http://127.0.0.1:5000/api"
  : `${window.location.origin}/api`;

const configured = readLocalOverride() || window.SYNCROWAY_API || null;
const raw = configured || fallback;

let parsedUrl;
try {
  parsedUrl = new URL(raw, window.location.origin);
} catch {
  if (isLocal) {
    throw new Error(`SYNCROWAY_API inválido: "${raw}"`);
  }
  console.error(
    `[config] SYNCROWAY_API inválido: "${raw}". Usando fallback same-origin.`
  );
  parsedUrl = new URL(fallback, window.location.origin);
}

if (!isLocal && parsedUrl.protocol !== "https:") {
  console.error(
    `[config] API pública exige HTTPS. Recebido: "${parsedUrl.href}". ` +
      "Usando fallback same-origin."
  );
  parsedUrl = new URL(fallback, window.location.origin);
}

if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
  if (isLocal) throw new Error("SYNCROWAY_API não pode conter credenciais, query ou fragmento.");
  console.error("[config] SYNCROWAY_API contém componentes não permitidos. Usando fallback.");
  parsedUrl = new URL(fallback, window.location.origin);
}

const apiPath = parsedUrl.pathname.replace(/\\/+$/, "");
if (!apiPath || apiPath === "/") {
  parsedUrl.pathname = "/api";
} else if (apiPath !== "/api") {
  if (isLocal) {
    throw new Error(`SYNCROWAY_API deve apontar para a raiz do host ou terminar em /api (recebido: ${apiPath}).`);
  }
  console.error(`[config] Caminho de API inesperado "${apiPath}". Usando fallback /api.`);
  parsedUrl = new URL(fallback, window.location.origin);
}

export const API_BASE = parsedUrl.href.replace(/\\/$/, "");

export const CATEGORY_ICONS = Object.freeze({
  alimentacao: "bi-egg-fried",
  "veterinaria-pet": "bi-heart-pulse",
  eletronicos: "bi-phone",
  mercado: "bi-cart4",
  servicos: "bi-tools",
  "casa-manutencao": "bi-house",
  automotivo: "bi-car-front",
  moda: "bi-bag-heart",
  beleza: "bi-scissors",
});
