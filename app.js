import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const SUPABASE_URL = 'https://ljfadkehwabkrkeufqtc.supabase.co';
const SUPABASE_KEY = 'sb_publishable_uk3pqJbQm4KQGy3uH4OLeQ_F33ya5Fl';
const SHOP_API_URL = `${SUPABASE_URL}/functions/v1/shop-api`;
const PIN_STORAGE_KEY = 'shop_list_pin_v1';
const NAME_STORAGE_KEY = 'shop_list_name_v1';
const LAST_SEEN_MSG_KEY = 'shop_list_last_seen_msg_v1';

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { params: { eventsPerSecond: 5 } },
});

// State
let currentPin = '';
let activeTab = 'list'; // 'list' | 'chat'
let userName = localStorage.getItem(NAME_STORAGE_KEY) || '';
let lastSeenMsgId = Number(localStorage.getItem(LAST_SEEN_MSG_KEY) || '0');
let items = [];
let messages = [];
let editingId = null;
let pendingDeleteItem = null;
let attachedItem = null; // { id, title }
let replyingTo = null; // { id, sender, body }
let realtimeChannel = null;
let pollTimer = null;
let toastTimer = null;
let isFetching = false;
let isFetchingChat = false;

// DOM refs
const pinScreen = document.getElementById('pin-screen');
const pinForm = document.getElementById('pin-form');
const pinInput = document.getElementById('pin-input');
const pinSubmit = document.getElementById('pin-submit');
const pinError = document.getElementById('pin-error');

const appShell = document.getElementById('app-shell');
const tabListBtn = document.getElementById('tab-list');
const tabChatBtn = document.getElementById('tab-chat');
const remainingBadge = document.getElementById('remaining-badge');
const chatUnreadBadge = document.getElementById('chat-unread-badge');
const syncStatus = document.getElementById('sync-status');
const syncLabel = syncStatus.querySelector('.sync-label');
const refreshBtn = document.getElementById('refresh-btn');
const lockBtn = document.getElementById('lock-btn');

const listScroll = document.getElementById('list-scroll');
const loadingState = document.getElementById('loading-state');
const emptyState = document.getElementById('empty-state');
const todoSection = document.getElementById('todo-section');
const todoCount = document.getElementById('todo-count');
const todoList = document.getElementById('todo-list');
const boughtSection = document.getElementById('bought-section');
const boughtCount = document.getElementById('bought-count');
const boughtList = document.getElementById('bought-list');
const clearBoughtBtn = document.getElementById('clear-bought-btn');

const chatView = document.getElementById('chat-view');
const chatScroll = document.getElementById('chat-scroll');
const chatEmpty = document.getElementById('chat-empty');
const chatList = document.getElementById('chat-list');
const changeNameBtn = document.getElementById('change-name-btn');
const currentNameText = document.getElementById('current-name-text');
const clearChatBtn = document.getElementById('clear-chat-btn');
const nameSetup = document.getElementById('name-setup');
const nameForm = document.getElementById('name-form');
const nameInput = document.getElementById('name-input');
const presetChips = document.querySelectorAll('.preset-chip');

const addForm = document.getElementById('add-form');
const itemTitleInput = document.getElementById('item-title');
const itemNoteInput = document.getElementById('item-note');
const toggleNoteBtn = document.getElementById('toggle-note-btn');
const noteRow = document.getElementById('note-row');

const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const attachItemBtn = document.getElementById('attach-item-btn');
const chatReplyPreview = document.getElementById('chat-reply-preview');
const chatReplySender = document.getElementById('chat-reply-sender');
const chatReplyBody = document.getElementById('chat-reply-body');
const chatReplyClear = document.getElementById('chat-reply-clear');
const chatRefPreview = document.getElementById('chat-ref-preview');
const chatRefTitle = document.getElementById('chat-ref-title');
const chatRefClear = document.getElementById('chat-ref-clear');

const pickerBackdrop = document.getElementById('picker-backdrop');
const pickerCloseBtn = document.getElementById('picker-close-btn');
const pickerEmpty = document.getElementById('picker-empty');
const pickerList = document.getElementById('picker-list');

