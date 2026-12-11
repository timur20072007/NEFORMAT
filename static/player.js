// Случайная очередь без повторов до конца круга и история прослушивания.
class ShuffleQueue {
  constructor(items, random = Math.random, current = null) {
    this.items = [...items]; this.random = random;
    this.bag = []; this.history = []; this.position = -1;
    if (current) { this.history = [current]; this.position = 0; this.bag = this.shuffle(this.items.filter(item => item.id !== current.id)); }
  }
  shuffle(items) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
  get canPrevious() { return this.position > 0; }
  next() {
    if (!this.items.length) return null;
    if (this.position < this.history.length - 1) return this.history[++this.position];
    if (!this.bag.length) {
      this.bag = this.shuffle(this.items);
      const last = this.bag.length - 1;
      if (last > 0 && this.bag[last] === this.history[this.position]) [this.bag[0], this.bag[last]] = [this.bag[last], this.bag[0]];
    }
    const track = this.bag.pop(); this.history.push(track); this.position++;
    return track;
  }
  previous() { return this.canPrevious ? this.history[--this.position] : null; }
}

async function initMusicPlayer() {
  const root = document.querySelector('#music-player'); if (!root) return;
  const audio = document.querySelector('#music-audio');
  const play = document.querySelector('#music-play');
  const previous = document.querySelector('#music-previous');
  const next = document.querySelector('#music-next');
  const volume = document.querySelector('#music-volume');
  const cover = document.querySelector('#music-cover');
  const outfit = document.querySelector('#music-outfit');
  const frame = document.querySelector('#shop-frame');
  let queue, current = null, selection = 0, libraryRequest = 0;
  // Главная управляет тем же audio в оболочке, поэтому музыка не запускается второй раз.
  function syncHomePlayer() {
    const panel = frame?.contentDocument?.querySelector('#home-music-player');
    if (!panel) return;
    const part = name => panel.querySelector('[data-music="' + name + '"]');
    if (!panel.dataset.connected) {
      panel.dataset.connected = 'true';
      for (const [name, button] of [['play', play], ['previous', previous], ['next', next]]) {
        part(name).addEventListener('click', () => button.click());
      }
      part('volume').addEventListener('input', () => {
        volume.value = part('volume').value;
        volume.dispatchEvent(new Event('input'));
      });
    }
    for (const name of ['title', 'artist', 'status']) part(name).textContent = document.querySelector('#music-' + name).textContent;
    for (const [name, control] of [['play', play], ['previous', previous], ['next', next], ['volume', volume]]) part(name).disabled = control.disabled;
    part('play').classList.toggle('shows-pause', play.classList.contains('shows-pause'));
    part('play').setAttribute('aria-label', play.getAttribute('aria-label'));
    part('volume').value = volume.value;
    part('cover').hidden = cover.hidden;
    if (!cover.hidden) { part('cover').src = cover.src; part('cover').alt = cover.alt; }
    else part('cover').removeAttribute('src');
    if (outfit.getAttribute('aria-disabled') === 'true') {
      part('outfit').removeAttribute('href'); part('outfit').setAttribute('aria-disabled', 'true'); part('outfit').tabIndex = -1;
    } else {
      part('outfit').href = outfit.href; part('outfit').removeAttribute('aria-disabled'); part('outfit').removeAttribute('tabindex');
    }
    if (root.classList.contains('is-playing')) panel.classList.add('is-playing');
    else panel.classList.remove('is-playing');
  }
  frame?.addEventListener('load', syncHomePlayer);
  function state() {
    play.classList.toggle('shows-pause', !audio.paused);
    play.setAttribute('aria-label', audio.paused ? 'Включить музыку' : 'Приостановить музыку');
    play.title = play.getAttribute('aria-label');
    if (audio.paused) root.classList.remove('is-playing');
    syncHomePlayer();
  }
  async function resume(token = selection) {
    try { await audio.play(); }
    catch (error) {
      if (token !== selection || error.name === 'AbortError') return;
      text('music-status', error.name === 'NotAllowedError' ? 'Нажми «Играть», чтобы включить музыку.' : 'Не удалось воспроизвести трек. Попробуй следующий.');
      state();
    }
  }
  function showTrack(track) {
    root.dataset.trackId = String(track.id);
    text('music-title', track.title); text('music-artist', track.artist || 'НЕФОРМАТ');
    document.querySelector('#music-title').title = track.title;
    document.querySelector('#music-artist').title = track.artist || 'НЕФОРМАТ';
    text('music-status', '');
    cover.hidden = !track.cover;
    if (track.cover) { cover.src = track.cover; cover.alt = 'Обложка: ' + track.title; }
    else cover.removeAttribute('src');
    outfit.href = productUrl({ id: track.product_id }); outfit.removeAttribute('aria-disabled'); outfit.removeAttribute('tabindex');
    previous.disabled = !queue.canPrevious; next.disabled = queue.items.length < 2;
    play.disabled = false; volume.disabled = false; state();
  }
  async function select(track, autoplay) {
    if (!track) return;
    const token = ++selection; current = track;
    audio.pause(); root.classList.remove('is-playing');
    audio.src = track.audio_url; audio.load();
    showTrack(track);
    if (autoplay) await resume(token);
  }
  play.addEventListener('click', async () => { if (!current) return; text('music-status', ''); if (audio.paused) await resume(); else audio.pause(); });
  previous.addEventListener('click', () => select(queue.previous(), !audio.paused));
  next.addEventListener('click', () => select(queue.next(), !audio.paused));
  audio.addEventListener('ended', () => select(queue.next(), true));
  audio.addEventListener('playing', () => { root.classList.add('is-playing'); state(); });
  audio.addEventListener('pause', state);
  audio.addEventListener('waiting', () => { root.classList.remove('is-playing'); syncHomePlayer(); });
  audio.addEventListener('error', () => { root.classList.remove('is-playing'); text('music-status', 'Аудиофайл недоступен. Попробуй следующий трек.'); syncHomePlayer(); });
  audio.volume = Number(volume.value) / 100;
  volume.addEventListener('input', () => { audio.volume = Number(volume.value) / 100; syncHomePlayer(); });
  cover.addEventListener('error', () => { cover.hidden = true; syncHomePlayer(); });
  async function refreshLibrary() {
    const request = ++libraryRequest;
    try {
      const result = await api('/api/tracks'); if (request !== libraryRequest) return;
      const active = current && result.items.find(track => track.id === current.id && track.audio_url === current.audio_url);
      const wasPlaying = !audio.paused;
      queue = new ShuffleQueue(result.items, Math.random, active);
      if (active) { current = active; showTrack(active); return; }
      if (result.items.length) { await select(queue.next(), wasPlaying); return; }
      selection++; current = null; audio.pause(); audio.removeAttribute('src'); audio.load();
      root.classList.remove('is-playing'); delete root.dataset.trackId; cover.hidden = true;
      for (const control of [play, previous, next, volume]) control.disabled = true;
      outfit.removeAttribute('href'); outfit.setAttribute('aria-disabled', 'true'); outfit.tabIndex = -1;
      text('music-title', 'Музыка скоро'); text('music-artist', 'Плейлист пока пуст'); text('music-status', ''); state();
    } catch (error) { if (request === libraryRequest) { text('music-status', error.message); syncHomePlayer(); } }
  }
  window.addEventListener('neformat-tracks-changed', refreshLibrary);
  await refreshLibrary();
}

if (typeof module !== 'undefined') module.exports = { ShuffleQueue };
if (typeof document !== 'undefined') initMusicPlayer();
