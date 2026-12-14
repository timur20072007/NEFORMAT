// На телефоне логотип работает как кнопка раскрытия основного меню.
function initMobileMenu() {
  const toggle = document.querySelector('#menu-toggle');
  const header = document.querySelector('.site-header');
  const menu = document.querySelector('#main-menu');
  if (!toggle || !header || !menu) return;
  function setOpen(open) {
    header.classList.toggle('menu-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', (open ? 'Закрыть' : 'Открыть') + ' меню НЕФОРМАТ');
  }
  header.classList.add('mobile-menu-ready');
  setOpen(false);
  toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
  menu.addEventListener('click', event => { if (event.target.closest('a, button')) setOpen(false); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') { setOpen(false); toggle.focus(); }
  });
  window.matchMedia('(max-width: 600px)').addEventListener('change', () => setOpen(false));
}

function onSubmit(form, handler) {
  if (!form) return;
  form.dataset.ready = "true";
  form.querySelector('button[type="submit"]').disabled = form.dataset.blocked === "true";
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled || form.dataset.blocked === "true") return;
    button.disabled = true;
    const status = form.querySelector(".status");
    if (status) status.textContent = "";
    try { await handler(); }
    catch (error) { if (status) status.textContent = error.message; }
    finally { button.disabled = form.dataset.blocked === "true"; }
  });
}

function wireNumbers(root) {
  for (const button of root.querySelectorAll("[data-step-target]")) {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.stepTarget);
      input.stepUp(Number(button.dataset.step));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
}

function renderProducts(items) {
  const list = document.querySelector("#product-list");
  const template = document.querySelector("#card-template");
  list.replaceChildren();
  for (const product of items) {
    const card = template.content.cloneNode(true);
    const image = card.querySelector("img");
    image.src = product.image; image.alt = product.name;
    card.querySelector(".category").textContent = product.category + " / " + product.sizes.join(", ");
    card.querySelector(".product-name").textContent = product.name;
    card.querySelector(".price").textContent = formatPrice(product.price);
    if (!product.in_stock) card.querySelector(".price").after(element("p", "Sold out", "sold-out"));
    for (const anchor of card.querySelectorAll("a")) anchor.href = productUrl(product);
    list.append(card);
  }
}

function filterProducts(items, filters) {
  const search = filters.search.trim().toLocaleLowerCase("ru");
  const result = items.filter(product => product.name.toLocaleLowerCase("ru").includes(search)
    && (!filters.category || product.category === filters.category)
    && (!filters.size || product.sizes.includes(filters.size))
    && (filters.min_price === "" || product.price >= Number(filters.min_price))
    && (filters.price === "" || product.price <= Number(filters.price)));
  if (filters.sort === "price-asc") result.sort((a, b) => a.price - b.price);
  if (filters.sort === "price-desc") result.sort((a, b) => b.price - a.price);
  if (filters.sort === "name") result.sort((a, b) => a.name.localeCompare(b.name, "ru"));
  return result;
}

// Порядок каталога хранится в оболочке магазина до её перезагрузки.
function randomCatalogOrder(products) {
  const ranks = window.parent.neformatCatalogRanks ??= new Map();
  for (const product of products) {
    if (!ranks.has(product.id)) ranks.set(product.id, Math.random());
  }
  return [...products].sort((a, b) => ranks.get(a.id) - ranks.get(b.id));
}

