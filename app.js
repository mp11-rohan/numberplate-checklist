// ============================================================
// MATRÍCULAS — lógica principal
// Persistencia con IndexedDB (robusta para 10.000 entradas + logs)
// ============================================================

const DB_NAME = 'matriculas-db';
const DB_VERSION = 1;
const STORE_MARKED = 'marked';   // key: number (0-9999) -> { number, markedAt }
const STORE_LOGS = 'logs';       // autoIncrement -> { number, valid, timestamp }

let db = null;
let currentInput = '';
let currentFilter = 'todos';
let pendingDeleteNumber = null;

// ------------------------------------------------------------
// DB SETUP
// ------------------------------------------------------------
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const _db = e.target.result;
      if (!_db.objectStoreNames.contains(STORE_MARKED)) {
        _db.createObjectStore(STORE_MARKED, { keyPath: 'number' });
      }
      if (!_db.objectStoreNames.contains(STORE_LOGS)) {
        const logStore = _db.createObjectStore(STORE_LOGS, { keyPath: 'id', autoIncrement: true });
        logStore.createIndex('by_number', 'number', { unique: false });
        logStore.createIndex('by_timestamp', 'timestamp', { unique: false });
      }
    };

    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = (e) => reject(e);
  });
}

function tx(storeNames, mode) {
  return db.transaction(storeNames, mode);
}

// ------------------------------------------------------------
// MARKED NUMBERS — CRUD
// ------------------------------------------------------------
function isMarked(number) {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_MARKED], 'readonly');
    const req = t.objectStore(STORE_MARKED).get(number);
    req.onsuccess = () => resolve(!!req.result);
    req.onerror = (e) => reject(e);
  });
}

function markNumber(number) {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_MARKED], 'readwrite');
    t.objectStore(STORE_MARKED).put({ number, markedAt: Date.now() });
    t.oncomplete = () => resolve();
    t.onerror = (e) => reject(e);
  });
}

function unmarkNumber(number) {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_MARKED], 'readwrite');
    t.objectStore(STORE_MARKED).delete(number);
    t.oncomplete = () => resolve();
    t.onerror = (e) => reject(e);
  });
}

function getAllMarked() {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_MARKED], 'readonly');
    const req = t.objectStore(STORE_MARKED).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = (e) => reject(e);
  });
}

function getMarkedCount() {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_MARKED], 'readonly');
    const req = t.objectStore(STORE_MARKED).count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = (e) => reject(e);
  });
}

// ------------------------------------------------------------
// LOGS — CRUD
// ------------------------------------------------------------
function addLog(number, valid) {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_LOGS], 'readwrite');
    t.objectStore(STORE_LOGS).add({ number, valid, timestamp: Date.now() });
    t.oncomplete = () => resolve();
    t.onerror = (e) => reject(e);
  });
}

function getAllLogs() {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_LOGS], 'readonly');
    const req = t.objectStore(STORE_LOGS).getAll();
    req.onsuccess = () => resolve(req.result.sort((a, b) => b.timestamp - a.timestamp));
    req.onerror = (e) => reject(e);
  });
}

function getLogCounts() {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_LOGS], 'readonly');
    const req = t.objectStore(STORE_LOGS).getAll();
    req.onsuccess = () => {
      const all = req.result;
      const valid = all.filter(l => l.valid).length;
      resolve({ valid, total: all.length });
    };
    req.onerror = (e) => reject(e);
  });
}

function deleteLogsForNumber(number) {
  return new Promise((resolve, reject) => {
    const t = tx([STORE_LOGS], 'readwrite');
    const store = t.objectStore(STORE_LOGS);
    const index = store.index('by_number');
    const req = index.openCursor(IDBKeyRange.only(number));
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    t.oncomplete = () => resolve();
    t.onerror = (e) => reject(e);
  });
}

