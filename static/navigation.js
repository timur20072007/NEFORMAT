// Одна оболочка с музыкой; существующие HTML-разделы открываются внутри неё.
const shopPages = new Set(['index.html', 'catalog.html', 'product.html', 'cart.html', 'contacts.html', 'account.html', 'admin.html']);

function shopUrl(input, base = location.href) {
  try {
    const url = new URL(input, base), origin = new URL(base).origin;
    if (url.origin !== origin || url.username || url.password) return null;
    const page = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!shopPages.has(page)) return null;
    url.pathname = '/' + page; url.searchParams.delete('_content');
    return url.pathname + url.search + url.hash;
  } catch { return null; }
}
function contentUrl(input, base = location.href) {
  const route = shopUrl(input, base); if (!route) return null;
  const url = new URL(route, base); url.searchParams.set('_content', '1');
  return url.pathname + url.search + url.hash;
}
function navigateShopPage(input, force = false) {
  const route = shopUrl(input); if (!route) return;
  if (window.parent !== window) window.parent.postMessage({ type: 'neformat-navigate', route, force, from: shopUrl(location.href) }, location.origin);
  else if (document.querySelector('#shop-frame')) window.dispatchEvent(new CustomEvent('neformat-navigate', { detail: { route, force } }));
  else location.assign(route);
}
function notifyPlaylistChanged() {
  if (window.parent !== window) window.parent.postMessage({ type: 'neformat-tracks-changed' }, location.origin);
  else window.dispatchEvent(new Event('neformat-tracks-changed'));
}

function initShopNavigation() {
  const frame = document.querySelector('#shop-frame');
  document.addEventListener('click', event => {
    const anchor = event.target.closest('a[href]');
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || anchor.target || anchor.hasAttribute('download')) return;
    if (!shopUrl(anchor.href)) return;
    event.preventDefault(); navigateShopPage(anchor.href);
  });
  if (!frame) {
    if (window.parent === window) return;
    const announce = () => window.parent.postMessage({ type: 'neformat-page', route: shopUrl(location.href), title: document.title }, location.origin);
    window.addEventListener('load', announce);
    window.addEventListener('hashchange', announce);
    document.addEventListener('neformat-ready', announce);
    return;
  }
  let requested = shopUrl(location.href) || '/index.html';
  history.replaceState({ shop: true }, '', requested);
  function load(route, push, force = false) {
    if (!route) return;
    const sameRoute = route === shopUrl(location.href);
    requested = route;
    if (push && !sameRoute) history.pushState({ shop: true }, '', route);
    const target = contentUrl(route);
    // replace не создаёт второй истории внутри iframe: кнопкой «Назад» управляет оболочка.
    if (frame.getAttribute('src')) {
      const child = frame.contentWindow, active = new URL(child.location.href), next = new URL(target, location.href);
      if (!force && active.pathname === next.pathname && active.search === next.search && (active.hash || next.hash)) {
        // Переход к якорю сохраняет заполненные поля и выбранный размер.
        child.history.replaceState(null, '', target);
        let id = next.hash.slice(1); try { id = decodeURIComponent(id); } catch {}
        if (id) child.document.getElementById(id)?.scrollIntoView(); else child.scrollTo(0, 0);
      } else child.location.replace(target);
    } else frame.src = target;
  }
  window.addEventListener('neformat-navigate', event => load(shopUrl(event.detail.route), true, event.detail.force === true));
  window.addEventListener('popstate', () => load(shopUrl(location.href), false));
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow || !event.data) return;
    if (event.data.type === 'neformat-navigate' && event.data.from === requested) load(shopUrl(event.data.route), true, event.data.force === true);
    if (event.data.type === 'neformat-tracks-changed') window.dispatchEvent(new Event('neformat-tracks-changed'));
    if (event.data.type === 'neformat-page' && shopUrl(event.data.route) === requested && typeof event.data.title === 'string') document.title = event.data.title;
  });
  frame.addEventListener('load', () => {
    if (shopUrl(frame.contentWindow.location.href) !== requested) frame.contentWindow.location.replace(contentUrl(requested));
  });
  load(requested, false);
}

if (typeof module !== 'undefined') module.exports = { shopUrl, contentUrl };
if (typeof document !== 'undefined') initShopNavigation();