const editBackdrop = document.getElementById('edit-backdrop');
const editForm = document.getElementById('edit-form');
const editTitleInput = document.getElementById('edit-title');
const editNoteInput = document.getElementById('edit-note');
const editCloseBtn = document.getElementById('edit-close-btn');
const editDeleteBtn = document.getElementById('edit-delete-btn');

const confirmBackdrop = document.getElementById('confirm-backdrop');
const confirmText = document.getElementById('confirm-text');
const confirmCancelBtn = document.getElementById('confirm-cancel-btn');
const confirmOkBtn = document.getElementById('confirm-ok-btn');

const toastEl = document.getElementById('toast');

// Helpers
function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2600);
}

function haptic() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(10);
  }
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function setSyncOnline(online) {
  syncStatus.classList.toggle('offline', !online);
  syncLabel.textContent = online ? 'Онлайн' : 'Офлайн';
}

function showPinScreen(errorText = '') {
  stopRealtime();
  appShell.hidden = true;
  pinScreen.hidden = false;
  pinError.textContent = errorText;
  pinInput.value = '';
  setTimeout(() => pinInput.focus(), 50);
}

function showAppScreen() {
  pinScreen.hidden = true;
  appShell.hidden = false;
  syncNameUI();
  setActiveTab(activeTab);
}

function syncNameUI() {
  currentNameText.textContent = userName || 'Выбрать имя';
  nameSetup.hidden = Boolean(userName);
}

function setUserName(name) {
  const cleaned = name.trim().slice(0, 40);
  if (!cleaned) return;
  userName = cleaned;
  localStorage.setItem(NAME_STORAGE_KEY, userName);
  syncNameUI();
  renderChat();
}

function markChatSeen() {
  const maxId = messages.reduce((acc, m) => (m.id > acc ? m.id : acc), lastSeenMsgId);
  if (maxId > lastSeenMsgId) {
    lastSeenMsgId = maxId;
    localStorage.setItem(LAST_SEEN_MSG_KEY, String(lastSeenMsgId));
  }
  updateUnreadBadge();
}

function updateUnreadBadge() {
  if (activeTab === 'chat') {
    chatUnreadBadge.hidden = true;
    return;
  }
  const unreadCount = messages.filter((m) => m.id > lastSeenMsgId && m.sender !== userName).length;
  chatUnreadBadge.textContent = String(unreadCount);
  chatUnreadBadge.hidden = unreadCount === 0;
}

function setActiveTab(tab) {
  activeTab = tab;
  const isList = tab === 'list';

  tabListBtn.classList.toggle('active', isList);
  tabListBtn.setAttribute('aria-selected', String(isList));
  tabChatBtn.classList.toggle('active', !isList);
  tabChatBtn.setAttribute('aria-selected', String(!isList));

  listScroll.hidden = !isList;
  chatView.hidden = isList;
  addForm.hidden = !isList;
  chatForm.hidden = isList;

  if (!isList) {
    markChatSeen();
    scrollChatToBottom();
  }
}

function scrollChatToBottom() {
  requestAnimationFrame(() => {
    chatScroll.scrollTop = chatScroll.scrollHeight;
  });
}

function setAttachedItem(item) {
  if (!item) {
    attachedItem = null;
    chatRefPreview.hidden = true;
    chatRefTitle.textContent = '';
    attachItemBtn.classList.remove('active');
    return;
  }
  attachedItem = { id: item.id, title: item.title };
  chatRefTitle.textContent = item.note ? `${item.title} · ${item.note}` : item.title;
  chatRefPreview.hidden = false;
  attachItemBtn.classList.add('active');
}

function setReplyingTo(msg) {
  if (!msg) {
    replyingTo = null;
    chatReplyPreview.hidden = true;
    chatReplySender.textContent = '';
    chatReplyBody.textContent = '';
    return;
  }
  replyingTo = { id: msg.id, sender: msg.sender, body: msg.body };
  chatReplySender.textContent = `Ответ · ${msg.sender}`;
  chatReplyBody.textContent = msg.body;
  chatReplyPreview.hidden = false;
  chatInput.focus();
}

