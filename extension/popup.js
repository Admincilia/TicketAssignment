const input  = document.getElementById('api-url');
const saveBtn = document.getElementById('save-btn');
const testBtn = document.getElementById('test-btn');
const status  = document.getElementById('status');

// Load saved value
chrome.storage.sync.get(['apiUrl'], (prefs) => {
  input.value = prefs.apiUrl || '';
});

function showStatus(msg, ok) {
  status.textContent = msg;
  status.className = ok ? 'ok' : 'err';
}

function normalise(url) {
  return url.trim().replace(/\/$/, '');
}

saveBtn.addEventListener('click', () => {
  const url = normalise(input.value);
  if (!url) { showStatus('Please enter a URL.', false); return; }
  chrome.storage.sync.set({ apiUrl: url }, () => {
    showStatus('Saved! Reload any open ServiceNow tabs.', true);
  });
});

testBtn.addEventListener('click', async () => {
  const url = normalise(input.value);
  if (!url) { showStatus('Please enter a URL first.', false); return; }
  showStatus('Testing…', true);
  try {
    const resp = await fetch(`${url}/locations`, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const n = (data.locations || []).length;
    showStatus(`Connected! ${n} location${n !== 1 ? 's' : ''} found.`, true);
  } catch (e) {
    showStatus(`Connection failed: ${e.message}`, false);
  }
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveBtn.click();
});
