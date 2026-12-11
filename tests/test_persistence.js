// Интеграционные проверки логики оболочки без запуска браузера и сети.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '../static', name), 'utf8');
const base = 'http://127.0.0.1:8000';

function events(target = {}) {
  const listeners = new Map();
  target.addEventListener = (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); };
  target.dispatchEvent = event => { for (const fn of listeners.get(event.type) || []) fn(event); };
  target.fire = async (type, event = {}) => { for (const fn of listeners.get(type) || []) await fn({ type, ...event }); };
  return target;
}
class TestEvent { constructor(type, options = {}) { this.type = type; Object.assign(this, options); } }

function testParentNavigation() {
  const location = new URL(base + '/account.html');
  const replacements = [], childLocation = new URL(base + '/account.html?_content=1');
  childLocation.replace = target => { replacements.push(target); childLocation.href = new URL(target, base).href; };
  const frame = { contentWindow: { location: childLocation, history: { replaceState(state, title, target) { childLocation.href = new URL(target, base).href; } },
    document: { getElementById: () => ({ scrollIntoView() {} }) }, scrollTo() {} },
    getAttribute: () => frame.initialSrc || null,
    set src(target) { this.initialSrc = target; childLocation.href = new URL(target, base).href; }, get src() { return this.initialSrc; } };
  events(frame);
  const audio = { currentTime: 42, paused: false };
  const document = events({ title: 'НЕФОРМАТ', querySelector: selector => selector === '#shop-frame' ? frame : audio });
  const window = events(); window.parent = window;
  const history = { entries: [], index: -1,
    replaceState(state, title, route) { location.href = new URL(route, base).href; if (this.index < 0) this.index = 0; this.entries[this.index] = route; },
    pushState(state, title, route) { location.href = new URL(route, base).href; this.entries.splice(++this.index); this.entries.push(route); },
    back() { location.href = new URL(this.entries[--this.index], base).href; window.dispatchEvent(new TestEvent('popstate')); },
    forward() { location.href = new URL(this.entries[++this.index], base).href; window.dispatchEvent(new TestEvent('popstate')); }
  };
  const context = vm.createContext({ document, window, history, location, URL, Event: TestEvent, CustomEvent: TestEvent, module: { exports: {} } });
  vm.runInContext(source('navigation.js'), context);
  assert.equal(frame.src, '/account.html?_content=1');
  context.navigateShopPage('account.html');
  assert.equal(replacements.at(-1), '/account.html?_content=1', 'same-route login must reload the account view');
  assert.equal(history.entries.length, 1, 'same-route refresh must not add duplicate history');
  context.navigateShopPage('catalog.html');
  window.dispatchEvent({ type: 'message', origin: base, source: frame.contentWindow, data: { type: 'neformat-navigate', route: '/cart.html', from: '/account.html' } });
  assert.equal(location.pathname, '/catalog.html', 'queued navigation from an old child page must be ignored');
  window.dispatchEvent({ type: 'message', origin: base, source: frame.contentWindow, data: { type: 'neformat-navigate', route: '/product.html?id=6#sizes', from: '/catalog.html' } });
  assert.equal(location.pathname + location.search + location.hash, '/product.html?id=6#sizes');
  assert.equal(replacements.at(-1), '/product.html?id=6&_content=1#sizes');
  history.back(); assert.equal(location.pathname, '/catalog.html'); assert.equal(replacements.at(-1), '/catalog.html?_content=1');
  history.forward(); assert.equal(location.pathname, '/product.html');
  const beforeHash = replacements.length;
  context.navigateShopPage('/product.html?id=6#main');
  history.back();
  assert.equal(replacements.length, beforeHash, 'hash navigation and back must retain the child document and form values');
  assert.equal(childLocation.hash, '#sizes');
  context.navigateShopPage('/account.html#main');
  const beforeLogin = replacements.length;
  context.navigateShopPage('/account.html', true);
  assert.equal(replacements.length, beforeLogin + 1, 'auth redirect must refresh even when only the fragment differs');
  const count = history.entries.length;
  window.dispatchEvent({ type: 'message', origin: 'https://other.example', source: frame.contentWindow, data: { type: 'neformat-navigate', route: '/cart.html' } });
  window.dispatchEvent({ type: 'message', origin: base, source: {}, data: { type: 'neformat-navigate', route: '/cart.html' } });
  assert.equal(history.entries.length, count);
  window.dispatchEvent({ type: 'message', origin: base, source: frame.contentWindow, data: { type: 'neformat-page', route: '/catalog.html', title: 'Stale page' } });
  assert.notEqual(document.title, 'Stale page');
  assert.equal(audio.currentTime, 42); assert.equal(audio.paused, false);
  assert.equal(document.querySelector('#music-audio'), audio);
  context.navigateShopPage('index.html'); context.navigateShopPage('index.html');
  assert.equal(replacements.at(-1), '/index.html?_content=1', 'logout must refresh the home view too');
}

