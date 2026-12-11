// Управление ассортиментом доступно только администратору; сервер проверяет роль.
ready.then(async started => {
  if (!started) return;
  if (!appState.user?.is_admin) { text("admin-status", "Войди под аккаунтом администратора."); return; }
  document.querySelector("#admin-content").hidden = false;
  const form = document.querySelector("#product-editor");
  let editing = null;
  let images = [];
  let editorBusy = false;
  const categoryChoice = form.elements.category_choice;
  function syncCategoryField() {
    const creating = categoryChoice.value === 'new';
    form.elements.category.hidden = !creating;
    document.querySelector('#new-category-label').hidden = !creating;
    form.elements.category.required = creating;
    form.elements.category.disabled = editorBusy || !creating;
    if (!creating) form.elements.category.value = categoryChoice.value.slice(9);
  }
  function updateCategories(products) {
    const value = form.elements.category.value;
    const creating = categoryChoice.value === 'new' && editing?.category !== value;
    const categories = [...new Set(products.map(product => product.category))].sort((a,b) => a.localeCompare(b,'ru'));
    categoryChoice.replaceChildren();
    const empty = element('option', 'Выбери категорию'); empty.value = ''; categoryChoice.append(empty);
    for (const category of categories) { const option = element('option', category); option.value = 'category:' + category; categoryChoice.append(option); }
    const add = element('option', '＋ Создать новую'); add.value = 'new'; categoryChoice.append(add);
    categoryChoice.value = creating ? 'new' : categories.includes(value) ? 'category:' + value : value ? 'new' : '';
    syncCategoryField();
  }
  categoryChoice.addEventListener('change', () => {
    if (categoryChoice.value === 'new') form.elements.category.value = '';
    syncCategoryField();
    if (categoryChoice.value === 'new') form.elements.category.focus();
  });

  function lockEditor(busy) {
    editorBusy = busy;
    for (const control of form.elements) control.disabled = busy;
    syncCategoryField();
    if (!busy) renderImages();
  }

  function renderImages() {
    const list = document.querySelector("#editor-images"); list.replaceChildren();
    images.forEach((url, index) => {
      const item = element("div", "", "editor-image"); const image = element("img"); image.src = url; image.alt = "Фото " + (index + 1); image.width = 75; image.height = 100;
      const cover = element("button", index === 0 ? "Обложка" : "Сделать обложкой", "secondary"); cover.type = "button"; cover.disabled = index === 0;
      cover.addEventListener("click", () => { images = [url, ...images.filter((_, number) => number !== index)]; renderImages(); });
      const remove = element("button", "Убрать", "secondary"); remove.type = "button";
      remove.addEventListener("click", () => { images.splice(index, 1); renderImages(); }); item.append(image, cover, remove); list.append(item);
    });
    if (editorBusy) for (const button of list.querySelectorAll("button")) button.disabled = true;
  }
  function reset() {
    if (editorBusy) return;
    editing = null; images = []; form.reset(); syncCategoryField(); renderImages(); text("editor-title", "Добавить товар"); text("editor-status", "");
  }
  function edit(product, afterSave = false) {
    if (editorBusy && !afterSave) return;
    editing = product;
    for (const name of ["name", "category", "price", "description", "material", "care"]) form.elements[name].value = product[name];
    categoryChoice.value = [...categoryChoice.options].some(option => option.value === 'category:' + product.category) ? 'category:' + product.category : 'new';
    syncCategoryField();
    form.elements.sizes.value = product.sizes.join(", ");
    form.elements.chart.value = product.size_chart.map(row => [row.size, row.minimum, row.maximum].join("; ")).join("\n");
    form.elements.active.checked = product.active; form.elements.in_stock.checked = product.in_stock;
    form.elements.files.value = ""; images = [...product.images]; renderImages(); text("editor-title", "Изменить: " + product.name); text("editor-status", ""); form.elements.name.focus();
  }
  async function upload() {
    const files = [...form.elements.files.files];
    if (!files.length) return;
    if (images.length + files.length > 12) throw new Error("Не более 12 фотографий на товар");
    if (files.some(file => file.size > 8 * 1024 * 1024)) throw new Error("Фотография должна быть не больше 8 МБ");
    const data = new FormData(); for (const file of files) data.append("files", file);
    text("editor-status", "Загружаем фотографии…");
    const result = await api("/api/admin/images", "POST", data); images.push(...result.images); form.elements.files.value = ""; renderImages();
  }
  const uploadButton = document.querySelector("#upload-images");
  uploadButton.addEventListener("click", async () => {
    lockEditor(true);
    try { await upload(); text("editor-status", "Фотографии загружены. Сохрани товар, чтобы применить изменения."); }
    catch (error) { text("editor-status", error.message); }
    finally { lockEditor(false); }
  });
  document.querySelector("#new-product").addEventListener("click", reset);
  onSubmit(form, async () => {
    lockEditor(true);
    try {
      await upload();
      if (!images.length) throw new Error("Добавь хотя бы одну фотографию");
      const fields = form.elements;
      const sizeChart = fields.chart.value.trim() ? fields.chart.value.trim().split("\n").map(line => {
        const parts = line.split(";").map(value => value.trim());
        if (parts.length !== 3 || !parts[1] || !parts[2] || !Number.isFinite(Number(parts[1])) || !Number.isFinite(Number(parts[2]))) throw new Error("Мерки: каждая строка должна иметь вид M; 94; 101");
        return { size: parts[0], minimum: Number(parts[1]), maximum: Number(parts[2]) };
      }) : [];
      const data = { name: fields.name.value, category: fields.category.value, price: fields.price.value,
        description: fields.description.value, material: fields.material.value, care: fields.care.value,
        sizes: fields.sizes.value.split(",").map(value => value.trim()).filter(Boolean), images,
        size_chart: sizeChart, active: fields.active.checked, in_stock: fields.in_stock.checked, version: editing?.version || null };
      const result = await api(editing ? "/api/admin/products/" + editing.id : "/api/admin/products", editing ? "PUT" : "POST", data);
      notifyPlaylistChanged(); edit(result, true); text("editor-status", "Товар сохранён"); await loadProducts();
    } finally { lockEditor(false); }
  });
  let products = [], productPage = 1;
  const productsPerPage = 20;
  const search = document.querySelector('#admin-product-search');
  const pageSelect = document.querySelector('#admin-products-page');
  const featuredSearch = document.querySelector('#featured-search');
  const featuredList = document.querySelector('#featured-list');
  const saveFeatured = document.querySelector('#save-featured');
  let selection = new Set();
  let selectionChanged = false;
  let savingSelection = false;

  function updateFeaturedControls() {
    text('featured-count', 'Выбрано: ' + selection.size);
    saveFeatured.disabled = savingSelection || !selectionChanged;
  }

  function renderFeatured() {
    const query = featuredSearch.value.trim().toLocaleLowerCase('ru');
    const matches = products.filter(product => product.active &&
      [product.name, product.category].some(value => value.toLocaleLowerCase('ru').includes(query)));
    featuredList.replaceChildren();
    for (const product of matches) {
      const label = element('label', '', 'checkbox-label');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selection.has(product.id);
      checkbox.disabled = savingSelection;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selection.add(product.id);
        else selection.delete(product.id);
        selectionChanged = true;
        text('featured-status', '');
        updateFeaturedControls();
      });
      label.append(checkbox, element('span', product.name + ' · ' + product.category));
      featuredList.append(label);
    }
    if (!matches.length) featuredList.append(element('p', 'Товары не найдены.'));
    updateFeaturedControls();
  }

  featuredSearch.addEventListener('input', renderFeatured);
  saveFeatured.addEventListener('click', async () => {
    savingSelection = true;
    renderFeatured();
    try {
      const result = await api('/api/admin/featured', 'PUT', {ids: [...selection]});
      selection = new Set(result.featured_ids);
      selectionChanged = false;
      text('featured-status', 'Подборка сохранена.');
    } catch (error) {
      text('featured-status', error.message);
    } finally {
      savingSelection = false;
      renderFeatured();
    }
  });

  function renderProducts() {
    const list = document.querySelector('#admin-products'); list.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase('ru');
    const filtered = products.filter(product => [product.name, product.category, String(product.id)].some(value => value.toLocaleLowerCase('ru').includes(query)));
    const pages = Math.max(1, Math.ceil(filtered.length / productsPerPage));
    productPage = Math.min(productPage, pages);
    pageSelect.replaceChildren();
    for (let page = 1; page <= pages; page++) {
      const option = element('option', page + ' из ' + pages); option.value = String(page); pageSelect.append(option);
    }
    pageSelect.value = String(productPage); pageSelect.disabled = !filtered.length;
    document.querySelector('#admin-products-prev').disabled = productPage === 1;
    document.querySelector('#admin-products-next').disabled = productPage === pages;
    const offset = (productPage - 1) * productsPerPage;
    text('admin-products-count', filtered.length ? 'Показано ' + (offset + 1) + '–' + Math.min(offset + productsPerPage, filtered.length) + ' из ' + filtered.length : 'Товары не найдены');
    if (!filtered.length) list.append(element('p', 'Попробуй изменить запрос.'));
    for (const product of filtered.slice(offset, offset + productsPerPage)) {
      const card = element("article", "", "admin-product info-panel"); const image = element("img"); image.src = product.image; image.alt = product.name; image.width = 75; image.height = 100;
      const info = element("div"); info.append(element("h3", product.name), element("p", formatPrice(product.price) + " · " + product.sizes.join(", ") + " · " + (product.active ? "В каталоге" : "Скрыт")));
      info.append(element("p", product.in_stock ? "В наличии" : "Sold out", product.in_stock ? "" : "sold-out"));
      const editButton = element("button", "Редактировать"); editButton.type = "button"; editButton.addEventListener("click", () => edit(product)); info.append(editButton);
      if (product.active) {
        const hide = element("button", "Скрыть из продажи", "secondary"); hide.type = "button";
        hide.addEventListener("click", async () => { hide.disabled = true; try { await api("/api/admin/products/" + product.id, "DELETE"); notifyPlaylistChanged(); await loadProducts(); text("admin-status", "Товар скрыт. Старые заказы сохранены."); } catch (error) { text("admin-status", error.message); hide.disabled = false; } }); info.append(hide);
      }
      card.append(image, info); list.append(card);
    }
    list.scrollTop = 0;
  }
  search.addEventListener('input', () => { productPage = 1; renderProducts(); });
  pageSelect.addEventListener('change', () => { productPage = Number(pageSelect.value); renderProducts(); });
  document.querySelector('#admin-products-prev').addEventListener('click', () => { productPage--; renderProducts(); });
  document.querySelector('#admin-products-next').addEventListener('click', () => { productPage++; renderProducts(); });
  async function loadProducts() {
    const result = await api('/api/admin/products'); products = result.items;
    const active = new Set(products.filter(product => product.active).map(product => product.id));
    if (!selectionChanged) selection = new Set(result.featured_ids ?? []);
    else selection = new Set([...selection].filter(id => active.has(id)));
    renderFeatured();
    updateCategories(products); renderProducts();
    document.dispatchEvent(new Event('catalog-updated'));
  }
  try {
    await loadProducts();
    const orders = await api("/api/admin/orders"); const orderList = document.querySelector("#admin-orders");
    if (!orders.items.length) orderList.append(element("p", "Заказов пока нет."));
    for (const order of orders.items) orderList.append(orderCard(order, true));
    const messages = await api("/api/admin/messages"); const messageList = document.querySelector("#admin-messages");
    if (!messages.items.length) messageList.append(element("p", "Обращений пока нет."));
    for (const item of messages.items) { const card = element("article", "", "info-panel order-card"); card.append(element("h3", "Обращение №" + item.id + " · " + item.topic), element("p", item.name + " · " + item.email), element("p", item.message)); messageList.append(card); }
  } catch (error) { text("admin-status", error.message); }
});