function initCatalog() {
  const list = document.querySelector("#product-list");
  if (!list) return;
  if (list.dataset.featured) {
    const productsById = new Map(appState.products.map(product => [product.id, product]));
    const featured = (appState.featuredIds ?? []).map(id => productsById.get(id)).filter(Boolean);
    list.closest('section').hidden = !featured.length;
    renderProducts(featured);
    return;
  }
  const form = document.querySelector("#filter-form");
  const catalogOrder = randomCatalogOrder(appState.products);
  for (const [name, values] of [["category", appState.products.map(p => p.category)], ["size", appState.products.flatMap(p => p.sizes)]]) {
    const select = form.elements[name];
    for (const option of [...select.options].slice(1)) option.remove();
    for (const value of new Set(values)) { const option = element("option", value); option.value = value; select.append(option); }
  }
  const category = new URLSearchParams(location.search).get("category");
  if ([...form.elements.category.options].some(option => option.value === category)) form.elements.category.value = category;
  function update() {
    const fields = form.elements;
    for (const input of [fields.min_price, fields.price]) {
      input.removeAttribute('aria-invalid');
      if (!input.validity.valid) { input.setAttribute('aria-invalid', 'true'); text('filter-status', 'Укажи цену от 0 ₽'); return; }
    }
    if (fields.min_price.value !== '' && fields.price.value !== '' && Number(fields.min_price.value) > Number(fields.price.value)) {
      for (const input of [fields.min_price, fields.price]) input.setAttribute('aria-invalid', 'true');
      text('filter-status', 'Цена «от» не должна превышать цену «до».'); return;
    }
    const selected = filterProducts(catalogOrder, Object.fromEntries(new FormData(form)));
    renderProducts(selected);
    text("filter-status", selected.length ? "Найдено: " + selected.length + " из " + appState.products.length : "Ничего не найдено. Измени условия или сбрось фильтры.");
  }
  form.addEventListener("submit", event => event.preventDefault());
  form.addEventListener("input", update); form.addEventListener("change", update);
  function changePrice(input, step) {
    const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0;
    input.value = Math.max(0, Math.round((current + step) * 100) / 100); update();
  }
  for (const button of form.querySelectorAll("[data-price-step]")) button.addEventListener("click", () => changePrice(document.getElementById(button.dataset.priceTarget), Number(button.dataset.priceStep)));
  for (const input of [form.elements.min_price, form.elements.price]) input.addEventListener("keydown", event => {
    if (["ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); changePrice(input, event.key === "ArrowUp" ? 100 : -100); }
  });
  document.querySelector("#reset-filters").addEventListener("click", () => { form.reset(); update(); });
  update();
}

async function initProduct() {
  if (!document.querySelector("#product-title")) return;
  const id = new URLSearchParams(location.search).get("id") || appState.products[0]?.id;
  if (!id) {
    document.querySelector("main").replaceChildren(element("h1", "Товар не выбран"), link("Вернуться в каталог", "catalog.html")); return;
  }
  let product;
  try { product = await api("/api/products/" + encodeURIComponent(id)); }
  catch (error) { document.querySelector("main").replaceChildren(element("h1", "Товар недоступен"), element("p", error.message), link("Вернуться в каталог", "catalog.html")); return; }
  document.title = product.name + " | НЕФОРМАТ";
  for (const [key, value] of Object.entries({ "product-title": product.name, "product-category": product.category,
    "product-code": product.category + " / NF-" + product.id, "product-price": formatPrice(product.price),
    "product-description": product.description, "product-material": product.material, "product-sizes": product.sizes.join(", "), "product-care": product.care })) text(key, value);
  document.querySelector("#material-label").hidden = !product.material;
  document.querySelector("#product-material").hidden = !product.material;
  document.querySelector("#care-section").hidden = !product.care;
  const image = document.querySelector("#product-image"); image.src = product.image; image.alt = product.name;
  const gallery = document.querySelector("#gallery-thumbs");
  product.images.forEach((url, index) => {
    const button = element("button"); button.type = "button"; button.setAttribute("aria-label", "Фото " + (index + 1)); button.setAttribute("aria-pressed", String(index === 0));
    const thumb = element("img"); thumb.src = url; thumb.alt = ""; thumb.width = 75; thumb.height = 100; button.append(thumb);
    button.addEventListener("click", () => { image.src = url; for (const item of gallery.children) item.setAttribute("aria-pressed", String(item === button)); }); gallery.append(button);
  });
  const select = document.querySelector("#product-size");
  for (const size of product.sizes) { const option = element("option", size); option.value = size; select.append(option); }
  const form = document.querySelector("#add-cart-form");
  form.dataset.blocked = String(!product.in_stock);
  document.querySelector("#product-stock").hidden = product.in_stock;
  if (!product.in_stock) {
    form.querySelector('button[type="submit"]').textContent = "Sold out";
    for (const control of form.querySelectorAll("input, select, button")) control.disabled = true;
  }
  onSubmit(form, async () => {
    if (!appState.user) { navigateShopPage("account.html?next=" + encodeURIComponent(productUrl(product))); return; }
    const cart = await api("/api/cart", "POST", { product_id: product.id, size: select.value, quantity: Number(form.elements.quantity.value) });
    updateBadge(cart); text("add-cart-status", "Добавлено в корзину");
  });
  const ranges = product.size_chart;
  document.querySelector("#size-form").hidden = !ranges.length;
  document.querySelector("#size-table").hidden = !ranges.length;
  text("size-guide", ranges.length ? "Измерь обхват и сравни с мерками этой вещи." : "Доступные размеры: " + product.sizes.join(", "));
  text("size-note", "");
  for (const row of ranges) { const tr = element("tr"); tr.append(element("th", row.size), element("td", String(row.minimum)), element("td", String(row.maximum))); document.querySelector("#size-rows").append(tr); }
  const measure = document.querySelector("#measurement");
  measure.addEventListener("input", () => text("size-result", ""));
  onSubmit(document.querySelector("#size-form"), async () => {
    const value = Number(measure.value); const match = ranges.find(row => value >= row.minimum && value <= row.maximum);
    text("size-result", match ? "Подойдёт размер: " + match.size : "В таблице нет подходящего размера. Уточни мерки у магазина.");
    if (match) select.value = match.size;
  });
  wireNumbers(document.querySelector("main"));
}

function updateBadge(cart) { text("cart-badge", cart.count ? "(" + cart.count + ")" : ""); }

function quantityControl(id, quantity) {
  const box = element("div", "", "number-control quantity-control");
  const input = element("input"); Object.assign(input, { id, type: "number", min: "1", max: "99", step: "1", value: String(quantity) }); input.setAttribute("aria-label", "Количество");
  const buttons = element("div", "", "number-buttons");
  for (const [step, label] of [[1, "Увеличить количество"], [-1, "Уменьшить количество"]]) { const button = element("button", step === 1 ? "▲" : "▼"); button.type = "button"; button.dataset.stepTarget = id; button.dataset.step = step; button.setAttribute("aria-label", label); buttons.append(button); }
  box.append(input, buttons); return box;
}

let currentCart = null;
let cartChanging = false;
async function renderCart() {
  const container = document.querySelector("#cart-items");
  if (!container) return;
  container.replaceChildren();
  if (!appState.user) { container.append(link("Войди, чтобы открыть свою корзину", "account.html?next=cart.html")); document.querySelector("#refresh-cart").hidden = true; return; }
  currentCart = await api("/api/cart"); updateBadge(currentCart);
  const checkout = document.querySelector("#checkout-form");
  const unavailable = currentCart.items.some(item => !item.available);
  checkout.dataset.blocked = String(unavailable || !currentCart.items.length);
  if (checkout.dataset.ready) checkout.querySelector('button[type="submit"]').disabled = checkout.dataset.blocked === "true";
  text("checkout-status", unavailable ? "Удали недоступные товары из корзины, чтобы оформить заказ." : "");
  text("cart-count", "Вещей: " + currentCart.count); text("cart-total", formatPrice(currentCart.total_cents / 100));
  document.querySelector("#checkout-section").hidden = !currentCart.items.length;
  if (!currentCart.items.length) container.append(element("p", "Корзина пуста. Выбери вещи в каталоге."));
  currentCart.items.forEach((item, index) => {
    const article = element("article", "", "cart-item"); const image = element("img"); image.src = item.image; image.alt = item.name;
    const imageLink = link("", productUrl(item)); imageLink.append(image);
    const info = element("div"); const title = element("h3"); title.append(link(item.name, productUrl(item)));
    const controls = quantityControl("cart-quantity-" + index, item.quantity);
    const remove = element("button", "Удалить", "secondary"); remove.type = "button";
    info.append(title, element("p", "Размер: " + item.size), element("p", formatPrice(item.price) + " × " + item.quantity + " = " + formatPrice(item.subtotal_cents / 100)));
    if (item.available) info.append(controls);
    else {
      if (!item.in_stock) info.append(element("p", "Sold out", "sold-out"));
      info.append(element("p", "Товар или размер больше недоступен. Удали позицию, чтобы оформить заказ.", "note"));
    }
    info.append(remove); article.append(imageLink, info); container.append(article);
    controls.querySelector("input").addEventListener("change", async event => {
      const input = event.target;
      if (cartChanging || !input.validity.valid || !input.value) { input.value = item.quantity; return; }
      cartChanging = true;
      try { await api("/api/cart", "PUT", { product_id: item.id, size: item.size, quantity: Number(input.value) }); await renderCart(); text("cart-status", "Количество обновлено"); }
      catch (error) { input.value = item.quantity; text("cart-status", error.message); }
      finally { cartChanging = false; }
    });
    remove.addEventListener("click", async () => {
      if (cartChanging) return;
      cartChanging = true; remove.disabled = true;
      try { await api("/api/cart/" + item.id + "?size=" + encodeURIComponent(item.size), "DELETE"); await renderCart(); text("cart-status", "Товар удалён"); }
      catch (error) { text("cart-status", error.message); remove.disabled = false; }
      finally { cartChanging = false; }
    });
    wireNumbers(article);
  });
}

function orderCard(order, admin = false) {
  const card = element("article", "", "order-card info-panel");
  card.append(element("h3", "Заказ №" + order.id + " · " + order.status), element("p", new Date(order.created_at).toLocaleString("ru-RU")));
  for (const item of order.items) card.append(element("p", item.name + " / " + item.size + " / " + item.quantity + " шт. × " + formatPrice(item.price_cents / 100)));
  card.append(element("p", "Итого: " + formatPrice(order.total_cents / 100)), element("p", order.recipient + ", " + order.phone));
  for (const [label, value] of [["Telegram", order.telegram], ["VK", order.vk]]) {
    if (!value) continue;
    const contact = element("p", label + ": ");
    const profile = link(value, value); profile.target = "_blank"; profile.rel = "noopener noreferrer";
    contact.append(profile); card.append(contact);
  }
  if (order.address) card.append(element("p", "Адрес из старого заказа: " + order.address));
  if (order.comment) card.append(element("p", order.comment));
  if (admin) {
    const select = element("select"); select.setAttribute("aria-label", "Статус заказа №" + order.id);
    for (const value of ["Новый", "Подтверждён", "Отправлен", "Завершён", "Отменён"]) { const option = element("option", value); option.value = value; select.append(option); }
    select.value = order.status;
    const button = element("button", "Изменить статус"); button.type = "button";
    const status = element("p", "", "status"); status.setAttribute("role", "status");
    button.addEventListener("click", async () => { button.disabled = true; try { await api("/api/admin/orders/" + order.id, "PUT", { status: select.value }); card.querySelector("h3").textContent = "Заказ №" + order.id + " · " + select.value; status.textContent = "Статус сохранён"; } catch (error) { status.textContent = error.message; } finally { button.disabled = false; } });
    card.append(select, button, status);
  }
  return card;
}

async function initAccount() {
  const login = document.querySelector("#login-form"); if (!login) return;
  document.querySelector("#account-loading").hidden = true;
  document.querySelector("#auth-forms").hidden = !!appState.user; document.querySelector("#profile").hidden = !appState.user;
  function showRegistration(registering) {
    document.querySelector('#login-panel').hidden = registering;
    document.querySelector('#register-panel').hidden = !registering;
    document.querySelector(registering ? '#register-name' : '#login-email').focus();
  }
  document.querySelector('#show-register').addEventListener('click', () => showRegistration(true));
  document.querySelector('#show-login').addEventListener('click', () => showRegistration(false));
  if (appState.user) {
    const logout = document.querySelector('#logout-button');
    logout.addEventListener('click', async () => {
      logout.disabled = true;
      try { await api('/api/logout', 'POST'); navigateShopPage('account.html', true); }
      catch (error) { text('logout-status', error.message); logout.disabled = false; }
    });
    text("profile-name", appState.user.name); text("profile-email", appState.user.email);
    const orders = await api("/api/orders"); const list = document.querySelector("#orders-list");
    if (!orders.items.length) list.append(element("p", "Заказов пока нет."));
    for (const order of orders.items) list.append(orderCard(order));
  }
  function afterLogin() {
    const next = new URLSearchParams(location.search).get("next");
    const route = next && shopUrl(next);
    const target = route && new URL(route, location.href);
    const allowed = target && ["/catalog.html", "/product.html", "/cart.html"].includes(target.pathname);
    navigateShopPage(allowed ? route : "account.html", true);
  }
  onSubmit(login, async () => { const result = await api("/api/login", "POST", Object.fromEntries(new FormData(login))); Object.assign(appState, result); afterLogin(); });
  const register = document.querySelector("#register-form");
  onSubmit(register, async () => {
    const values = Object.fromEntries(new FormData(register));
    if (values.password !== values.repeat) throw new Error("Пароли не совпадают");
    delete values.repeat; const result = await api("/api/register", "POST", values); Object.assign(appState, result); afterLogin();
  });
}

function initCheckout() {
  const form = document.querySelector("#checkout-form"); if (!form) return;
  let requestKey = crypto.randomUUID();
  onSubmit(form, async () => {
    if (cartChanging) throw new Error("Дождись обновления корзины");
    if (!currentCart?.items.length) throw new Error("Корзина пуста");
    if (currentCart.items.some(item => !item.available)) throw new Error("Удали недоступные товары из корзины");
    if (!form.elements.telegram.value.trim() && !form.elements.vk.value.trim()) throw new Error("Укажи ссылку хотя бы на один профиль: Telegram или VK");
    const order = await api("/api/orders", "POST", { ...Object.fromEntries(new FormData(form)), request_key: requestKey, expected_total: currentCart.total_cents, expected_revision: currentCart.revision });
    requestKey = crypto.randomUUID(); await renderCart();
    const status = document.querySelector("#cart-status"); status.replaceChildren(document.createTextNode("Заказ №" + order.id + " принят. "), link("Мои заказы", "account.html"));
    form.reset();
  });
  document.querySelector("#refresh-cart").addEventListener("click", async () => { try { await renderCart(); text("cart-status", "Корзина обновлена"); } catch (error) { text("cart-status", error.message); } });
}

function validateFeedback(values) {
  const errors = {};
  if (values.name.trim().length < 2 || values.name.trim().length > 50) errors.name = "Укажи имя от 2 до 50 символов.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) errors.email = "Укажи корректный email.";
  if (values.message.trim().length < 10 || values.message.trim().length > 1000) errors.message = "Напиши от 10 до 1000 символов.";
  return errors;
}
function initFeedback() {
  const form = document.querySelector("#feedback-form"); if (!form) return;
  onSubmit(form, async () => {
    const values = Object.fromEntries(new FormData(form)); const errors = validateFeedback(values);
    for (const name of ["name", "email", "message"]) { text(name + "-error", errors[name] || ""); form.elements[name].setAttribute("aria-invalid", errors[name] ? "true" : "false"); }
    if (Object.keys(errors).length) { form.elements[Object.keys(errors)[0]].focus(); throw new Error("Исправь отмеченные поля"); }
    const result = await api("/api/messages", "POST", values); form.reset(); text("feedback-status", "Обращение №" + result.id + " получено магазином");
  });
}

async function startSite() {
  initMobileMenu();
  try {
    const accountPage = !!document.querySelector("#login-form");
    /** @type {SessionResponse} */
    const auth = await api("/api/me");
    Object.assign(appState, auth);
    const page = location.pathname.split("/").pop();
    if (!appState.user && ["catalog.html", "product.html"].includes(page)) {
      const next = new URL(location.href);
      next.searchParams.delete("_content");
      navigateShopPage("account.html?next=" + encodeURIComponent(page + next.search + next.hash));
      return true;
    }
    if (appState.user && (page === "catalog.html" || document.querySelector("[data-featured]") ||
        (page === "product.html" && !new URLSearchParams(location.search).has("id")))) {
      /** @type {CatalogResponse} */
      const catalog = await api("/api/products");
      appState.products = catalog.items;
      appState.featuredIds = catalog.featured_ids;
    }
    if (appState.user) {
      text("account-link", appState.user.name);
      document.querySelector("#admin-link").hidden = !appState.user.is_admin;
      if (!accountPage && page !== "cart.html") api("/api/cart").then(updateBadge).catch(() => {});
    }
    if (accountPage) {
      await Promise.all([initAccount(), appState.user ? api("/api/cart").then(updateBadge) : Promise.resolve()]);
    } else {
      initCatalog(); await initProduct(); await renderCart(); initCheckout(); initFeedback();
      if (page === "catalog.html" || page === "product.html") document.querySelector("main").hidden = false;
    }
    document.dispatchEvent(new Event('neformat-ready'));
    return true;
  } catch (error) {
    const loading = document.querySelector("#account-loading"); if (loading) loading.hidden = true;
    const status = document.querySelector("#site-status"); status.hidden = false; status.textContent = error.message + ". Обнови страницу после восстановления связи.";
    return false;
  }
}
const ready = startSite();
