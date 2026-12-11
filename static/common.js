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
function productUrl(product) { return "product.html?id=" + product.id; }
function link(label, url) { const node = element("a", label); node.href = url; return node; }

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

