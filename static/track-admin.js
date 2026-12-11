// Аудио и обложки загружаются на тот же сервер, привязка хранится в SQLite.
ready.then(async started => {
  if (!started || !appState.user?.is_admin) return;
  const form = document.querySelector('#track-editor');
  const list = document.querySelector('#admin-tracks');
  const preview = document.querySelector('#track-cover-preview');
  const clearCover = document.querySelector('#track-clear-cover');
  let editing = null, audioUrl = '', cover = '', busy = false;
  function showCover() { preview.hidden = !cover; if (cover) preview.src = cover; else preview.removeAttribute('src'); clearCover.disabled = busy || !cover; }
  function lock(value) {
    busy = value;
    for (const control of form.elements) control.disabled = value;
    for (const button of list.querySelectorAll('button')) button.disabled = value;
    document.querySelector('#tracks-refresh').disabled = value;
    showCover();
  }
  function reset() {
    if (busy) return;
    editing = null; audioUrl = ''; cover = ''; form.reset(); form.elements.audio.required = true;
    text('track-editor-title', 'Добавить трек'); text('track-audio-note', 'Загрузи трек. При редактировании файл можно оставить прежним.'); text('track-editor-status', ''); showCover();
  }
  function edit(track) {
    if (busy) return;
    editing = track; audioUrl = track.audio_url; cover = track.cover;
    form.elements.title.value = track.title; form.elements.artist.value = track.artist; form.elements.product_id.value = String(track.product_id);
    form.elements.audio.value = ''; form.elements.cover.value = ''; form.elements.audio.required = false;
    text('track-editor-title', 'Изменить: ' + track.title); text('track-audio-note', 'Аудио уже загружено. Новый файл выбирай только для замены.'); text('track-editor-status', ''); showCover(); form.elements.title.focus();
  }
  async function refresh() {
    const [catalog, tracks] = await Promise.all([api('/api/admin/products'), api('/api/admin/tracks')]);
    const select = form.elements.product_id, selected = select.value;
    select.replaceChildren(); const placeholder = element('option', 'Выбери вещь'); placeholder.value = ''; select.append(placeholder);
    for (const product of catalog.items) {
      const option = element('option', product.name + (!product.active ? ' · скрыт' : !product.in_stock ? ' · Sold out' : ''));
      option.value = String(product.id); option.disabled = !product.active; select.append(option);
    }
    select.value = selected;
    list.replaceChildren();
    if (!tracks.items.length) list.append(element('p', 'Плейлист пуст. Добавь первый трек.'));
    for (const track of tracks.items) {
      const card = element('article', '', 'track-item'); card.dataset.trackId = String(track.id);
      if (track.cover) { const image = element('img'); image.src = track.cover; image.alt = 'Обложка: ' + track.title; card.append(image); }
      card.append(element('h4', track.title), element('p', track.artist || 'Исполнитель не указан'));
      if (track.product_active) { const line = element('p', 'Вещь: '); line.append(link(track.product_name, productUrl({ id: track.product_id }))); card.append(line); }
      else card.append(element('p', track.product_name + ' скрыт. Трек не играет на главной, пока не выберешь доступную вещь.', 'note'));
      const audio = element('audio'); audio.controls = true; audio.preload = 'none'; audio.src = track.audio_url; audio.setAttribute('aria-label', 'Послушать: ' + track.title); card.append(audio);
      const controls = element('p');
      const change = element('button', 'Редактировать трек'); change.type = 'button'; change.disabled = busy; change.addEventListener('click', () => edit(track));
      const remove = element('button', 'Убрать из плейлиста', 'secondary'); remove.type = 'button'; remove.disabled = busy;
      remove.addEventListener('click', async () => {
        if (busy) return; lock(true);
        try { await api('/api/admin/tracks/' + track.id, 'DELETE'); notifyPlaylistChanged(); const wasEditing = editing?.id === track.id; await refresh(); lock(false); if (wasEditing) reset(); text('track-editor-status', 'Трек убран из плейлиста'); }
        catch (error) { text('track-editor-status', error.message); }
        finally { lock(false); }
      });
      controls.append(change, remove); card.append(controls); list.append(card);
    }
  }
  clearCover.addEventListener('click', () => { if (busy) return; cover = ''; form.elements.cover.value = ''; showCover(); });
  document.querySelector('#track-new').addEventListener('click', reset);
  document.querySelector('#tracks-refresh').addEventListener('click', async () => { if (busy) return; reset(); lock(true); try { await refresh(); } catch (error) { text('track-editor-status', error.message); } finally { lock(false); } });
  document.addEventListener('catalog-updated', async () => { if (busy) return; try { await refresh(); } catch (error) { text('track-editor-status', error.message); } });
  onSubmit(form, async () => {
    lock(true);
    try {
      const fields = form.elements, audio = fields.audio.files[0], image = fields.cover.files[0];
      if (audio) {
        if (audio.size > 25 * 1024 * 1024) throw new Error('Аудиофайл должен быть не больше 25 МБ');
        text('track-editor-status', 'Загружаем аудио…');
        const data = new FormData(); data.append('file', audio);
        audioUrl = (await api('/api/admin/audio', 'POST', data)).audio_url;
        fields.audio.value = ''; fields.audio.required = false;
      }
      if (!audioUrl) throw new Error('Выбери аудиофайл');
      if (image) {
        if (image.size > 8 * 1024 * 1024) throw new Error('Обложка должна быть не больше 8 МБ');
        text('track-editor-status', 'Загружаем обложку…');
        const data = new FormData(); data.append('files', image);
        cover = (await api('/api/admin/images', 'POST', data)).images[0]; fields.cover.value = ''; showCover();
      }
      const data = { title: fields.title.value, artist: fields.artist.value, product_id: Number(fields.product_id.value), audio_url: audioUrl, cover, version: editing?.version || null };
      const result = await api(editing ? '/api/admin/tracks/' + editing.id : '/api/admin/tracks', editing ? 'PUT' : 'POST', data);
      notifyPlaylistChanged();
      editing = result; text('track-editor-title', 'Изменить: ' + result.title); text('track-audio-note', 'Аудио уже загружено. Новый файл выбирай только для замены.');
      await refresh(); text('track-editor-status', 'Трек сохранён');
    } finally { lock(false); }
  });
  try { await refresh(); } catch (error) { text('track-editor-status', error.message); }
});