function jumpToMessage(msgId) {
  if (!msgId) return;
  const row = document.querySelector(`.msg-row[data-msg-id="${msgId}"]`);
  if (!row) {
    showToast('Сообщение не найдено');
    return;
  }
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.remove('highlight');
  void row.offsetWidth;
  row.classList.add('highlight');
}

function openItemPicker() {
  const sorted = [
    ...items.filter((x) => !x.is_bought),
    ...items.filter((x) => x.is_bought),
  ];

  pickerEmpty.hidden = sorted.length > 0;
  pickerList.replaceChildren(
    ...sorted.map((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `picker-item${item.is_bought ? ' is-bought' : ''}`;

      const main = document.createElement('span');
      main.className = 'picker-item-main';

      const title = document.createElement('span');
      title.className = 'picker-item-title';
      title.textContent = item.title;
      main.append(title);

      if (item.note) {
        const note = document.createElement('span');
        note.className = 'picker-item-note';
        note.textContent = item.note;
        main.append(note);
      }

      btn.append(main);

      if (item.is_bought) {
        const tag = document.createElement('span');
        tag.className = 'picker-item-tag';
        tag.textContent = 'Куплено';
        btn.append(tag);
      }

      btn.addEventListener('click', () => {
        setAttachedItem(item);
        closeItemPicker();
        chatInput.focus();
      });

      return btn;
    })
  );

  pickerBackdrop.hidden = false;
}

function closeItemPicker() {
  pickerBackdrop.hidden = true;
}

