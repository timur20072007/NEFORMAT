// Небольшой клиент API. Источник товаров и корзины — SQLite на сервере.
const appState = { user: null, csrf: null, products: [] };

function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function text(id, value) { const node = document.getElementById(id); if (node) node.textContent = value; }
function formatPrice(value) { return Number(value).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ₽"; }
function productUrl(product) { return "product.html?id=" + encodeURIComponent(product.id); }
function link(label, url) { const node = element("a", label); node.href = url; return node; }

/**
 * @typedef {string} Uid UUID v4, передаётся как строка.
 * @typedef {{email: string, password: string}} LoginRequest
 * @typedef {LoginRequest & {name: string}} RegisterRequest
 * @typedef {{id: Uid, name: string, email: string, is_admin: boolean}} UserResponse
 * @typedef {{user: UserResponse|null, csrf: string|null}} SessionResponse
 * @typedef {{size: string, minimum: number, maximum: number}} SizeRange
 * @typedef {{name: string, category: string, price: string|number, description: string, material: string, care: string, sizes: string[], images: string[], size_chart: SizeRange[], active: boolean, in_stock: boolean, version: number|null}} ProductRequest
 * @typedef {ProductRequest & {id: Uid, price: number, price_cents: number, version: number, image: string, alt: string}} ProductResponse
 * @typedef {{items: ProductResponse[], featured_ids: Uid[]}} CatalogResponse
 * @typedef {{product_id: Uid, size: string, quantity: number}} CartRequest
 * @typedef {ProductResponse & {size: string, quantity: number, available: boolean, subtotal_cents: number}} CartItemResponse
 * @typedef {{items: CartItemResponse[], total_cents: number, count: number, revision: string}} CartResponse
 * @typedef {{title: string, artist: string, audio_url: string, cover: string, product_id: Uid, version: number|null}} TrackRequest
 * @typedef {TrackRequest & {id: Uid, product_name: string, product_active: boolean, active: boolean, version: number}} TrackResponse
 * @typedef {Omit<TrackResponse, "product_name">} PublicTrackResponse
 * @typedef {{items: PublicTrackResponse[]}} TracksResponse
 * @typedef {{items: TrackResponse[]}} AdminTracksResponse
 * @typedef {{request_key: string, recipient: string, phone: string, telegram: string, vk: string, comment: string, expected_total: number, expected_revision: string}} CheckoutRequest
 * @typedef {{id: Uid|null, name: string, size: string, quantity: number, price_cents: number, image: string}} OrderItemResponse
 * @typedef {{id: Uid, recipient: string, phone: string, address: string, telegram: string, vk: string, comment: string, items: OrderItemResponse[], total_cents: number, status: string, created_at: string}} OrderResponse
 * @typedef {{name: string, email: string, topic: string, message: string}} FeedbackRequest
 * @typedef {{id: Uid, message: string}} FeedbackResponse
 * @typedef {{id: Uid, body: string, posted_at: number, url: string, approved: boolean}} ReviewResponse
 * @typedef {{items: ReviewResponse[], group_url: string, configured: boolean}} ReviewsResponse
 * @typedef {{detail: string}} ErrorResponse
 */

/**
 * @param {string} path
 * @param {"GET"|"POST"|"PUT"|"DELETE"} [method]
 * @param {LoginRequest|RegisterRequest|CartRequest|ProductRequest|TrackRequest|CheckoutRequest|FeedbackRequest|{ids: Uid[]}|{status: string}|{approved: boolean}|FormData} [body]
 * @returns {Promise<unknown>}
 */
async function api(path, method = "GET", body) {
  const headers = {};
  if (appState.csrf) headers["X-CSRF-Token"] = appState.csrf;
  if (body && !(body instanceof FormData)) { headers["Content-Type"] = "application/json"; body = JSON.stringify(body); }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(path, { method, headers, body, signal: controller.signal, credentials: "same-origin" });
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Не удалось выполнить действие");
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Сервер долго не отвечает. Повтори действие");
    if (error instanceof TypeError) throw new Error("Не удалось связаться с сервером");
    throw error;
  } finally { clearTimeout(timer); }
}

