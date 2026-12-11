(() => {
  const feed = document.querySelector('#telegram-reviews');
  const admin = document.querySelector('#review-moderation');
  if (!feed && !admin) return;

  function reviewCard(review, showSource = false) {
    const card = element('article', '', 'review-card');
    const postedAt = new Date(review.posted_at * 1000);
    const date = postedAt.toLocaleDateString('ru-RU');
    card.append(element('p', review.body));
    if (!showSource) {
      const time = element('time', date, 'review-date');
      time.dateTime = postedAt.toISOString();
      card.append(time);
      return card;
    }
    const source = link(date + ' · Оригинал в Telegram', review.url);
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    card.append(source);
    return card;
  }

  if (feed) {
    async function loadReviews() {
      try {
        const result = await api('/api/reviews');
        const join = document.querySelector('#reviews-join');
        if (result.group_url) {
          join.href = result.group_url;
          join.hidden = false;
        }
        document.querySelector('#reviews-list').replaceChildren(...result.items.slice(0, 3).map(review => reviewCard(review)));
        text('reviews-status', result.items.length ? '' : result.group_url ? 'Опубликованных отзывов пока нет.' : 'Отзывы из Telegram скоро появятся.');
      } catch {
        text('reviews-status', 'Не удалось обновить отзывы. Повторим автоматически.');
      } finally {
        window.setTimeout(loadReviews, 30000);
      }
    }
    text('reviews-status', 'Загружаем отзывы…');
    loadReviews();
  }

  if (admin) ready.then(async started => {
    if (!started || !appState.user?.is_admin) return;
    const sync = document.querySelector('#reviews-sync');
    const list = document.querySelector('#reviews-admin-list');

    async function reload() {
      const result = await api('/api/admin/reviews');
      sync.disabled = !result.configured;
      list.replaceChildren();
      for (const review of result.items) {
        const card = reviewCard(review, true);
        const button = element('button', review.approved ? 'Скрыть' : 'Опубликовать', 'secondary');
        button.type = 'button';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await api('/api/admin/reviews/' + review.id, 'PUT', {approved: !review.approved});
            await reload();
            text('reviews-admin-status', review.approved ? 'Отзыв скрыт.' : 'Отзыв опубликован.');
          } catch (error) {
            text('reviews-admin-status', error.message);
            button.disabled = false;
          }
        });
        card.append(button);
        list.append(card);
      }
      return result;
    }

    sync.addEventListener('click', async () => {
      sync.disabled = true;
      text('reviews-admin-status', 'Получаем сообщения из Telegram…');
      try {
        const result = await api('/api/admin/reviews/sync', 'POST');
        await reload();
        text('reviews-admin-status', 'Новых или изменённых отзывов: ' + result.count +
          (result.more ? '. Нажми ещё раз, чтобы продолжить.' : '.'));
      } catch (error) {
        text('reviews-admin-status', error.message);
        sync.disabled = false;
      }
    });

    try {
      const result = await reload();
      if (!result.configured) text('reviews-admin-status', 'Подключи группу и бота Telegram по инструкции в README.');
      else if (!result.items.length) text('reviews-admin-status', 'Нажми «Загрузить из Telegram», чтобы получить новые сообщения.');
    } catch (error) {
      text('reviews-admin-status', error.message);
    }
  });
})();
