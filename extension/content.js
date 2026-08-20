/**
 * Ticket Assignment — ServiceNow overlay panel.
 *
 * Injected into every ServiceNow page. Creates a draggable, collapsible
 * floating panel that talks to the shared FastAPI backend server.
 *
 * State is stored in chrome.storage.sync (API URL, chosen location,
 * panel position, collapsed state).
 */

const PANEL_HOST_ID = 'ta-overlay-host';
const POLL_MS = 5000;

let apiUrl = '';
let currentLocation = '';
let locations = [];
let state = null;
let pollTimer = null;
let panelHost = null;
let shadow = null;

// ------------------------------------------------------------------
// Bootstrap
// ------------------------------------------------------------------

function init() {
  if (document.getElementById(PANEL_HOST_ID)) return;

  chrome.storage.sync.get(['apiUrl', 'location', 'panelTop', 'panelRight', 'collapsed'], (prefs) => {
    apiUrl = prefs.apiUrl || '';
    currentLocation = prefs.location || '';

    buildPanel();

    const panel = shadow.getElementById('panel');
    if (prefs.panelTop) panel.style.top = prefs.panelTop;
    if (prefs.panelRight) panel.style.right = prefs.panelRight;
    if (prefs.collapsed) setCollapsed(true, false);

    if (!apiUrl) {
      showError('Set the API server URL via the extension toolbar button.');
      return;
    }

    fetchLocations().then(startPolling);
  });
}

// Re-inject when navigating inside ServiceNow's SPA
const _observer = new MutationObserver(() => {
  if (!document.getElementById(PANEL_HOST_ID)) init();
});
_observer.observe(document.body, { childList: true, subtree: false });

init();

// ------------------------------------------------------------------
// Panel HTML / Shadow DOM
// ------------------------------------------------------------------