function jumpToItem(itemId) {
  const target = items.find((x) => x.id === itemId);
  if (!target) {
    showToast('Товар уже удалён из списка');
    return;
  }
  setActiveTab('list');
  requestAnimationFrame(() => {
    const card = document.querySelector(`.item-card[data-id="${itemId}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('highlight');
    void card.offsetWidth;
    card.classList.add('highlight');
  });
}

// Realtime broadcast sync between devices
async function startRealtime() {
  stopRealtime();
  const channelHash = (await sha256Hex(currentPin)).slice(0, 16);
  realtimeChannel = supabase
    .channel(`shop-list-${channelHash}`, {
      config: { broadcast: { self: false } },
    })
    .on('broadcast', { event: 'sync' }, () => {
      loadItems({ silent: true });
    })
    .on('broadcast', { event: 'chat' }, ({ payload }) => {
      loadMessages({ silent: true, fromPeer: true, preview: payload });
    })
    .subscribe((status) => {
      setSyncOnline(status === 'SUBSCRIBED');
    });

  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      loadItems({ silent: true });
      loadMessages({ silent: true });
    }
  }, 20000);
}

function stopRealtime() {
  if (realtimeChannel) {
    supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function notifyPeers(event = 'sync', payload = {}) {
  if (realtimeChannel) {
    realtimeChannel.send({
      type: 'broadcast',
      event,
      payload: { ts: Date.now(), ...payload },
    });
  }
}

// Edge Function API client
function formatRetryWait(seconds) {
  const sec = Math.max(1, Math.ceil(Number(seconds) || 0));
  if (sec < 60) return `${sec} сек.`;
  const mins = Math.ceil(sec / 60);
  return `${mins} мин.`;
}

async function callShopApi(action, params = {}, pinOverride = null) {
  const res = await fetch(SHOP_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_KEY,
    },
    body: JSON.stringify({
      action,
      pin: pinOverride ?? currentPin,
      ...params,
    }),
  });

  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const err = new Error(payload?.error || `HTTP_${res.status}`);
    err.status = res.status;
    err.code = payload?.error || '';
    err.retryAfterSec = Number(payload?.retryAfterSec || 0);
    throw err;
  }

  return payload?.data;
}

async function verifyPin(pin) {
  const data = await callShopApi('verify_pin', {}, pin);
  return Boolean(data);
}

async function loadItems({ silent = false } = {}) {
  if (!currentPin || isFetching) return;
  isFetching = true;
  if (!silent && items.length === 0) {
    loadingState.hidden = false;
  }
  refreshBtn.classList.add('spinning');

  try {
    const data = await callShopApi('get_items');
    items = Array.isArray(data) ? data : [];
    render();
  } catch (err) {
    if (err?.code === 'INVALID_PIN' || err?.status === 401) {
      localStorage.removeItem(PIN_STORAGE_KEY);
      currentPin = '';
      showPinScreen('PIN-код изменился, введите заново');
      return;
    }
    if (err?.status === 429 && err?.code === 'PIN_RATE_LIMITED') {
      const waitText = err.retryAfterSec
        ? ` Подождите примерно ${formatRetryWait(err.retryAfterSec)}.`
        : ' Попробуйте позже.';
      showPinScreen(`Слишком много неверных попыток.${waitText}`);
      return;
    }
    console.error('loadItems error:', err);
    if (!silent) showToast('Не удалось загрузить список');
  } finally {
    isFetching = false;
    loadingState.hidden = true;
    refreshBtn.classList.remove('spinning');
  }
}

async function loadMessages({ silent = false, fromPeer = false, preview = null } = {}) {
  if (!currentPin || isFetchingChat) return;
  isFetchingChat = true;

  try {
    const data = await callShopApi('get_messages', { limit: 100 });

    const prevMaxId = messages.reduce((acc, m) => (m.id > acc ? m.id : acc), 0);
    messages = Array.isArray(data) ? data : [];
    renderChat();

    const newMaxId = messages.reduce((acc, m) => (m.id > acc ? m.id : acc), 0);
    if (activeTab === 'chat') {
      markChatSeen();
      if (newMaxId > prevMaxId || fromPeer) {
        scrollChatToBottom();
      }
    } else {
      updateUnreadBadge();
      if (fromPeer && preview?.body) {
        haptic();
        const shortBody = preview.body.length > 42 ? `${preview.body.slice(0, 42)}…` : preview.body;
        showToast(`${preview.sender || 'Чат'}: ${shortBody}`);
      }
    }
  } catch (err) {
    console.error('loadMessages error:', err);
    if (!silent) showToast('Не удалось загрузить чат');
  } finally {
    isFetchingChat = false;
  }
}

async function sendMessage(rawBody) {
  const body = rawBody.trim();
  if (!body) return;

  if (!userName) {
    nameSetup.hidden = false;
    nameInput.focus();
    showToast('Сначала выберите имя для чата');
    return;
  }

  haptic();
  const ref = attachedItem ? { ...attachedItem } : null;
  const reply = replyingTo ? { ...replyingTo } : null;
  setAttachedItem(null);
  setReplyingTo(null);

  const tempId = -Date.now();
  const optimistic = {
    id: tempId,
    sender: userName,
    body,
    item_id: ref ? ref.id : null,
    item_title: ref ? ref.title : '',
    reply_to_id: reply ? reply.id : null,
    reply_to_sender: reply ? reply.sender : '',
    reply_to_body: reply ? reply.body : '',
    created_at: new Date().toISOString(),
  };
  messages.push(optimistic);
  renderChat();
  scrollChatToBottom();

  try {
    const data = await callShopApi('send_message', {
      sender: userName,
      body,
      item_id: ref ? ref.id : null,
      item_title: ref ? ref.title : '',
      reply_to_id: reply ? reply.id : null,
    });
    const idx = messages.findIndex((m) => m.id === tempId);
    if (idx !== -1 && data) {
      messages[idx] = data;
    }
    markChatSeen();
    renderChat();
    notifyPeers('chat', { sender: userName, body });
  } catch (err) {
    console.error('sendMessage error:', err);
    messages = messages.filter((m) => m.id !== tempId);
    renderChat();
    showToast('Не удалось отправить сообщение');
  }
}

async function clearChat() {
  if (messages.length === 0) return;
  const prev = [...messages];
  messages = [];
  renderChat();
  haptic();

  try {
    await callShopApi('clear_messages');
    notifyPeers('chat');
    showToast('Чат очищен');
  } catch (err) {
    console.error('clearChat error:', err);
    messages = prev;
    renderChat();
    showToast('Не удалось очистить чат');
  }
}

async function addItems(rawTitle, rawNote) {
  const note = rawNote.trim();
  const parts = rawTitle
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) return;

  haptic();

  const tempIds = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    const tempId = -Date.now() - i;
    tempIds.push({ tempId, title: parts[i], note: parts.length === 1 ? note : '' });
    items.unshift({
      id: tempId,
      title: parts[i],
      note: parts.length === 1 ? note : '',
      is_bought: false,
      created_at: new Date().toISOString(),
    });
  }
  render();

  try {
    for (const entry of tempIds) {
      const data = await callShopApi('add_item', {
        title: entry.title,
        note: entry.note,
      });
      const idx = items.findIndex((x) => x.id === entry.tempId);
      if (idx !== -1 && data) items[idx] = data;
    }
    render();
    notifyPeers('sync');
  } catch (err) {
    console.error('addItems error:', err);
    showToast('Ошибка при добавлении');
    await loadItems({ silent: true });
  }
}

async function toggleItem(id) {
  const item = items.find((x) => x.id === id);
  if (!item || id < 0) return;

  const nextBought = !item.is_bought;
  haptic();

  item.is_bought = nextBought;
  item.bought_at = nextBought ? new Date().toISOString() : null;
  render();

  try {
    const data = await callShopApi('toggle_item', {
      id,
      bought: nextBought,
    });
    if (data) {
      const idx = items.findIndex((x) => x.id === id);
      if (idx !== -1) items[idx] = data;
      render();
    }
    notifyPeers('sync');
  } catch (err) {
    console.error('toggleItem error:', err);
    item.is_bought = !nextBought;
    render();
    showToast('Не удалось обновить');
  }
}

async function deleteItem(id) {
  const prevItems = [...items];
  items = items.filter((x) => x.id !== id);
  render();
  haptic();

  try {
    await callShopApi('delete_item', { id });
    notifyPeers('sync');
  } catch (err) {
    console.error('deleteItem error:', err);
    items = prevItems;
    render();
    showToast('Не удалось удалить');
  }
}

async function updateItem(id, title, note) {
  const item = items.find((x) => x.id === id);
  if (!item) return;

  const prev = { ...item };
  item.title = title;
  item.note = note;
  render();

  try {
    const data = await callShopApi('update_item', {
      id,
      title,
      note,
    });
    if (data) {
      const idx = items.findIndex((x) => x.id === id);
      if (idx !== -1) items[idx] = data;
      render();
    }
    notifyPeers('sync');
  } catch (err) {
    console.error('updateItem error:', err);
    Object.assign(item, prev);
    render();
    showToast('Не удалось сохранить');
  }
}

async function clearBought() {
  const boughtItems = items.filter((x) => x.is_bought);
  if (boughtItems.length === 0) return;

  const prevItems = [...items];
  items = items.filter((x) => !x.is_bought);
  render();
  haptic();

  try {
    await callShopApi('clear_bought');
    notifyPeers('sync');
    showToast(`Очищено: ${boughtItems.length}`);
  } catch (err) {
    console.error('clearBought error:', err);
    items = prevItems;
    render();
    showToast('Не удалось очистить');
  }
}

// Rendering — Shopping List
function createItemElement(item) {
  const li = document.createElement('li');
  li.className = `item-card${item.is_bought ? ' is-bought' : ''}`;
  li.dataset.id = String(item.id);

  const mainRow = document.createElement('div');
  mainRow.className = 'item-main';

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'check-btn';
  checkBtn.setAttribute('aria-pressed', String(item.is_bought));
  checkBtn.setAttribute('aria-label', `${item.is_bought ? 'Вернуть в список' : 'Отметить купленным'}: ${item.title}`);
  checkBtn.innerHTML = `
    <span class="check-circle" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <path d="M20 6 9 17l-5-5" />
      </svg>
    </span>
  `;
  checkBtn.addEventListener('click', () => toggleItem(item.id));

  const textWrap = document.createElement('div');
  textWrap.className = 'item-text';

  const titleEl = document.createElement('span');
  titleEl.className = 'item-title';
  titleEl.textContent = item.title;
  textWrap.append(titleEl);

  if (item.note) {
    const noteEl = document.createElement('span');
    noteEl.className = 'item-note';
    noteEl.textContent = item.note;
    textWrap.append(noteEl);
  }

  mainRow.append(checkBtn, textWrap);

  const actions = document.createElement('div');
  actions.className = 'item-actions';

  const chatBtn = document.createElement('button');
  chatBtn.type = 'button';
  chatBtn.className = 'item-action-btn';
  chatBtn.setAttribute('aria-label', `Обсудить «${item.title}» в чате`);
  chatBtn.title = 'Обсудить в чате';
  chatBtn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
    </svg>
  `;
  chatBtn.addEventListener('click', () => {
    setAttachedItem(item);
    setActiveTab('chat');
    setTimeout(() => chatInput.focus(), 40);
  });

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'item-action-btn';
  editBtn.setAttribute('aria-label', `Редактировать ${item.title}`);
  editBtn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 20h9" />
      <path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z" />
    </svg>
  `;
  editBtn.addEventListener('click', () => openEditModal(item));

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'item-action-btn delete';
  delBtn.setAttribute('aria-label', `Удалить ${item.title}`);
  delBtn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  `;
  delBtn.addEventListener('click', () => openConfirmDelete(item));

  actions.append(chatBtn, editBtn, delBtn);
  li.append(mainRow, actions);
  return li;
}

function render() {
  const todo = items.filter((x) => !x.is_bought);
  const bought = items
    .filter((x) => x.is_bought)
    .sort((a, b) => new Date(b.bought_at || b.created_at) - new Date(a.bought_at || a.created_at));

  remainingBadge.textContent = String(todo.length);
  remainingBadge.hidden = todo.length === 0;

  emptyState.hidden = items.length > 0;

  todoSection.hidden = todo.length === 0;
  todoCount.textContent = String(todo.length);
  todoList.replaceChildren(...todo.map(createItemElement));

  boughtSection.hidden = bought.length === 0;
  boughtCount.textContent = String(bought.length);
  boughtList.replaceChildren(...bought.map(createItemElement));
}

// Rendering — Chat
function renderChat() {
  chatEmpty.hidden = messages.length > 0;
  clearChatBtn.hidden = messages.length === 0;

  const nodes = messages.map((msg, idx) => {
    const isMine = Boolean(userName) && msg.sender === userName;
    const prev = messages[idx - 1];
    const showSender = !isMine && (!prev || prev.sender !== msg.sender);

    const row = document.createElement('div');
    row.className = `msg-row ${isMine ? 'mine' : 'theirs'}`;
    row.dataset.msgId = String(msg.id);

    if (showSender) {
      const senderEl = document.createElement('span');
      senderEl.className = 'msg-sender';
      senderEl.textContent = msg.sender;
      row.append(senderEl);
    }

    const wrap = document.createElement('div');
    wrap.className = 'msg-wrap';

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';

    if (msg.reply_to_body || msg.reply_to_id) {
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'msg-reply';
      replyBtn.innerHTML = `
        <span class="msg-reply-sender"></span>
        <span class="msg-reply-text"></span>
      `;
      replyBtn.querySelector('.msg-reply-sender').textContent = msg.reply_to_sender || 'Ответ';
      replyBtn.querySelector('.msg-reply-text').textContent = msg.reply_to_body || 'Сообщение';
      replyBtn.addEventListener('click', () => jumpToMessage(msg.reply_to_id));
      bubble.append(replyBtn);
    }

    if (msg.item_title || msg.item_id) {
      const liveItem = msg.item_id ? items.find((x) => x.id === msg.item_id) : null;
      const refBtn = document.createElement('button');
      refBtn.type = 'button';
      refBtn.className = 'msg-ref';
      refBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
          <path d="M3 6h18" />
          <path d="M16 10a4 4 0 0 1-8 0" />
        </svg>
        <span class="msg-ref-text"></span>
        ${liveItem?.is_bought ? '<span class="msg-ref-status">✓</span>' : ''}
      `;
      refBtn.querySelector('.msg-ref-text').textContent = liveItem ? liveItem.title : msg.item_title;
      refBtn.addEventListener('click', () => jumpToItem(msg.item_id));
      bubble.append(refBtn);
    }

    const bodyEl = document.createElement('span');
    bodyEl.textContent = msg.body;

    const timeEl = document.createElement('span');
    timeEl.className = 'msg-time';
    timeEl.textContent = formatTime(msg.created_at);

    bubble.append(bodyEl, timeEl);

    const actionReplyBtn = document.createElement('button');
    actionReplyBtn.type = 'button';
    actionReplyBtn.className = 'msg-reply-btn';
    actionReplyBtn.setAttribute('aria-label', `Ответить ${msg.sender}`);
    actionReplyBtn.title = 'Ответить';
    actionReplyBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="9 17 4 12 9 7" />
        <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
      </svg>
    `;
    actionReplyBtn.addEventListener('click', () => {
      if (msg.id > 0) setReplyingTo(msg);
    });

    wrap.append(bubble, actionReplyBtn);
    row.append(wrap);
    return row;
  });

  chatList.replaceChildren(...nodes);
}

// Edit modal
function openEditModal(item) {
  editingId = item.id;
  editTitleInput.value = item.title;
  editNoteInput.value = item.note || '';
  editBackdrop.hidden = false;
  setTimeout(() => editTitleInput.focus(), 40);
}

function closeEditModal() {
  editingId = null;
  editBackdrop.hidden = true;
}

function openConfirmDelete(item) {
  pendingDeleteItem = item;
  confirmText.textContent = `Точно удалить «${item.title}» из списка?`;
  confirmBackdrop.hidden = false;
}

function closeConfirmDelete() {
  pendingDeleteItem = null;
  confirmBackdrop.hidden = true;
}

// Event listeners
tabListBtn.addEventListener('click', () => setActiveTab('list'));
tabChatBtn.addEventListener('click', () => setActiveTab('chat'));

pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = pinInput.value.trim();
  if (!pin) return;

  pinSubmit.disabled = true;
  pinError.textContent = '';

  try {
    const ok = await verifyPin(pin);
    if (!ok) {
      pinError.textContent = 'Неверный PIN-код';
      pinInput.classList.remove('shake');
      void pinInput.offsetWidth;
      pinInput.classList.add('shake');
      pinInput.select();
      return;
    }
    currentPin = pin;
    localStorage.setItem(PIN_STORAGE_KEY, pin);
    showAppScreen();
    await Promise.all([loadItems(), loadMessages({ silent: true })]);
    await startRealtime();
  } catch (err) {
    if (err?.code === 'INVALID_PIN' || err?.status === 401) {
      pinError.textContent = 'Неверный PIN-код';
      pinInput.classList.remove('shake');
      void pinInput.offsetWidth;
      pinInput.classList.add('shake');
      pinInput.select();
    } else if (err?.status === 429 && err?.code === 'PIN_RATE_LIMITED') {
      const waitText = err.retryAfterSec
        ? ` Подождите примерно ${formatRetryWait(err.retryAfterSec)}.`
        : ' Попробуйте позже.';
      pinError.textContent = `Слишком много неверных попыток.${waitText}`;
      pinInput.classList.remove('shake');
      void pinInput.offsetWidth;
      pinInput.classList.add('shake');
    } else if (err?.status === 429) {
      pinError.textContent = 'Слишком много запросов, подождите немного';
    } else {
      console.error('verifyPin error:', err);
      pinError.textContent = 'Ошибка соединения, попробуйте ещё раз';
    }
  } finally {
    pinSubmit.disabled = false;
  }
});

addForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = itemTitleInput.value.trim();
  const note = itemNoteInput.value.trim();
  if (!title) return;

  itemTitleInput.value = '';
  itemNoteInput.value = '';
  if (!noteRow.hidden) {
    noteRow.hidden = true;
    toggleNoteBtn.classList.remove('active');
    toggleNoteBtn.setAttribute('aria-expanded', 'false');
  }
  await addItems(title, note);
});

chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = chatInput.value.trim();
  if (!body) return;
  if (!userName) {
    nameSetup.hidden = false;
    nameInput.focus();
    showToast('Сначала выберите имя для чата');
    return;
  }
  chatInput.value = '';
  await sendMessage(body);
});

changeNameBtn.addEventListener('click', () => {
  nameSetup.hidden = !nameSetup.hidden;
  if (!nameSetup.hidden) {
    nameInput.value = userName;
    nameInput.focus();
  }
});

presetChips.forEach((btn) => {
  btn.addEventListener('click', () => {
    setUserName(btn.dataset.preset || '');
    chatInput.focus();
  });
});

nameForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const val = nameInput.value.trim();
  if (!val) return;
  setUserName(val);
  nameInput.value = '';
  chatInput.focus();
});

clearChatBtn.addEventListener('click', () => clearChat());

attachItemBtn.addEventListener('click', openItemPicker);
chatRefClear.addEventListener('click', () => setAttachedItem(null));
chatReplyClear.addEventListener('click', () => setReplyingTo(null));
pickerCloseBtn.addEventListener('click', closeItemPicker);
pickerBackdrop.addEventListener('click', (e) => {
  if (e.target === pickerBackdrop) closeItemPicker();
});

toggleNoteBtn.addEventListener('click', () => {
  const willShow = noteRow.hidden;
  noteRow.hidden = !willShow;
  toggleNoteBtn.classList.toggle('active', willShow);
  toggleNoteBtn.setAttribute('aria-expanded', String(willShow));
  if (willShow) itemNoteInput.focus();
});

