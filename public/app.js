const state = {
  user: null,
  conferences: [],
  detailId: null,
  teacher: null,
  teacherTab: 'proposals',
  filter: 'all',
  livekitRoom: null,
  livekitConferenceId: null,
  livekitCanPublish: false,
  livekitCountTimer: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}
function roleName(role) {
  return ({ guest: 'Гость', student: 'Студент', teacher: 'Преподаватель' })[role] || 'Пользователь';
}
function formatDate(value, options = {}) {
  if (!value) return 'Дата уточняется';
  const normalized = String(value).includes('T') ? value : String(value).replace(' ', 'T');
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', ...options
  }).format(date);
}
function dateIsPast(value) {
  const date = new Date(String(value).replace(' ', 'T'));
  return !Number.isNaN(date.getTime()) && date.getTime() < Date.now();
}
function toDateTimeLocal(value) {
  if (!value) return '';
  const raw = String(value).replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return raw.slice(0, 16);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}
function showToast(message, type = 'success') {
  const region = $('#toast-region');
  const item = document.createElement('div');
  item.className = `toast ${type === 'error' ? 'error' : ''}`;
  item.textContent = message;
  region.append(item);
  window.setTimeout(() => item.remove(), 4200);
}
async function api(url, options = {}) {
  const init = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
  if (init.body && !(init.body instanceof FormData) && typeof init.body !== 'string') {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(init.body);
  }
  const response = await fetch(url, init);
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : {};
  if (!response.ok) throw new Error(data.error || `Ошибка запроса (${response.status})`);
  return data;
}
function formObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}
function syncUserInterface() {
  const userBadge = $('#user-badge');
  const authToggle = $('#auth-toggle');
  const logoutButton = $('#logout-button');
  const navPropose = $('#nav-propose');
  const navTeacher = $('#nav-teacher');
  if (state.user) {
    userBadge.hidden = false;
    userBadge.textContent = `${state.user.name} · ${roleName(state.user.role)}`;
    authToggle.hidden = true;
    logoutButton.hidden = false;
  } else {
    userBadge.hidden = true;
    authToggle.hidden = false;
    authToggle.textContent = 'Войти';
    logoutButton.hidden = true;
  }
  const canProposeConference = ['guest', 'student'].includes(state.user?.role);
  navPropose.hidden = !canProposeConference;
  navTeacher.hidden = state.user?.role !== 'teacher';
  $('#proposal-section').hidden = !canProposeConference;
  $('#teacher-section').hidden = state.user?.role !== 'teacher';
  if (state.user?.role !== 'teacher') state.teacher = null;
}
function setAuthPanel(open) {
  $('#auth-panel').hidden = !open;
  if (open) $('#auth-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function renderConferences() {
  const grid = $('#conference-grid');
  let items = [...state.conferences];
  const nowFilter = state.filter;
  if (nowFilter === 'upcoming') items = items.filter((item) => !dateIsPast(item.event_date));
  if (nowFilter === 'past') items = items.filter((item) => dateIsPast(item.event_date));
  if (nowFilter === 'online' || nowFilter === 'offline') items = items.filter((item) => item.event_type === nowFilter);
  $('#conference-count').textContent = `${items.length} ${items.length === 1 ? 'событие' : items.length > 1 && items.length < 5 ? 'события' : 'событий'}`;
  if (!items.length) {
    grid.innerHTML = '<div class="empty-state">Пока нет конференций по выбранному фильтру. Загляните позже или выберите другой фильтр.</div>';
    return;
  }
  grid.innerHTML = items.map((item) => `
    <article class="conference-card" role="button" tabindex="0" data-open-conference="${item.id}" aria-label="Открыть конференцию: ${escapeHtml(item.topic)}">
      <div class="card-topline">
        <span class="event-tag ${item.event_type === 'offline' ? 'offline' : ''}">${item.event_type === 'online' ? 'Онлайн' : 'Офлайн'}</span>
        <span class="event-date">${formatDate(item.event_date, { year: undefined, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      <h3>${escapeHtml(item.topic)}</h3>
      <p class="card-description">${escapeHtml(item.short_description)}</p>
      <div class="card-footer"><span class="card-place">${item.event_type === 'online' ? '◉ ' : '⌖ '}${escapeHtml(item.place || item.address)}</span><span class="card-arrow">↗</span></div>
    </article>
  `).join('');
}
async function loadConferences() {
  try {
    const data = await api('/api/conferences');
    state.conferences = data.conferences || [];
    renderConferences();
  } catch (error) {
    $('#conference-grid').innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    showToast(error.message, 'error');
  }
}

function eventMeta(conference) {
  return `
    <div class="detail-meta">
      <span class="event-tag ${conference.event_type === 'offline' ? 'offline' : ''}">${conference.event_type === 'online' ? 'Онлайн' : 'Офлайн'}</span>
      <span class="event-tag">${dateIsPast(conference.event_date) ? 'Прошедшее событие' : 'Предстоящее событие'}</span>
      <span class="event-tag">${formatDate(conference.event_date)}</span>
    </div>`;
}
function renderRegistrationSection(conference, myRegistration = null) {
  if (!state.user) {
    return `<div class="notice">Для регистрации слушателем или докладчиком войдите в аккаунт студента или преподавателя. Гость может отправить отдельный запрос на посещение.</div>`;
  }
  if (state.user.role === 'guest') {
    return `
      <form class="inline-form" data-guest-interest>
        <h4>Запрос гостя на посещение</h4>
        <p class="form-hint">Это запрос организаторам, а не формальная регистрация слушателя или докладчика.</p>
        <div class="form-row"><label>ФИО<input name="full_name" required minlength="2" maxlength="150" value="${escapeHtml(state.user.name)}"></label><label>Email<input name="email" type="email" required maxlength="254" value="${escapeHtml(state.user.email)}"></label></div>
        <button class="button button-dark" type="submit">Отправить запрос</button>
      </form>`;
  }
  if (myRegistration) {
    const typeLabel = myRegistration.registration_type === 'speaker' ? 'Докладчик' : 'Слушатель / зритель';
    const statusLabel = ({ pending: 'Ожидает проверки преподавателем', approved: 'Подтверждена', rejected: 'Отклонена' })[myRegistration.status];
    return `<div class="notice neutral">Ваша заявка уже отправлена: <strong>${typeLabel}</strong>. Статус: <strong>${statusLabel}</strong>.</div>`;
  }
  return `
    <form class="inline-form" data-registration-form>
      <h4>Регистрация на мероприятие</h4>
      <div class="form-row"><label>ФИО участника<input name="full_name" required minlength="5" maxlength="150" value="${escapeHtml(state.user.name)}"></label><label>Тип участия<select name="registration_type" data-registration-type><option value="attendee">Слушатель / зритель</option><option value="speaker">Докладчик</option></select></label></div>
      <label data-document-field hidden>Файл доклада<input name="document" type="file" accept=".pdf,.doc,.docx,.odt,.txt,.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,application/pdf" data-speaker-file><span class="form-hint">Прикрепите фотографии страниц или текстовый документ (PDF, DOC/DOCX, ODT, TXT, PNG, JPG, WEBP; до 15 МБ).</span></label>
      <p class="form-hint" data-registration-hint>Слушатель получает подтверждение автоматически. Заявка докладчика будет проверена преподавателем.</p>
      <button class="button button-dark" type="submit">Отправить заявку</button>
    </form>`;
}
function renderComments(comments) {
  if (!comments.length) return '<p class="form-hint">Пока нет сообщений. Начните обсуждение.</p>';
  return comments.map((item) => `
    <div class="discussion-item"><div class="discussion-top"><strong>${escapeHtml(item.name)}</strong><span>${roleName(item.role)} · ${formatDate(item.created_at)}</span></div><p>${escapeHtml(item.content)}</p></div>
  `).join('');
}
function renderReviews(reviews) {
  if (!reviews.length) return '<p class="form-hint">Отзывов пока нет.</p>';
  return reviews.map((item) => `
    <div class="discussion-item"><div class="discussion-top"><strong>${escapeHtml(item.name)}</strong><span>${formatDate(item.created_at)}</span></div><p>${escapeHtml(item.content)}</p></div>
  `).join('');
}
function renderReviewForm() {
  if (!state.user || state.user.role !== 'guest') return '';
  return `<form class="inline-form" data-review-form><h4>Оставить отзыв</h4><label>Ваш отзыв<textarea name="content" rows="3" required minlength="10" maxlength="2000" placeholder="Поделитесь впечатлениями о конференции…"></textarea></label><p class="form-hint">Отзыв публикуется в текстовом виде, без звёзд и балльной оценки.</p><button class="button button-outline" type="submit">Опубликовать отзыв</button></form>`;
}
function renderCommentForm() {
  if (!state.user) return '<div class="notice neutral">Войдите в аккаунт, чтобы участвовать в обсуждении.</div>';
  return `<form class="inline-form" data-comment-form><h4>Обсудить конференцию</h4><label>Сообщение<textarea name="content" rows="3" required minlength="2" maxlength="2000" placeholder="Задайте вопрос или поделитесь мнением…"></textarea></label><button class="button button-outline" type="submit">Отправить сообщение</button></form>`;
}

function renderLiveKitAccess(conference, myRegistration) {
  if (!state.user) return '<div class="notice">Для входа в видеокомнату LiveKit войдите в аккаунт студента или преподавателя и зарегистрируйтесь на конференцию.</div>';
  if (state.user.role === 'guest') return '<div class="notice">Видеокомната LiveKit доступна только студентам и преподавателям с подтверждённой регистрацией.</div>';
  if (state.user.role === 'teacher') return '<button class="button button-dark" type="button" data-join-livekit="' + conference.id + '">Войти в видеокомнату LiveKit</button><p class="form-hint">Преподаватель входит с правами организатора: камера, микрофон и управление комнатой.</p>';
  if (!myRegistration) return '<div class="notice neutral">Сначала зарегистрируйтесь на конференцию. После подтверждения регистрации появится доступ к LiveKit.</div>';
  if (myRegistration.status === 'pending') return '<div class="notice neutral">Ваша заявка докладчика ожидает проверки. Доступ к комнате появится после утверждения преподавателем.</div>';
  if (myRegistration.status === 'rejected') return '<div class="notice">Заявка докладчика отклонена. Доступ к комнате не предоставлен.</div>';
  if (myRegistration.registration_type === 'attendee') {
    return '<button class="button button-dark" type="button" data-join-livekit="' + conference.id + '">Войти как слушатель</button><p class="form-hint">Режим слушателя: просмотр и прослушивание без публикации видео, аудио и сообщений.</p>';
  }
  return '<button class="button button-dark" type="button" data-join-livekit="' + conference.id + '">Войти в видеокомнату LiveKit</button><p class="form-hint">Вам разрешены микрофон и камера для выступления.</p>';
}

function clearLiveKitRoom() {
  if (state.livekitCountTimer) {
    window.clearInterval(state.livekitCountTimer);
    state.livekitCountTimer = null;
  }
  if (state.livekitRoom) {
    try { state.livekitRoom.disconnect(); } catch { /* комната уже отключена */ }
  }
  state.livekitRoom = null;
  state.livekitConferenceId = null;
  state.livekitCanPublish = false;
}

function createLiveKitParticipantTile(grid, participant, isLocal = false) {
  const existing = [...grid.querySelectorAll('.livekit-tile')]
    .find((tile) => tile.dataset.lkIdentity === participant.identity);
  if (existing) return existing;
  const tile = document.createElement('article');
  tile.className = 'livekit-tile';
  tile.dataset.lkIdentity = participant.identity;
  const heading = document.createElement('div');
  heading.className = 'livekit-tile-heading';
  heading.textContent = `${isLocal ? 'Вы · ' : ''}${participant.name || 'Участник'}`;
  const media = document.createElement('div');
  media.className = 'livekit-tile-media';
  tile.append(heading, media);
  grid.append(tile);
  return tile;
}

function attachLiveKitTrack(grid, track, participant, isLocal = false) {
  const tile = createLiveKitParticipantTile(grid, participant, isLocal);
  const element = track.attach();
  if (track.kind === window.LivekitClient.Track.Kind.Video) {
    element.className = 'livekit-video';
    element.autoplay = true;
    element.playsInline = true;
    element.muted = isLocal;
  } else {
    element.className = 'livekit-audio-track';
    element.autoplay = true;
  }
  tile.querySelector('.livekit-tile-media').append(element);
}

async function joinLiveKit(conferenceId) {
  const mount = $('#livekit-room-mount');
  if (!mount) return;
  if (state.livekitRoom && state.livekitConferenceId === Number(conferenceId)) {
    mount.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  clearLiveKitRoom();
  if (!window.isSecureContext || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    mount.innerHTML = '<div class="notice">Для доступа к камере и микрофону откройте сайт по HTTPS. По обычному HTTP через IP браузер блокирует медиоустройства.</div>';
    return;
  }
  if (!window.LivekitClient?.Room) {
    mount.innerHTML = '<div class="notice">Не удалось загрузить браузерный SDK LiveKit. Проверьте подключение к CDN и обновите страницу.</div>';
    return;
  }
  mount.innerHTML = '<div class="livekit-loading">Подключаемся к LiveKit…</div>';
  try {
    const connection = await api(`/api/conferences/${conferenceId}/livekit-token`, { method: 'POST', body: {} });
    if ($('#conference-modal').hidden || state.detailId !== Number(conferenceId)) return;
    const { Room, RoomEvent, Track, VideoPresets } = window.LivekitClient;
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { resolution: VideoPresets?.h720?.resolution }
    });
    state.livekitRoom = room;
    state.livekitConferenceId = Number(conferenceId);
    state.livekitCanPublish = Boolean(connection.canPublish);

    mount.innerHTML = `
      <div class="livekit-stage">
        <div class="livekit-stage-top"><div><strong>LiveKit · видеоконференция</strong><span id="livekit-connection-status">Соединение…</span></div><button class="button button-danger button-small" type="button" id="livekit-leave">Покинуть комнату</button></div>
        <div class="livekit-video-grid" id="livekit-video-grid"></div>
        <p class="livekit-mode-note">${connection.canPublish ? 'У вас включены права выступающего. Разрешите браузеру доступ к камере и микрофону.' : 'Вы вошли как слушатель. Видео и микрофон отключены на уровне разрешений LiveKit.'}</p>
        <div class="livekit-controls" id="livekit-controls" ${connection.canPublish ? '' : 'hidden'}>
          <button class="button button-outline button-small" type="button" id="livekit-mic-toggle">Выключить микрофон</button>
          <button class="button button-outline button-small" type="button" id="livekit-camera-toggle">Выключить камеру</button>
          <button class="button button-outline button-small" type="button" id="livekit-screen-toggle">Поделиться экраном</button>
        </div>
      </div>`;
    const grid = $('#livekit-video-grid', mount);
    const status = $('#livekit-connection-status', mount);

    // Счётчик всегда включает текущего пользователя и всех удалённых участников.
    // Он обновляется событиями LiveKit и периодической сверкой состояния Room.
    const updateParticipantCount = () => {
      if (!status || state.livekitRoom !== room) return;
      const total = 1 + (room.remoteParticipants?.size || 0);
      const noun = total === 1 ? 'участник' : (total >= 2 && total <= 4 ? 'участника' : 'участников');
      status.textContent = `Подключено · ${total} ${noun}`;
    };

    room.on(RoomEvent.ParticipantConnected, updateParticipantCount);

    room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      attachLiveKitTrack(grid, track, participant, false);
    });
    room.on(RoomEvent.LocalTrackPublished, (publication, participant) => {
      if (publication.track?.kind === Track.Kind.Video) attachLiveKitTrack(grid, publication.track, participant, true);
    });
    room.on(RoomEvent.LocalTrackUnpublished, (publication, participant) => {
      if (publication.track) {
        for (const element of publication.track.detach()) element.remove();
      }
      $$('.livekit-tile', grid).forEach((tile) => {
        if (tile.dataset.lkIdentity === participant.identity && !tile.querySelector('video, audio')) tile.remove();
      });
      const screenButton = $('#livekit-screen-toggle', mount);
      if (publication.source === Track.Source.ScreenShare && screenButton) screenButton.textContent = 'Поделиться экраном';
    });
    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const element of track.detach()) element.remove();
      $$('.livekit-tile', grid).forEach((tile) => {
        const hasMedia = tile.querySelector('video, audio');
        if (!hasMedia) tile.remove();
      });
    });
    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      const tile = $$('.livekit-tile', grid).find((item) => item.dataset.lkIdentity === participant.identity);
      tile?.remove();
      updateParticipantCount();
    });
    if (RoomEvent.Reconnected) {
      room.on(RoomEvent.Reconnected, updateParticipantCount);
    }
    room.on(RoomEvent.Disconnected, () => {
      if (state.livekitCountTimer) {
        window.clearInterval(state.livekitCountTimer);
        state.livekitCountTimer = null;
      }
      if (state.livekitRoom === room) {
        state.livekitRoom = null;
        state.livekitConferenceId = null;
        state.livekitCanPublish = false;
      }
      if (status) status.textContent = 'Соединение завершено';
    });

    await room.connect(connection.serverUrl, connection.token);
    if (state.livekitRoom !== room || $('#conference-modal').hidden) {
      await room.disconnect();
      return;
    }
    updateParticipantCount();
    if (state.livekitCountTimer) window.clearInterval(state.livekitCountTimer);
    state.livekitCountTimer = window.setInterval(updateParticipantCount, 2000);
    if (connection.canPublish) {
      try {
        await room.localParticipant.enableCameraAndMicrophone();
      } catch (mediaError) {
        showToast(`Комната подключена, но камера/микрофон недоступны: ${mediaError.message}`, 'error');
      }
      let microphoneEnabled = true;
      let cameraEnabled = true;
      let screenShareEnabled = false;
      $('#livekit-mic-toggle', mount)?.addEventListener('click', async () => {
        try {
          microphoneEnabled = !microphoneEnabled;
          await room.localParticipant.setMicrophoneEnabled(microphoneEnabled);
          $('#livekit-mic-toggle', mount).textContent = microphoneEnabled ? 'Выключить микрофон' : 'Включить микрофон';
        } catch (error) { showToast(error.message, 'error'); }
      });
      $('#livekit-camera-toggle', mount)?.addEventListener('click', async () => {
        try {
          cameraEnabled = !cameraEnabled;
          await room.localParticipant.setCameraEnabled(cameraEnabled);
          $('#livekit-camera-toggle', mount).textContent = cameraEnabled ? 'Выключить камеру' : 'Включить камеру';
        } catch (error) { showToast(error.message, 'error'); }
      });
      $('#livekit-screen-toggle', mount)?.addEventListener('click', async () => {
        try {
          screenShareEnabled = !screenShareEnabled;
          await room.localParticipant.setScreenShareEnabled(screenShareEnabled);
          $('#livekit-screen-toggle', mount).textContent = screenShareEnabled ? 'Остановить показ экрана' : 'Поделиться экраном';
        } catch (error) {
          screenShareEnabled = false;
          showToast(`Не удалось включить демонстрацию экрана: ${error.message}`, 'error');
        }
      });
    }
    $('#livekit-leave', mount)?.addEventListener('click', () => {
      clearLiveKitRoom();
      mount.innerHTML = '<div class="notice neutral">Вы покинули видеокомнату. Для повторного входа нажмите кнопку подключения ещё раз.</div>';
    });
    mount.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (error) {
    clearLiveKitRoom();
    mount.innerHTML = `<div class="notice">${escapeHtml(error.message)}</div>`;
  }
}
async function openConference(id) {
  try {
    const data = await api(`/api/conferences/${id}`);
    state.detailId = Number(id);
    const c = data.conference;
    const meeting = c.event_type === 'online'
      ? `<div class="detail-block"><h3>Видеоконференция LiveKit</h3><p>Для этого мероприятия создана отдельная защищённая видеокомната LiveKit. Войти могут только студенты с подтверждённой регистрацией и преподаватели.</p>${renderLiveKitAccess(c, data.myRegistration)}<div id="livekit-room-mount"></div>${c.meeting_url ? `<p class="form-hint">Дополнительная внешняя ссылка организатора: <a class="meeting-link" href="${escapeHtml(c.meeting_url)}" target="_blank" rel="noopener noreferrer">открыть ↗</a></p>` : ''}</div>`
      : `<div class="detail-block"><h3>Место проведения</h3><p>${escapeHtml(c.place)}${c.address ? `\n${escapeHtml(c.address)}` : ''}</p><iframe class="map-frame" title="Карта места проведения" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://maps.google.com/maps?q=${encodeURIComponent(c.address || c.place)}&output=embed"></iframe><a class="map-external" href="https://www.openstreetmap.org/search?query=${encodeURIComponent(c.address || c.place)}" target="_blank" rel="noopener noreferrer">Открыть адрес на OpenStreetMap ↗</a></div>`;
    $('#modal-content').innerHTML = `
      <div class="detail-header"><p class="eyebrow">Карточка конференции</p><h2 id="modal-title">${escapeHtml(c.topic)}</h2>${eventMeta(c)}</div>
      <div class="detail-block"><h3>О мероприятии</h3><p>${escapeHtml(c.description)}</p></div>
      <div class="detail-columns"><div class="detail-block"><h3>Краткая информация</h3><p>${escapeHtml(c.short_description)}</p></div><div class="detail-block"><h3>Что требуется от организаторов</h3><p>${escapeHtml(c.organizer_requirements || 'Дополнительные требования не указаны.')}</p></div></div>
      ${meeting}
      <div class="detail-block"><h3>Порядок проведения</h3><p>${escapeHtml(c.order_text || 'Порядок проведения будет объявлен организатором.')}</p></div>
      <div class="detail-block"><h3>Организатор</h3><p>${escapeHtml(c.organizer_name || 'Организационный комитет')}</p></div>
      <h3 class="detail-section-title">Как присоединиться</h3>${renderRegistrationSection(c, data.myRegistration)}
      <h3 class="detail-section-title">Обсуждение</h3><div class="detail-block">${renderComments(data.comments || [])}</div>${renderCommentForm()}
      <h3 class="detail-section-title">Отзывы участников</h3><div class="detail-block">${renderReviews(data.reviews || [])}</div>${renderReviewForm()}
    `;
    $('#conference-modal').hidden = false;
    document.body.style.overflow = 'hidden';
  } catch (error) { showToast(error.message, 'error'); }
}
function closeModal() {
  clearLiveKitRoom();
  $('#conference-modal').hidden = true;
  document.body.style.overflow = '';
  state.detailId = null;
}