function buildPanel() {
  panelHost = document.createElement('div');
  panelHost.id = PANEL_HOST_ID;
  shadow = panelHost.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :host { all: initial; }

  #panel {
    position: fixed;
    top: 80px;
    right: 20px;
    width: 290px;
    background: #1e1e2e;
    color: #cdd6f4;
    border-radius: 12px;
    box-shadow: 0 8px 32px rgba(0,0,0,.45), 0 0 0 1px #313244;
    z-index: 2147483647;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
    font-size: 13px;
    user-select: none;
    transition: box-shadow .15s;
  }
  #panel:hover { box-shadow: 0 12px 40px rgba(0,0,0,.55), 0 0 0 1px #45475a; }

  /* ---- Header ---- */
  #header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 9px 12px;
    background: #181825;
    border-radius: 12px 12px 0 0;
    cursor: move;
    border-bottom: 1px solid #313244;
  }
  #header-title {
    font-weight: 700;
    font-size: 12px;
    color: #cba6f7;
    letter-spacing: .6px;
    text-transform: uppercase;
    pointer-events: none;
  }
  #header-btns { display: flex; gap: 4px; }
  .hbtn {
    background: none;
    border: none;
    color: #585b70;
    cursor: pointer;
    font-size: 15px;
    width: 22px;
    height: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
  }
  .hbtn:hover { color: #cdd6f4; background: #313244; }

  /* ---- Body ---- */
  #body { padding: 12px; }
  #panel.collapsed #body { display: none; }
  #panel.collapsed { border-radius: 12px; }
  #panel.collapsed #header { border-radius: 12px; border-bottom: none; }

  /* ---- Error / loading ---- */
  #error-box {
    background: #3c1f28;
    color: #f38ba8;
    border-radius: 6px;
    padding: 8px 10px;
    font-size: 11px;
    margin-bottom: 10px;
    line-height: 1.4;
    display: none;
  }
  #loading { color: #585b70; font-size: 11px; text-align: center; margin-bottom: 8px; display: none; }

  /* ---- Location selector ---- */
  #loc-select {
    width: 100%;
    background: #313244;
    color: #cdd6f4;
    border: 1px solid #45475a;
    border-radius: 6px;
    padding: 5px 8px;
    font-size: 12px;
    margin-bottom: 12px;
    cursor: pointer;
    appearance: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%236c7086'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 8px center;
    padding-right: 24px;
  }
  #loc-select:focus { outline: 2px solid #cba6f7; outline-offset: 1px; }

  /* ---- Current person ---- */
  #cur-label { font-size: 10px; color: #6c7086; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 3px; }
  #cur-name  { font-size: 24px; font-weight: 700; color: #cdd6f4; min-height: 30px; margin-bottom: 2px; word-break: break-word; }
  #cur-sched { font-size: 11px; color: #6c7086; margin-bottom: 12px; min-height: 14px; }

  /* ---- Buttons ---- */
  #btn-row { display: flex; gap: 6px; margin-bottom: 12px; }
  .nav-btn {
    flex: 1;
    padding: 7px 4px;
    border-radius: 8px;
    border: 1px solid #45475a;
    background: #313244;
    color: #cdd6f4;
    font-size: 12px;
    cursor: pointer;
  }
  .nav-btn:hover { background: #45475a; }
  .nav-btn:active { transform: scale(.97); }
  #assign-btn {
    flex: 2;
    padding: 7px 8px;
    border-radius: 8px;
    border: none;
    background: #cba6f7;
    color: #1e1e2e;
    font-weight: 700;
    font-size: 13px;
    cursor: pointer;
  }
  #assign-btn:hover { background: #d4b8ff; }
  #assign-btn:active { transform: scale(.97); }
  #assign-btn:disabled { background: #45475a; color: #6c7086; cursor: not-allowed; transform: none; }

  /* ---- Status section ---- */
  #status-sec { border-top: 1px solid #313244; padding-top: 10px; }
  #status-hdr {
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
    font-size: 10px;
    color: #6c7086;
    text-transform: uppercase;
    letter-spacing: 1px;
    margin-bottom: 6px;
  }
  #status-hdr:hover { color: #cdd6f4; }
  #status-list { font-size: 11px; max-height: 130px; overflow-y: auto; line-height: 1.6; display: none; }
  #status-list.open { display: block; }
  .s-current { color: #f38ba8; }
  .s-name    { color: #89b4fa; font-weight: 600; }
  .s-upcoming { color: #a6e3a1; }
  .s-all-ok  { color: #a6e3a1; }
</style>

<div id="panel">
  <div id="header">
    <span id="header-title">🎫 Ticket Assignment</span>
    <div id="header-btns">
      <button class="hbtn" id="collapse-btn" title="Collapse / expand">−</button>
    </div>
  </div>
  <div id="body">
    <div id="error-box"></div>
    <div id="loading">Updating…</div>
    <select id="loc-select"><option value="">Loading…</option></select>
    <div id="cur-label">Current Assignment</div>
    <div id="cur-name">—</div>
    <div id="cur-sched"></div>
    <div id="btn-row">
      <button class="nav-btn" id="prev-btn">⟵ Prev</button>
      <button id="assign-btn" disabled>Assign Ticket</button>
      <button class="nav-btn" id="next-btn">Next ⟶</button>
    </div>
    <div id="status-sec">
      <div id="status-hdr">
        <span>Status Overview</span>
        <span id="status-arrow">▸</span>
      </div>
      <div id="status-list"></div>
    </div>
  </div>
</div>`;

  document.body.appendChild(panelHost);
  attachListeners();
}

// ------------------------------------------------------------------
// Event listeners
// ------------------------------------------------------------------

function attachListeners() {
  const panel     = shadow.getElementById('panel');
  const header    = shadow.getElementById('header');
  const collapseBtn = shadow.getElementById('collapse-btn');
  const locSelect = shadow.getElementById('loc-select');
  const prevBtn   = shadow.getElementById('prev-btn');
  const assignBtn = shadow.getElementById('assign-btn');
  const nextBtn   = shadow.getElementById('next-btn');
  const statusHdr = shadow.getElementById('status-hdr');
  const statusList = shadow.getElementById('status-list');
  const statusArrow = shadow.getElementById('status-arrow');

  // Collapse
  collapseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const collapsed = panel.classList.toggle('collapsed');
    collapseBtn.textContent = collapsed ? '+' : '−';
    chrome.storage.sync.set({ collapsed });
  });

  // Location change
  locSelect.addEventListener('change', () => {
    currentLocation = locSelect.value;
    chrome.storage.sync.set({ location: currentLocation });
    fetchState();
  });

  // Buttons
  prevBtn.addEventListener('click', () => rotateQueue('prev'));
  nextBtn.addEventListener('click', () => rotateQueue('next'));
  assignBtn.addEventListener('click', assignTicket);

  // Status toggle
  statusHdr.addEventListener('click', () => {
    const open = statusList.classList.toggle('open');
    statusArrow.textContent = open ? '▾' : '▸';
  });

  // Dragging
  let dragging = false, ox = 0, oy = 0;

  header.addEventListener('mousedown', (e) => {
    if (e.target !== header && e.target !== shadow.getElementById('header-title')) return;
    dragging = true;
    const rect = panel.getBoundingClientRect();
    ox = e.clientX - rect.left;
    oy = e.clientY - rect.top;
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const x = e.clientX - ox;
    const y = e.clientY - oy;
    panel.style.left  = `${Math.max(0, x)}px`;
    panel.style.top   = `${Math.max(0, y)}px`;
    panel.style.right = 'auto';
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    chrome.storage.sync.set({
      panelTop:   panel.style.top,
      panelRight: panel.style.right,
    });
  });
}

// ------------------------------------------------------------------
// API calls
// ------------------------------------------------------------------

async function apiFetch(path, method = 'GET') {
  const url = apiUrl.replace(/\/$/, '') + path;
  const resp = await fetch(url, { method });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({}));
    throw new Error(body.detail || `HTTP ${resp.status}`);
  }
  return resp.json();
}

async function fetchLocations() {
  try {
    const data = await apiFetch('/locations');
    locations = data.locations || [];

    const sel = shadow.getElementById('loc-select');
    sel.innerHTML = locations.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join('');

    if (locations.length === 0) {
      showError('No locations found in the database.');
      return;
    }

    if (!currentLocation || !locations.includes(currentLocation)) {
      currentLocation = locations[0];
      chrome.storage.sync.set({ location: currentLocation });
    }
    sel.value = currentLocation;
  } catch (e) {
    showError(`Cannot reach API server: ${e.message}`);
  }
}

async function fetchState() {
  if (!apiUrl || !currentLocation) return;
  showLoading(true);
  try {
    state = await apiFetch(`/locations/${encodeURIComponent(currentLocation)}/state`);
    hideError();
    renderState();
  } catch (e) {
    showError(e.message);
  } finally {
    showLoading(false);
  }
}

async function assignTicket() {
  if (!currentLocation) return;
  disableButtons(true);
  try {
    await apiFetch(`/locations/${encodeURIComponent(currentLocation)}/assign`, 'POST');
    await fetchState();
  } catch (e) {
    showError(e.message);
  } finally {
    disableButtons(false);
  }
}

async function rotateQueue(direction) {
  if (!currentLocation) return;
  disableButtons(true);
  try {
    await apiFetch(`/locations/${encodeURIComponent(currentLocation)}/rotate?direction=${direction}`, 'POST');
    await fetchState();
  } catch (e) {
    showError(e.message);
  } finally {
    disableButtons(false);
  }
}

// ------------------------------------------------------------------
// Polling
// ------------------------------------------------------------------

function startPolling() {
  fetchState();
  pollTimer = setInterval(fetchState, POLL_MS);
}

// ------------------------------------------------------------------
// Render
// ------------------------------------------------------------------

function renderState() {
  if (!state) return;

  shadow.getElementById('cur-name').textContent = state.current || '—';

  const sched = state.schedule_today || [];
  shadow.getElementById('cur-sched').textContent =
    sched.length ? `Today: ${sched.join(', ')}` : '';

  const assignBtn = shadow.getElementById('assign-btn');
  assignBtn.disabled = !state.current;

  renderStatusOverview();
}

function renderStatusOverview() {
  const list = shadow.getElementById('status-list');
  const current = state.current_statuses || [];
  const upcoming = state.upcoming_statuses || [];
  let html = '';

  if (current.length === 0 && upcoming.length === 0) {
    html = `<div class="s-all-ok">All team members available</div>`;
  } else {
    if (current.length) {
      html += current.map(s => {
        const until = s.until ? ` (until ${s.until})` : '';
        return `<div><span class="s-name">${esc(s.name)}</span>: <span class="s-current">${esc(s.status)}${until}</span></div>`;
      }).join('');
    }
    if (upcoming.length) {
      if (current.length) html += '<div style="height:4px"></div>';
      html += upcoming.map(s =>
        `<div><span class="s-name">${esc(s.name)}</span>: <span class="s-upcoming">${esc(s.status)} ${s.from}→${s.to}</span></div>`
      ).join('');
    }
  }

  list.innerHTML = html;
}

// ------------------------------------------------------------------
// UI helpers
// ------------------------------------------------------------------

function showError(msg) {
  const box = shadow.getElementById('error-box');
  box.textContent = msg;
  box.style.display = 'block';
}

function hideError() {
  shadow.getElementById('error-box').style.display = 'none';
}

function showLoading(v) {
  shadow.getElementById('loading').style.display = v ? 'block' : 'none';
}

function disableButtons(v) {
  ['prev-btn', 'assign-btn', 'next-btn'].forEach(id => {
    shadow.getElementById(id).disabled = v;
  });
}

function setCollapsed(v, save = true) {
  const panel = shadow.getElementById('panel');
  const btn = shadow.getElementById('collapse-btn');
  panel.classList.toggle('collapsed', v);
  btn.textContent = v ? '+' : '−';
  if (save) chrome.storage.sync.set({ collapsed: v });
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Listen for API URL changes made in the popup while the panel is open
chrome.storage.onChanged.addListener((changes) => {
  if (changes.apiUrl) {
    apiUrl = changes.apiUrl.newValue || '';
    clearInterval(pollTimer);
    if (apiUrl) fetchLocations().then(startPolling);
    else showError('Set the API server URL via the extension toolbar button.');
  }
});