// ------------------------------------------------------------
// FORMATTING HELPERS
// ------------------------------------------------------------
function pad4(n) {
  return String(n).padStart(4, '0');
}

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Hoy · ${time}`;
  const date = d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
  return `${date} · ${time}`;
}

// ------------------------------------------------------------
// TOAST
// ------------------------------------------------------------
let toastTimer = null;
function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.add('toast-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('toast-visible'), 1800);
}

// ------------------------------------------------------------
// PROGRESS UI
// ------------------------------------------------------------
async function refreshProgress() {
  const count = await getMarkedCount();
  document.getElementById('progress-current').textContent = count.toLocaleString('es-ES');
  const pct = (count / 10000) * 100;
  document.getElementById('progress-fill').style.width = `${pct}%`;
}

// ------------------------------------------------------------
// HOME SCREEN — number entry
// ------------------------------------------------------------
function renderPlateDigits() {
  const digitsEl = document.getElementById('plate-digits');
  const padded = currentInput.padEnd(4, '·');
  digitsEl.textContent = padded;
}

function setPlateStatus(text, cls) {
  const el = document.getElementById('plate-status');
  el.textContent = text;
  el.classList.remove('status-repeated', 'status-valid');
  if (cls) el.classList.add(cls);
}

async function handleDigit(d) {
  if (currentInput.length >= 4) return;
  currentInput += d;
  renderPlateDigits();

  if (currentInput.length === 4) {
    await commitNumber();
  } else {
    setPlateStatus('Introduce un número');
  }
}

function handleBackspace() {
  currentInput = currentInput.slice(0, -1);
  renderPlateDigits();
  setPlateStatus('Introduce un número');
}

function handleClear() {
  currentInput = '';
  renderPlateDigits();
  setPlateStatus('Introduce un número');
}

async function commitNumber() {
  const number = parseInt(currentInput, 10);
  const alreadyMarked = await isMarked(number);

  if (alreadyMarked) {
    // repetido: log invalido, se marca en rojo en el log, NO se vuelve a tachar (ya lo estaba)
    await addLog(number, false);
    setPlateStatus(`${pad4(number)} ya estaba tachado`, 'status-repeated');
    showToast(`Repetido: ${pad4(number)}`);
  } else {
    await markNumber(number);
    await addLog(number, true);
    setPlateStatus(`${pad4(number)} tachado ✓`, 'status-valid');
    await refreshProgress();
  }

  // reset input tras una pequeña pausa visual
  setTimeout(() => {
    currentInput = '';
    renderPlateDigits();
  }, 550);
}

// ------------------------------------------------------------
// LIST SCREEN
// ------------------------------------------------------------
// Virtualizado: con hasta 10.000 items, crear todos los nodos DOM de
// golpe puede ir lento en móvil. Renderizamos en lotes (chunks) y
// vamos añadiendo más a medida que el usuario hace scroll.
let listNumbersCache = [];
let listRenderedCount = 0;
let listMarkedSetCache = new Set();
const LIST_CHUNK_SIZE = 300;
let listSentinelObserver = null;

async function renderList() {
  const grid = document.getElementById('list-grid');
  const markedArr = await getAllMarked();
  const markedSet = new Set(markedArr.map(m => m.number));

  let numbersToShow = [];
  if (currentFilter === 'todos') {
    for (let i = 0; i <= 9999; i++) numbersToShow.push(i);
  } else if (currentFilter === 'marcados') {
    numbersToShow = markedArr.map(m => m.number).sort((a, b) => a - b);
  } else {
    for (let i = 0; i <= 9999; i++) if (!markedSet.has(i)) numbersToShow.push(i);
  }

  listNumbersCache = numbersToShow;
  listMarkedSetCache = markedSet;
  listRenderedCount = 0;

  grid.innerHTML = '';

  if (numbersToShow.length === 0) {
    grid.innerHTML = `<div class="list-empty">No hay números en esta categoría</div>`;
    return;
  }

  grid.scrollTop = 0;
  renderNextListChunk();
}

function renderNextListChunk() {
  const grid = document.getElementById('list-grid');
  const end = Math.min(listRenderedCount + LIST_CHUNK_SIZE, listNumbersCache.length);

  const frag = document.createDocumentFragment();
  for (let i = listRenderedCount; i < end; i++) {
    const n = listNumbersCache[i];
    const div = document.createElement('div');
    div.className = 'list-item' + (listMarkedSetCache.has(n) ? ' marked' : '');
    div.textContent = pad4(n);
    frag.appendChild(div);
  }

  const oldSentinel = document.getElementById('list-sentinel');
  if (oldSentinel) oldSentinel.remove();

  grid.appendChild(frag);
  listRenderedCount = end;

  if (listRenderedCount < listNumbersCache.length) {
    const sentinel = document.createElement('div');
    sentinel.id = 'list-sentinel';
    sentinel.style.gridColumn = '1 / -1';
    sentinel.style.height = '1px';
    grid.appendChild(sentinel);

    if (listSentinelObserver) listSentinelObserver.disconnect();
    listSentinelObserver = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        renderNextListChunk();
      }
    }, { root: grid, rootMargin: '400px' });
    listSentinelObserver.observe(sentinel);
  }
}

function setFilter(filter) {
  currentFilter = filter;
  document.querySelectorAll('.filter-tab').forEach(tab => {
    tab.classList.toggle('filter-active', tab.dataset.filter === filter);
  });
  renderList();
}

// ------------------------------------------------------------
// LOGS SCREEN
// ------------------------------------------------------------
async function renderLogs() {
  const logs = await getAllLogs();
  const counts = await getLogCounts();

  document.getElementById('logs-valid-count').textContent = counts.valid.toLocaleString('es-ES');
  document.getElementById('logs-total-count').textContent = counts.total.toLocaleString('es-ES');

  const listEl = document.getElementById('logs-list');

  if (logs.length === 0) {
    listEl.innerHTML = `<div class="logs-empty">Todavía no hay registros</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const log of logs) {
    const entry = document.createElement('div');
    entry.className = 'log-entry' + (!log.valid ? ' log-repeated' : '');

    const left = document.createElement('div');
    left.className = 'log-entry-left';

    const numSpan = document.createElement('span');
    numSpan.className = 'log-number';
    numSpan.textContent = pad4(log.number);

    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = formatTime(log.timestamp);

    left.appendChild(numSpan);
    left.appendChild(timeSpan);

    const delBtn = document.createElement('button');
    delBtn.className = 'log-delete-btn';
    delBtn.setAttribute('aria-label', `Eliminar ${pad4(log.number)}`);
    delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z"/></svg>`;
    delBtn.addEventListener('click', () => openDeleteModal(log.number));

    entry.appendChild(left);
    entry.appendChild(delBtn);
    frag.appendChild(entry);
  }
  listEl.innerHTML = '';
  listEl.appendChild(frag);
}