function teacherFormFields(item = {}, proposal = false) {
  const topic = proposal ? item.topic : item.topic;
  const shortDescription = proposal ? item.description : item.short_description;
  const description = proposal ? item.description : item.description;
  const requirements = proposal ? item.requirements : item.organizer_requirements;
  return `
    <div class="teacher-form-grid">
      <label class="full">Тема конференции<input name="topic" required minlength="4" maxlength="200" value="${escapeHtml(topic || '')}"></label>
      <label class="full">Краткое описание<textarea name="short_description" required minlength="10" maxlength="700" rows="2">${escapeHtml(shortDescription || '')}</textarea></label>
      <label class="full">Полное описание<textarea name="description" required minlength="10" maxlength="8000" rows="3">${escapeHtml(description || '')}</textarea></label>
      <label class="full">Что требуется от организаторов<textarea name="organizer_requirements" maxlength="3000" rows="2">${escapeHtml(requirements || '')}</textarea></label>
      <label>Дата и время<input name="event_date" type="datetime-local" required value="${escapeHtml(toDateTimeLocal(item.event_date))}"></label>
      <label>Формат<select name="event_type" required><option value="offline" ${item.event_type === 'offline' || !item.event_type ? 'selected' : ''}>Офлайн</option><option value="online" ${item.event_type === 'online' ? 'selected' : ''}>Онлайн</option></select></label>
      <label>Место / название онлайн-зала<input name="place" required maxlength="250" value="${escapeHtml(item.place || (item.event_type === 'online' ? 'LiveKit' : ''))}" placeholder="Аудитория 204 / LiveKit — главный зал"></label>
      <label>Адрес (для офлайн)<input name="address" maxlength="500" value="${escapeHtml(item.address || '')}" placeholder="Город, улица, корпус, аудитория"></label>
      <p class="form-hint full">Для онлайн-формата LiveKit-комната создаётся автоматически. Внешняя ссылка не требуется.</p>
      <label class="full">Порядок проведения<textarea name="order_text" maxlength="5000" rows="3">${escapeHtml(item.order_text || '')}</textarea></label>
    </div>`;
}
function renderTeacherTab() {
  const content = $('#teacher-content');
  if (!state.teacher) { content.innerHTML = '<div class="loading-card">Загружаем данные…</div>'; return; }
  const d = state.teacher;
  if (state.teacherTab === 'proposals') {
    content.innerHTML = d.proposals.length ? `<div class="teacher-list">${d.proposals.map((p) => `
      <article class="teacher-item"><div class="card-topline"><span class="event-tag">Новое предложение</span><small>${formatDate(p.created_at)}</small></div><h3>${escapeHtml(p.topic)}</h3><p>${escapeHtml(p.description)}</p><p><strong>Пожелания автора:</strong> ${escapeHtml(p.requirements || 'Не указаны')}</p><small>Автор: ${escapeHtml(p.author_name)} · ${escapeHtml(p.author_email)} · ${escapeHtml(roleName(p.author_role))}</small>
        <details open><summary>Проверить, исправить и утвердить</summary><form data-approve-proposal="${p.id}">${teacherFormFields(p, true)}<div class="teacher-actions"><button class="button button-accent button-small" type="submit">Утвердить и опубликовать</button><button class="button button-danger button-small" type="button" data-reject-proposal="${p.id}">Отклонить</button></div></form></details>
      </article>`).join('')}</div>` : '<div class="empty-state">Нет предложений, ожидающих рассмотрения.</div>';
  } else if (state.teacherTab === 'speakers') {
    content.innerHTML = d.speakerApplications.length ? `<div class="teacher-list">${d.speakerApplications.map((a) => `
      <article class="teacher-item"><div class="card-topline"><span class="event-tag">На проверке</span><small>${formatDate(a.created_at)}</small></div><h3>${escapeHtml(a.full_name)}</h3><p>Конференция: <strong>${escapeHtml(a.topic)}</strong><br>Аккаунт: ${escapeHtml(a.account_name)} · ${escapeHtml(a.account_email)}</p><p>Файл доклада: ${escapeHtml(a.document_original_name || 'не указан')}</p><div class="teacher-actions"><a class="button button-outline button-small" href="/api/teacher/registrations/${a.id}/document">Открыть файл ↗</a><button class="button button-accent button-small" type="button" data-speaker-status="approved" data-registration-id="${a.id}">Одобрить</button><button class="button button-danger button-small" type="button" data-speaker-status="rejected" data-registration-id="${a.id}">Отклонить</button></div></article>`).join('')}</div>` : '<div class="empty-state">Нет заявок докладчиков на проверке.</div>';
  } else if (state.teacherTab === 'events') {
    content.innerHTML = `
      <article class="teacher-item"><h3>Опубликовать новую конференцию</h3><p>Создайте событие напрямую, без предварительного предложения гостя.</p><details><summary>Открыть форму создания</summary><form data-create-conference>${teacherFormFields({}, false)}<div class="teacher-actions"><button class="button button-accent button-small" type="submit">Опубликовать конференцию</button></div></form></details></article>
      <div class="teacher-list" style="margin-top:14px">${d.conferences.map((c) => `
        <article class="teacher-item"><div class="card-topline"><span class="event-tag ${c.event_type === 'offline' ? 'offline' : ''}">${c.event_type === 'online' ? 'Онлайн' : 'Офлайн'}</span><small>${formatDate(c.event_date)}</small></div><h3>${escapeHtml(c.topic)}</h3><p>${escapeHtml(c.short_description)}</p><details><summary>Редактировать данные конференции</summary><form data-edit-conference="${c.id}">${teacherFormFields(c, false)}<div class="teacher-actions"><button class="button button-accent button-small" type="submit">Сохранить изменения</button></div></form></details></article>`).join('') || '<div class="empty-state">Конференций пока нет.</div>'}</div>`;
  } else if (state.teacherTab === 'interests') {
    content.innerHTML = d.guestInterests.length ? `<div class="teacher-list">${d.guestInterests.map((g) => `
      <article class="teacher-item"><div class="card-topline"><span class="event-tag">Запрос гостя</span><small>${formatDate(g.created_at)}</small></div><h3>${escapeHtml(g.full_name)}</h3><p>Конференция: ${escapeHtml(g.topic)}<br>Email: ${escapeHtml(g.email)}</p></article>`).join('')}</div>` : '<div class="empty-state">Запросов гостей пока нет.</div>';
  }
  $('#proposal-badge').textContent = d.proposals.length;
  $('#speaker-badge').textContent = d.speakerApplications.length;
  $$('.teacher-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === state.teacherTab));
}
async function loadTeacherDashboard() {
  if (state.user?.role !== 'teacher') return;
  try {
    state.teacher = await api('/api/teacher/dashboard');
    renderTeacherTab();
  } catch (error) {
    $('#teacher-content').innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}
function switchTeacherTab(tab) {
  state.teacherTab = tab;
  renderTeacherTab();
}

async function refreshDetail() {
  if (state.detailId) await openConference(state.detailId);
}

// Базовые формы авторизации.
$('#auth-toggle').addEventListener('click', () => setAuthPanel(true));
$('#hero-auth').addEventListener('click', () => setAuthPanel(true));
$('#auth-close').addEventListener('click', () => setAuthPanel(false));
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  // currentTarget is only available while the event is being dispatched.
  // Keep the form reference before the first await so it remains usable.
  const form = event.currentTarget;
  const button = $('button[type="submit"]', form);
  button.disabled = true;
  try {
    const result = await api('/api/auth/login', { method: 'POST', body: formObject(form) });
    if (!result?.user || typeof result.user !== 'object') {
      throw new Error('Сервер подтвердил запрос, но не вернул данные пользователя. Обновите страницу и повторите вход.');
    }
    state.user = result.user;
    form.reset();
    setAuthPanel(false);
    syncUserInterface();
    showToast(`Добро пожаловать, ${state.user.name}!`);
    if (state.user.role === 'teacher') await loadTeacherDashboard();
    await loadConferences();
  } catch (error) { showToast(error.message, 'error'); }
  finally { button.disabled = false; }
});
$('#register-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('button[type="submit"]', form);
  button.disabled = true;
  try {
    const result = await api('/api/auth/register', { method: 'POST', body: formObject(form) });
    if (!result?.user || typeof result.user !== 'object') {
      throw new Error('Сервер подтвердил регистрацию, но не вернул данные пользователя. Обновите страницу и повторите попытку.');
    }
    state.user = result.user;
    form.reset();
    setAuthPanel(false);
    syncUserInterface();
    showToast('Аккаунт создан. Добро пожаловать!');
    await loadConferences();
  } catch (error) { showToast(error.message, 'error'); }
  finally { button.disabled = false; }
});
$('#logout-button').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
    state.user = null;
    syncUserInterface();
    showToast('Вы вышли из аккаунта.');
    if (!$('#conference-modal').hidden) await refreshDetail();
  } catch (error) { showToast(error.message, 'error'); }
});
$('#proposal-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await api('/api/proposals', { method: 'POST', body: formObject(form) });
    form.reset();
    showToast('Предложение отправлено преподавателю.');
  } catch (error) { showToast(error.message, 'error'); }
});
$('#conference-filter').addEventListener('change', (event) => { state.filter = event.target.value; renderConferences(); });
$('#refresh-teacher').addEventListener('click', loadTeacherDashboard);
$('#mobile-menu-toggle').addEventListener('click', () => $('.main-nav').classList.toggle('open'));
$$('.main-nav a').forEach((link) => link.addEventListener('click', () => $('.main-nav').classList.remove('open')));
$$('.teacher-tab').forEach((tab) => tab.addEventListener('click', () => switchTeacherTab(tab.dataset.tab)));

