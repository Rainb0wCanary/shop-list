import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const SUPABASE_URL = 'https://ljfadkehwabkrkeufqtc.supabase.co';
const SUPABASE_KEY = 'sb_publishable_uk3pqJbQm4KQGy3uH4OLeQ_F33ya5Fl';
const PIN_STORAGE_KEY = 'shop_list_pin_v1';

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { params: { eventsPerSecond: 5 } },
});

// State
let currentPin = '';
let items = [];
let editingId = null;
let realtimeChannel = null;
let pollTimer = null;
let toastTimer = null;
let isFetching = false;

// DOM refs
const pinScreen = document.getElementById('pin-screen');
const pinForm = document.getElementById('pin-form');
const pinInput = document.getElementById('pin-input');
const pinSubmit = document.getElementById('pin-submit');
const pinError = document.getElementById('pin-error');

const appShell = document.getElementById('app-shell');
const remainingBadge = document.getElementById('remaining-badge');
const syncStatus = document.getElementById('sync-status');
const syncLabel = syncStatus.querySelector('.sync-label');
const refreshBtn = document.getElementById('refresh-btn');
const lockBtn = document.getElementById('lock-btn');

const loadingState = document.getElementById('loading-state');
const emptyState = document.getElementById('empty-state');
const todoSection = document.getElementById('todo-section');
const todoCount = document.getElementById('todo-count');
const todoList = document.getElementById('todo-list');
const boughtSection = document.getElementById('bought-section');
const boughtCount = document.getElementById('bought-count');
const boughtList = document.getElementById('bought-list');
const clearBoughtBtn = document.getElementById('clear-bought-btn');

const addForm = document.getElementById('add-form');
const itemTitleInput = document.getElementById('item-title');
const itemNoteInput = document.getElementById('item-note');
const toggleNoteBtn = document.getElementById('toggle-note-btn');
const noteRow = document.getElementById('note-row');

const editBackdrop = document.getElementById('edit-backdrop');
const editForm = document.getElementById('edit-form');
const editTitleInput = document.getElementById('edit-title');
const editNoteInput = document.getElementById('edit-note');
const editCloseBtn = document.getElementById('edit-close-btn');
const editDeleteBtn = document.getElementById('edit-delete-btn');

const toastEl = document.getElementById('toast');

// Helpers
function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2400);
}

function haptic() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(10);
  }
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
    .subscribe((status) => {
      setSyncOnline(status === 'SUBSCRIBED');
    });

  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      loadItems({ silent: true });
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

function notifyPeers() {
  if (realtimeChannel) {
    realtimeChannel.send({
      type: 'broadcast',
      event: 'sync',
      payload: { ts: Date.now() },
    });
  }
}

// RPC wrappers
async function verifyPin(pin) {
  const { data, error } = await supabase.rpc('shop_verify_pin', { p_pin: pin });
  if (error) throw error;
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
    const { data, error } = await supabase.rpc('shop_get_items', { p_pin: currentPin });
    if (error) {
      if (error.message?.includes('INVALID_PIN') || error.code === '28000') {
        localStorage.removeItem(PIN_STORAGE_KEY);
        currentPin = '';
        showPinScreen('PIN-код изменился, введите заново');
        return;
      }
      throw error;
    }
    items = Array.isArray(data) ? data : [];
    render();
  } catch (err) {
    console.error('loadItems error:', err);
    if (!silent) showToast('Не удалось загрузить список');
  } finally {
    isFetching = false;
    loadingState.hidden = true;
    refreshBtn.classList.remove('spinning');
  }
}

async function addItems(rawTitle, rawNote) {
  const note = rawNote.trim();
  // Support comma-separated quick entry like "молоко, хлеб, сыр"
  const parts = rawTitle
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) return;

  haptic();

  // Optimistic placeholders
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
      const { data, error } = await supabase.rpc('shop_add_item', {
        p_pin: currentPin,
        p_title: entry.title,
        p_note: entry.note,
      });
      if (error) throw error;
      const idx = items.findIndex((x) => x.id === entry.tempId);
      if (idx !== -1 && data) items[idx] = data;
    }
    render();
    notifyPeers();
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

  // Optimistic update
  item.is_bought = nextBought;
  item.bought_at = nextBought ? new Date().toISOString() : null;
  render();

  try {
    const { data, error } = await supabase.rpc('shop_toggle_item', {
      p_pin: currentPin,
      p_id: id,
      p_bought: nextBought,
    });
    if (error) throw error;
    if (data) {
      const idx = items.findIndex((x) => x.id === id);
      if (idx !== -1) items[idx] = data;
      render();
    }
    notifyPeers();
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
    const { error } = await supabase.rpc('shop_delete_item', {
      p_pin: currentPin,
      p_id: id,
    });
    if (error) throw error;
    notifyPeers();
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
    const { data, error } = await supabase.rpc('shop_update_item', {
      p_pin: currentPin,
      p_id: id,
      p_title: title,
      p_note: note,
    });
    if (error) throw error;
    if (data) {
      const idx = items.findIndex((x) => x.id === id);
      if (idx !== -1) items[idx] = data;
      render();
    }
    notifyPeers();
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
    const { error } = await supabase.rpc('shop_clear_bought', { p_pin: currentPin });
    if (error) throw error;
    notifyPeers();
    showToast(`Очищено: ${boughtItems.length}`);
  } catch (err) {
    console.error('clearBought error:', err);
    items = prevItems;
    render();
    showToast('Не удалось очистить');
  }
}

// Rendering
function createItemElement(item) {
  const li = document.createElement('li');
  li.className = `item-card${item.is_bought ? ' is-bought' : ''}`;
  li.dataset.id = String(item.id);

  const mainBtn = document.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'item-main';
  mainBtn.setAttribute('aria-pressed', String(item.is_bought));
  mainBtn.innerHTML = `
    <span class="check-circle" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <path d="M20 6 9 17l-5-5" />
      </svg>
    </span>
    <span class="item-text">
      <span class="item-title"></span>
      ${item.note ? '<span class="item-note"></span>' : ''}
    </span>
  `;
  mainBtn.querySelector('.item-title').textContent = item.title;
  if (item.note) {
    mainBtn.querySelector('.item-note').textContent = item.note;
  }
  mainBtn.addEventListener('click', () => toggleItem(item.id));

  const actions = document.createElement('div');
  actions.className = 'item-actions';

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
  delBtn.addEventListener('click', () => deleteItem(item.id));

  actions.append(editBtn, delBtn);
  li.append(mainBtn, actions);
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

// Event listeners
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
    await loadItems();
    await startRealtime();
  } catch (err) {
    console.error('verifyPin error:', err);
    pinError.textContent = 'Ошибка соединения, попробуйте ещё раз';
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

toggleNoteBtn.addEventListener('click', () => {
  const willShow = noteRow.hidden;
  noteRow.hidden = !willShow;
  toggleNoteBtn.classList.toggle('active', willShow);
  toggleNoteBtn.setAttribute('aria-expanded', String(willShow));
  if (willShow) itemNoteInput.focus();
});

refreshBtn.addEventListener('click', () => loadItems());

lockBtn.addEventListener('click', () => {
  localStorage.removeItem(PIN_STORAGE_KEY);
  currentPin = '';
  items = [];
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
  const id = editingId;
  closeEditModal();
  await deleteItem(id);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentPin) {
    loadItems({ silent: true });
  }
});

window.addEventListener('online', () => {
  if (currentPin) {
    setSyncOnline(true);
    loadItems({ silent: true });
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
  await loadItems();
  if (currentPin) {
    await startRealtime();
  }
}

init();