refreshBtn.addEventListener('click', () => {
  loadItems();
  loadMessages({ silent: true });
});

lockBtn.addEventListener('click', () => {
  localStorage.removeItem(PIN_STORAGE_KEY);
  currentPin = '';
  items = [];
  messages = [];
  showPinScreen();
});

clearBoughtBtn.addEventListener('click', () => clearBought());

editCloseBtn.addEventListener('click', closeEditModal);
editBackdrop.addEventListener('click', (e) => {
  if (e.target === editBackdrop) closeEditModal();
});

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (editingId === null) return;
  const title = editTitleInput.value.trim();
  const note = editNoteInput.value.trim();
  if (!title) return;
  const id = editingId;
  closeEditModal();
  await updateItem(id, title, note);
});

editDeleteBtn.addEventListener('click', async () => {
  if (editingId === null) return;
  const item = items.find((x) => x.id === editingId);
  closeEditModal();
  if (item) openConfirmDelete(item);
});

confirmCancelBtn.addEventListener('click', closeConfirmDelete);
confirmBackdrop.addEventListener('click', (e) => {
  if (e.target === confirmBackdrop) closeConfirmDelete();
});
confirmOkBtn.addEventListener('click', async () => {
  if (!pendingDeleteItem) return;
  const id = pendingDeleteItem.id;
  closeConfirmDelete();
  await deleteItem(id);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentPin) {
    loadItems({ silent: true });
    loadMessages({ silent: true });
  }
});

window.addEventListener('online', () => {
  if (currentPin) {
    setSyncOnline(true);
    loadItems({ silent: true });
    loadMessages({ silent: true });
  }
});

window.addEventListener('offline', () => setSyncOnline(false));

// Bootstrap
async function init() {
  const savedPin = localStorage.getItem(PIN_STORAGE_KEY);
  if (!savedPin) {
    showPinScreen();
    return;
  }

  currentPin = savedPin;
  showAppScreen();
  await Promise.all([loadItems(), loadMessages({ silent: true })]);
  if (currentPin) {
    await startRealtime();
  }
}

init();