// Делегирование событий для форм, которые создаются при открытии карточек и кабинета.
document.addEventListener('click', async (event) => {
  const close = event.target.closest('[data-close-modal]');
  if (close) { closeModal(); return; }
  const card = event.target.closest('[data-open-conference]');
  if (card) { openConference(card.dataset.openConference); return; }
  const livekitJoinButton = event.target.closest('[data-join-livekit]');
  if (livekitJoinButton) { joinLiveKit(Number(livekitJoinButton.dataset.joinLivekit)); return; }
  if (event.target.closest('[data-reject-proposal]')) {
    const id = event.target.closest('[data-reject-proposal]').dataset.rejectProposal;
    const note = window.prompt('Причина отклонения (необязательно):') || '';
    try {
      await api(`/api/teacher/proposals/${id}/reject`, { method: 'POST', body: { note } });
      showToast('Предложение отклонено.');
      await loadTeacherDashboard();
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  const speakerButton = event.target.closest('[data-speaker-status]');
  if (speakerButton) {
    try {
      await api(`/api/teacher/registrations/${speakerButton.dataset.registrationId}`, {
        method: 'PATCH', body: { status: speakerButton.dataset.speakerStatus }
      });
      showToast(speakerButton.dataset.speakerStatus === 'approved' ? 'Докладчик утверждён.' : 'Заявка отклонена.');
      await loadTeacherDashboard();
    } catch (error) { showToast(error.message, 'error'); }
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#conference-modal').hidden) closeModal();
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-open-conference]')) {
    event.preventDefault(); openConference(event.target.dataset.openConference);
  }
});

document.addEventListener('change', (event) => {
  if (event.target.matches('[data-registration-type]')) {
    const form = event.target.closest('form');
    const speaker = event.target.value === 'speaker';
    const docField = $('[data-document-field]', form);
    const fileInput = $('[data-speaker-file]', form);
    docField.hidden = !speaker;
    fileInput.required = speaker;
    $('[data-registration-hint]', form).textContent = speaker
      ? 'Файл доклада обязателен. Преподаватель рассмотрит заявку и утвердит или отклонит выступление.'
      : 'Регистрация слушателя подтверждается автоматически.';
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (form.matches('[data-guest-interest]')) {
    event.preventDefault();
    try {
      const id = state.detailId;
      await api(`/api/conferences/${id}/guest-interest`, { method: 'POST', body: formObject(form) });
      form.reset();
      showToast('Запрос на посещение отправлен организаторам.');
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  if (form.matches('[data-registration-form]')) {
    event.preventDefault();
    try {
      const formData = new FormData(form);
      const result = await api(`/api/conferences/${state.detailId}/registrations`, { method: 'POST', body: formData });
      showToast(result.message);
      await refreshDetail();
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  if (form.matches('[data-comment-form]')) {
    event.preventDefault();
    try {
      await api(`/api/conferences/${state.detailId}/comments`, { method: 'POST', body: formObject(form) });
      showToast('Сообщение добавлено в обсуждение.');
      await refreshDetail();
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  if (form.matches('[data-review-form]')) {
    event.preventDefault();
    try {
      await api(`/api/conferences/${state.detailId}/reviews`, { method: 'POST', body: formObject(form) });
      showToast('Отзыв опубликован.');
      await refreshDetail();
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  if (form.matches('[data-approve-proposal]')) {
    event.preventDefault();
    try {
      const result = await api(`/api/teacher/proposals/${form.dataset.approveProposal}/approve`, { method: 'POST', body: formObject(form) });
      showToast(result.message);
      await loadTeacherDashboard();
      await loadConferences();
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  if (form.matches('[data-create-conference]')) {
    event.preventDefault();
    try {
      const result = await api('/api/teacher/conferences', { method: 'POST', body: formObject(form) });
      showToast(result.message);
      await loadTeacherDashboard();
      await loadConferences();
    } catch (error) { showToast(error.message, 'error'); }
    return;
  }
  if (form.matches('[data-edit-conference]')) {
    event.preventDefault();
    try {
      const result = await api(`/api/teacher/conferences/${form.dataset.editConference}`, { method: 'PATCH', body: formObject(form) });
      showToast(result.message);
      await loadTeacherDashboard();
      await loadConferences();
    } catch (error) { showToast(error.message, 'error'); }
  }
});

async function initialize() {
  $('#current-year').textContent = new Date().getFullYear();
  try {
    const data = await api('/api/me');
    state.user = data.user;
  } catch { state.user = null; }
  syncUserInterface();
  await loadConferences();
  if (state.user?.role === 'teacher') await loadTeacherDashboard();
}
initialize();