function testChildNavigation() {
  const posts = [], location = new URL(base + '/catalog.html?_content=1');
  const document = events({ querySelector: () => null, title: 'Каталог' });
  const window = events({ parent: { postMessage: (message, origin) => posts.push({ message, origin }) } });
  const context = vm.createContext({ document, window, location, URL, Event: TestEvent, CustomEvent: TestEvent, module: { exports: {} } });
  vm.runInContext(source('navigation.js'), context);
  context.navigateShopPage('account.html?next=cart.html');
  assert.equal(posts.at(-1).message.route, '/account.html?next=cart.html');
  assert.equal(posts.at(-1).origin, base);
  context.notifyPlaylistChanged(); assert.equal(posts.at(-1).message.type, 'neformat-tracks-changed');
  window.dispatchEvent(new TestEvent('load'));
  assert.equal(posts.at(-1).message.route, '/catalog.html');
  let prevented = false;
  const anchor = { href: base + '/product.html?id=5', target: '', hasAttribute: () => false };
  document.dispatchEvent({ type: 'click', target: { closest: () => anchor }, button: 0, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(posts.at(-1).message.route, '/product.html?id=5');
}

function node() {
  const attributes = new Map(), classes = new Set();
  return events({ dataset: {}, value: '60', disabled: true, hidden: false,
    classList: { add: item => classes.add(item), remove: item => classes.delete(item), contains: item => classes.has(item), toggle(item, force) { if (force) classes.add(item); else classes.delete(item); return force; } },
    setAttribute: (name, value) => attributes.set(name, value), getAttribute: name => attributes.get(name), removeAttribute: name => attributes.delete(name) });
}
const flush = () => new Promise(resolve => setImmediate(resolve));

async function testHomeAndHeaderShareAudio() {
  const names = ['player', 'audio', 'play', 'previous', 'next', 'volume', 'cover', 'outfit', 'title', 'artist', 'status'];
  const nodes = Object.fromEntries(names.map(name => ['music-' + name, node()]));
  const makePanel = () => {
    const parts = Object.fromEntries(names.map(name => [name, node()]));
    const panel = node(); panel.querySelector = selector => parts[selector.match(/data-music="(.*?)"/)[1]];
    return { panel, parts };
  };
  let home = makePanel();
  const frame = events({ contentDocument: { querySelector: () => home.panel } });
  const document = { querySelector: selector => selector === '#shop-frame' ? frame : nodes[selector.slice(1)] || null, getElementById: id => nodes[id] || null };
  const audio = nodes['music-audio']; audio.paused = true; audio.currentTime = 0; audio.loadCount = 0;
  audio.pause = () => { audio.paused = true; audio.dispatchEvent(new TestEvent('pause')); };
  audio.play = async () => { audio.paused = false; audio.dispatchEvent(new TestEvent('playing')); };
  audio.load = () => { audio.loadCount++; audio.currentTime = 0; };
  for (const part of Object.values(nodes)) part.click = () => part.disabled ? undefined : part.fire('click');
  const library = [1, 2].map(id => ({ id, title: 'Track ' + id, artist: 'Artist', audio_url: '/uploads/' + id + '.mp3', cover: '/images/' + id + '.png', product_id: id }));
  const window = events();
  const context = vm.createContext({ document, window, Event: TestEvent, api: async () => ({ items: library }),
    productUrl: product => 'product.html?id=' + product.id, text: (id, value) => { nodes[id].textContent = value; }, module: { exports: {} } });
  vm.runInContext(source('player.js'), context); await flush();
  assert.equal(home.parts.title.textContent, nodes['music-title'].textContent, 'home must show the currently selected header track');
  assert.equal(home.parts.cover.src, nodes['music-cover'].src);
  assert.equal(home.parts.outfit.href, nodes['music-outfit'].href);
  await home.parts.play.fire('click'); await flush();
  assert.equal(audio.paused, false, 'home play must start the single persistent audio');
  assert.equal(home.panel.classList.contains('is-playing'), true);
  assert.equal(home.parts.play.classList.contains('shows-pause'), true);
  audio.currentTime = 42;
  await nodes['music-play'].fire('click');
  assert.equal(home.parts.play.classList.contains('shows-pause'), false, 'header pause must update home controls');
  assert.equal(home.panel.classList.contains('is-playing'), false);
  assert.equal(audio.currentTime, 42);
  const firstTitle = home.parts.title.textContent;
  await home.parts.next.fire('click'); await flush();
  assert.notEqual(home.parts.title.textContent, firstTitle);
  assert.equal(home.parts.title.textContent, nodes['music-title'].textContent);
  await nodes['music-previous'].fire('click');
  assert.equal(home.parts.title.textContent, firstTitle, 'header previous must update the home panel');
  home.parts.volume.value = '28'; await home.parts.volume.fire('input');
  assert.equal(audio.volume, .28); assert.equal(nodes['music-volume'].value, '28');
  nodes['music-volume'].value = '73'; await nodes['music-volume'].fire('input');
  assert.equal(home.parts.volume.value, '73');
  const loads = audio.loadCount; audio.currentTime = 37;
  home = makePanel(); await frame.fire('load');
  assert.equal(home.parts.title.textContent, firstTitle, 'returning home must reconnect to the current track');
  assert.equal(audio.loadCount, loads); assert.equal(audio.currentTime, 37);
}

async function testPlaylistRefreshKeepsAudio() {
  const ids = ['music-player', 'music-audio', 'music-play', 'music-previous', 'music-next', 'music-volume', 'music-cover', 'music-outfit', 'music-title', 'music-artist', 'music-status'];
  const nodes = Object.fromEntries(ids.map(id => [id, node()]));
  const audio = nodes['music-audio']; audio.paused = true; audio.currentTime = 0; audio.loadCount = 0;
  audio.pause = () => { audio.paused = true; audio.dispatchEvent(new TestEvent('pause')); };
  audio.load = () => { audio.loadCount++; audio.currentTime = 0; };
  audio.play = async () => { audio.paused = false; audio.dispatchEvent(new TestEvent('playing')); };
  let library = [{ id: 1, title: 'First', artist: 'Artist', audio_url: '/uploads/one.mp3', cover: '', product_id: 1 }];
  let fetchOverride = null;
  const fetch = async () => { if (fetchOverride) return fetchOverride(); return { ok: true, json: async () => ({ items: library }) }; };
  const document = { querySelector: selector => nodes[selector.slice(1)] || null, getElementById: id => nodes[id] || null };
  const window = events();
  const context = vm.createContext({ document, window, fetch, URL, AbortController, setTimeout, clearTimeout, Event: TestEvent, module: { exports: {} } });
  vm.runInContext(source('common.js'), context); vm.runInContext(source('player.js'), context);
  await flush(); await flush();
  assert.equal(audio.loadCount, 1); assert.equal(nodes['music-title'].textContent, 'First');
  await nodes['music-play'].fire('click'); audio.currentTime = 37.5; audio.volume = .23;
  library = [{ ...library[0], title: 'Renamed', product_id: 3 }, { ...library[0], id: 2, title: 'Second', audio_url: '/uploads/two.mp3' }];
  await window.fire('neformat-tracks-changed');
  assert.equal(audio.loadCount, 1, 'metadata changes must not reload current audio');
  assert.equal(audio.paused, false); assert.equal(audio.currentTime, 37.5); assert.equal(audio.volume, .23);
  assert.equal(nodes['music-title'].textContent, 'Renamed'); assert.equal(nodes['music-outfit'].href, 'product.html?id=3');
  let finishOld, finishNew, requests = 0;
  fetchOverride = () => new Promise(resolve => { if (++requests === 1) finishOld = resolve; else finishNew = resolve; });
  const oldRequest = window.fire('neformat-tracks-changed'), newRequest = window.fire('neformat-tracks-changed');
  finishNew({ ok: true, json: async () => ({ items: [{ ...library[0], title: 'Latest' }] }) }); await newRequest;
  finishOld({ ok: true, json: async () => ({ items: [{ ...library[0], title: 'Stale' }] }) }); await oldRequest;
  assert.equal(nodes['music-title'].textContent, 'Latest'); assert.equal(audio.loadCount, 1);
  fetchOverride = null; library = []; await window.fire('neformat-tracks-changed');
  assert.equal(audio.paused, true); assert.equal(nodes['music-play'].disabled, true);
  assert.equal(nodes['music-outfit'].getAttribute('aria-disabled'), 'true');
}

(async () => {
  testParentNavigation(); testChildNavigation(); await testPlaylistRefreshKeepsAudio(); await testHomeAndHeaderShareAudio();
  console.log('PASS: navigation, auth refresh, history, message validation, preserved audio, playlist races and shared home/header controls.');
})().catch(error => { console.error(error); process.exitCode = 1; });
