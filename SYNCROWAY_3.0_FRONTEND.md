# SyncroWay 3.0 — Frontend/API contract

## Implemented in this branch

- Checkout reads freight from the cart response (`stores[].delivery_fee`, with `delivery_fee` fallback) and the server-provided `total`. It no longer estimates freight from a frontend-only global setting.
- Checkout only offers methods supported by the current checkout flow: `cash` always, and `pix` when `public-config.asaas_enabled` is true. If the backend later publishes `payment_methods`, the frontend filters that list against the currently implemented methods.
- `card_on_delivery` is not a backend enum value and is not offered.
- Boleto is not offered by checkout: the current backend does not expose the boleto endpoints called by the frontend.
- The frontend does not send freight as an authoritative amount. The backend recalculates order totals.

## Backend contract verified

- `GET /cart`: returns `subtotal`, `delivery_fee`, `total`, and per-store delivery fees in `stores[]`.
- `GET /public-config`: currently returns `asaas_enabled` and `api_prefix`.
- `POST /checkout`: accepts `address`, `payment_method`, `notes`; returns `orders[]`, `subtotal`, `delivery_fee`, `discount`, and `total`.
- Consolidated Asaas checkout: `POST /payments/checkouts`, `GET /payments/checkouts/:id`, `GET /payments/checkouts/:id/pix`.
- Admin manual mark-paid: `POST /admin/orders/:id/mark-paid` (sandbox-only).
- Admin reconciliation/cancellation currently target a consolidated checkout ID, not an individual order ID.

## Known integration blockers — not represented as working features

- Frontend admin actions still call legacy per-order reconciliation/cancellation paths. Backend currently exposes consolidated-checkout paths only. Do not use those controls operationally until the UI carries a checkout ID and the contract is aligned.
- Frontend admin media-library calls have no matching backend routes in the inspected API module. The model/table alone does not provide an HTTP API.
- Boleto endpoints are not implemented in the current backend.
- The current public config does not publish a per-store freight quote; this is not needed for display because `GET /cart` already returns authoritative cart freight.

## Validation

The contract tests were updated to assert cart freight usage and the supported checkout methods. CI must complete successfully on this branch before merge. No production deployment or Neon migration is part of this change.