// ------------------------------------------------------------
// DELETE FLOW (cascade: unmark + remove all logs for that number)
// ------------------------------------------------------------
function openDeleteModal(number) {
  pendingDeleteNumber = number;
  document.getElementById('modal-delete-number').textContent = pad4(number);
  document.getElementById('modal-delete').classList.add('modal-open');
}

function closeDeleteModal() {
  pendingDeleteNumber = null;
  document.getElementById('modal-delete').classList.remove('modal-open');
}

async function confirmDelete() {
  if (pendingDeleteNumber === null) return;
  const number = pendingDeleteNumber;

  await unmarkNumber(number);
  await deleteLogsForNumber(number);

  closeDeleteModal();
  showToast(`${pad4(number)} eliminado`);

  await refreshProgress();
  await renderLogs();
  // si la lista estaba visible, refrescarla también
  if (document.getElementById('screen-list').classList.contains('screen-active')) {
    await renderList();
  }
}

// ------------------------------------------------------------
// NAVIGATION
// ------------------------------------------------------------
function openScreen(id) {
  document.getElementById(id).classList.add('screen-active');
}

function closeScreen(id) {
  document.getElementById(id).classList.remove('screen-active');
}

// ------------------------------------------------------------
// EVENT WIRING
// ------------------------------------------------------------
function wireEvents() {
  // keypad
  document.querySelectorAll('.key[data-digit]').forEach(btn => {
    btn.addEventListener('click', () => handleDigit(btn.dataset.digit));
  });
  document.getElementById('key-back').addEventListener('click', handleBackspace);
  document.getElementById('key-clear').addEventListener('click', handleClear);

  // nav
  document.getElementById('btn-list').addEventListener('click', async () => {
    await renderList();
    openScreen('screen-list');
  });
  document.getElementById('btn-logs').addEventListener('click', async () => {
    await renderLogs();
    openScreen('screen-logs');
  });
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => closeScreen(`screen-${btn.dataset.close}`));
  });

  // filters
  document.querySelectorAll('.filter-tab').forEach(tab => {
    tab.addEventListener('click', () => setFilter(tab.dataset.filter));
  });

  // modal
  document.getElementById('modal-cancel').addEventListener('click', closeDeleteModal);
  document.getElementById('modal-confirm').addEventListener('click', confirmDelete);
  document.getElementById('modal-delete').addEventListener('click', (e) => {
    if (e.target.id === 'modal-delete') closeDeleteModal();
  });
}

// ------------------------------------------------------------
// INIT
// ------------------------------------------------------------
async function init() {
  await openDB();
  wireEvents();
  renderPlateDigits();
  await refreshProgress();

  // registrar service worker para funcionamiento offline
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('sw.js');
    } catch (err) {
      console.warn('Service worker registration failed:', err);
    }
  }
}

document.addEventListener('DOMContentLoaded', init);
