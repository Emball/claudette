// content.js — injects export buttons into claude.ai

function setIconFill() {}

// ── CSS injected once ────────────────────────────────────────────────────────

function injectStyles() {
  if (document.getElementById('cce-styles')) return;
  const s = document.createElement('style');
  s.id = 'cce-styles';
  s.textContent = `
    @keyframes cce-fadein {
      from { opacity: 0; transform: translateY(-2px); }
      to   { opacity: 1; transform: translateY(0);    }
    }
    [data-cce="chat-export"],
    [data-cce="chat-copy"],
    [data-cce="sel-export"] {
      background: #2e2e2e !important;
      border-radius: 8px !important;
      animation: cce-fadein 0.18s ease both;
    }
    [data-cce="chat-export"] {
      position: relative;
      right: 1.5px;
    }
    [data-cce="chat-copy"] {
      position: relative;
      right: 3px;
    }
    [data-cce="chat-export"]:hover,
    [data-cce="chat-copy"]:hover,
    [data-cce="sel-export"]:hover {
      background: #383838 !important;
    }

    [data-cce-upgrade-hidden] { display: none !important; }

    .cce-progress-bar-wrap {
      position: absolute;
      left: 50%;
      transform: translateX(-50%);
      top: calc(100% + 6px);
      z-index: 9999;
      background: #1e1e1e;
      border: 1px solid #333;
      border-radius: 8px;
      padding: 8px 10px 6px;
      width: 220px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.5);
      transition: opacity 0.2s;
    }
    .cce-progress-label {
      font-size: 10px;
      color: #aaa;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      margin-bottom: 5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cce-progress-track {
      width: 100%;
      height: 3px;
      background: #2e2e2e;
      border-radius: 2px;
      overflow: hidden;
    }
    .cce-progress-fill {
      height: 100%;
      background: #7a9a7a;
      border-radius: 2px;
      width: 0%;
      transition: width 0.3s ease;
    }
  `;
  document.head.appendChild(s);
}

// ── Global progress state ────────────────────────────────────────────────────

let _progressPct = 0;
let _progressLabel = '';
let _progressBars = [];

function _updateAllBars() {
  for (const b of _progressBars) {
    if (!b || !b.fill) continue;
    b.fill.style.width = (_progressPct * 100).toFixed(1) + '%';
    if (b.label) b.label.textContent = _progressLabel;
  }
  try {
    chrome.storage.local.set({ cce_progress: { pct: _progressPct, label: _progressLabel } });
  } catch(e) {}
}

window.cceProgress = function(phase, current, total, label) {
  const pct = total > 0 ? Math.min(current / total, 1) : 0;
  _progressPct = pct;

  if (phase === 'image') {
    _progressLabel = `${label} (${current + 1}/${total})`;
  } else if (phase === 'message') {
    _progressLabel = `Processing messages… (${current + 1}/${total})`;
  } else if (phase === 'conv') {
    _progressLabel = `Chat ${Math.min(Math.floor(current) + 1, total)}/${total}: ${label}`;
  } else if (phase === 'zipping') {
    _progressLabel = label;
  } else if (phase === 'done') {
    _progressLabel = 'Done';
    _progressPct = 1;
  } else if (phase === 'start') {
    _progressLabel = `Starting: ${label}`;
    _progressPct = 0;
  }

  document.querySelectorAll('[data-cce]').forEach(btn => setIconFill(btn, _progressPct));
  _updateAllBars();
};

// ── Progress bar factory ─────────────────────────────────────────────────────

function createProgressBar(anchorEl) {
  const wrap  = document.createElement('div');
  wrap.className = 'cce-progress-bar-wrap';

  const lbl   = document.createElement('div');
  lbl.className = 'cce-progress-label';
  lbl.textContent = 'Starting…';

  const track = document.createElement('div');
  track.className = 'cce-progress-track';

  const fill  = document.createElement('div');
  fill.className = 'cce-progress-fill';

  track.appendChild(fill);
  wrap.appendChild(lbl);
  wrap.appendChild(track);

  const bar = { wrap, fill, label: lbl };
  _progressBars.push(bar);

  anchorEl.style.position = 'relative';
  anchorEl.appendChild(wrap);

  return bar;
}

function removeProgressBar(bar) {
  _progressBars = _progressBars.filter(b => b !== bar);
  bar.wrap?.remove();
}

// ── Settings ─────────────────────────────────────────────────────────────────

function sendToBackground(action, extra = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...extra }, res => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.success) return reject(new Error(res?.error || 'unknown error'));
      resolve(res);
    });
  });
}

async function getOrgId() {
  const res = await sendToBackground('detectOrgId');
  return res.orgId;
}

function extractConvIdFromUrl(url) {
  const m = url.match(/\/chat\/([a-f0-9-]{36})/i);
  return m ? m[1] : null;
}

function getCurrentChatId() {
  return extractConvIdFromUrl(window.location.href);
}

// ── Cancel button detection — scoped to /chats selection bar only ────────────
// The selection bar Cancel only appears when conversations are checked.
// The message-edit Cancel appears when editing a human message in a chat.
// Definitive discriminator: if no checkboxes are checked, whatever Cancel
// button exists on screen is NOT the selection bar — don't touch it.

function findCancelButton() {
  const hasChecked = document.querySelector('input[type="checkbox"]:checked');
  if (!hasChecked) return null;

  return Array.from(document.querySelectorAll('button[data-cds="Button"]')).find(btn => {
    const span = btn.querySelector('span.inline-flex');
    return span && span.textContent.trim() === 'Cancel';
  }) || null;
}

function getSelectedConvIds() {
  const ids = [];
  document.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
    let el = cb.parentElement;
    while (el && el !== document.body) {
      const anchor = el.querySelector('a[href*="/chat/"]');
      if (anchor) {
        const id = extractConvIdFromUrl(anchor.href);
        if (id && !ids.includes(id)) ids.push(id);
        break;
      }
      el = el.parentElement;
    }
  });
  console.log('[cce] selected conv ids:', ids);
  return ids;
}

// ── Export runners ────────────────────────────────────────────────────────────

async function runExport(btn, exportFn) {
  if (btn) { btn.style.opacity = '0.5'; btn.style.pointerEvents = 'none'; }

  setIconFill(btn, 0);
  _progressPct = 0;
  _progressLabel = 'Starting…';

  const anchor = btn?.parentElement || btn;
  const bar = anchor ? createProgressBar(anchor) : null;

  try {
    await ensureLibs();
    await exportFn();
  } catch (err) {
    console.error('[cce] export failed:', err.message);
    if (bar) { bar.label.textContent = 'Error: ' + err.message; }
  } finally {
    if (btn) { btn.style.opacity = '1'; btn.style.pointerEvents = ''; }
    setIconFill(btn, 1);
    if (bar) setTimeout(() => removeProgressBar(bar), 8000);
  }
}

async function exportSelected() {
  const ids = getSelectedConvIds();
  if (ids.length === 0) { console.warn('[cce] no selected conversations found'); return; }
  const btn = document.querySelector('[data-cce="sel-export"]');
  await runExport(btn, async () => {
    const settings = await loadSettings();
    const orgId    = await getOrgId();
    const res      = await sendToBackground('selectedExport', { orgId, convIds: ids });
    await exportBulk(res.results, settings);
  });
}

async function exportCurrentChat() {
  const convId = getCurrentChatId();
  if (!convId) { console.warn('[cce] could not get current chat ID from URL'); return; }
  const btn = document.querySelector('[data-cce="chat-export"]');
  await runExport(btn, async () => {
    const settings = await loadSettings();
    const orgId    = await getOrgId();
    const res      = await sendToBackground('fetchConversation', { orgId, convId });
    await exportSingle(res.data, settings);
  });
}

async function copyCurrentChat() {
  const convId = getCurrentChatId();
  if (!convId) { console.warn('[cce] could not get current chat ID from URL'); return; }
  const btn = document.querySelector('[data-cce="chat-copy"]');
  await runExport(btn, async () => {
    const settings = await loadSettings();
    const orgId    = await getOrgId();
    const res      = await sendToBackground('fetchConversation', { orgId, convId });
    // copyChatText lives in exporter.js — falls back to exportSingle text if not defined
    if (typeof window.copyChatText === 'function') {
      await window.copyChatText(res.data, settings);
    } else {
      // Inline fallback: use conversationToText and write to clipboard
      await ensureLibs();
      const { text } = await window._cceConversationToText(res.data, settings);
      await navigator.clipboard.writeText(text);
    }
  });
}

// ── Button injection ──────────────────────────────────────────────────────────

function injectSelectionBarButton() {
  if (document.querySelector('[data-cce="sel-export"]')) return;
  const cancelBtn = findCancelButton();
  if (!cancelBtn) return;
  const buttonRow = cancelBtn.parentElement;
  if (!buttonRow) return;

  const btn = document.createElement('button');
  btn.setAttribute('data-cce', 'sel-export');
  btn.setAttribute('title', 'Export selected chats');
  btn.setAttribute('data-cds', 'Button');
  btn.setAttribute('aria-pressed', 'false');
  btn.innerHTML = `<span aria-hidden="true" class="absolute -z-[1] rounded-[inherit] inset-0 cds-btn-squish"></span><span class="inline-flex min-w-0 items-center gap-1 ">Export</span>`;
  btn.className = cancelBtn.className;
  btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); exportSelected(); });
  buttonRow.insertBefore(btn, cancelBtn);
  console.log('[cce] selection bar export button injected');
}

function injectChatTopBarButton() {
  if (!!document.querySelector('[data-cce="chat-export"]') &&
      !!document.querySelector('[data-cce="chat-copy"]')) return;
  if (!getCurrentChatId()) return;

  const shareBtn = Array.from(document.querySelectorAll('button')).find(btn =>
    btn.textContent.trim() === 'Share' || btn.textContent.trim().includes('Share')
  );
  if (!shareBtn) return;

  // Wrap the extension buttons in a single container so nothing can slip between them and Share.
  // The container is inserted as one unit immediately before Share.
  const wrap = document.createElement('div');
  wrap.setAttribute('data-cce', 'btn-wrap');
  wrap.style.cssText = 'display:inline-flex;gap:0;';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.setAttribute('data-cce', 'chat-copy');
  copyBtn.setAttribute('title', 'Copy this chat to clipboard');
  copyBtn.setAttribute('aria-pressed', 'false');
  copyBtn.className = shareBtn.className;
  copyBtn.innerHTML = `<span aria-hidden="true" class="absolute -z-[1] rounded-[inherit] inset-0 cds-btn-squish"></span><span class="inline-flex min-w-0 items-center gap-1 ">Copy</span>`;
  copyBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); copyCurrentChat(); });

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.setAttribute('data-cce', 'chat-export');
  exportBtn.setAttribute('title', 'Export this chat');
  exportBtn.setAttribute('aria-pressed', 'false');
  exportBtn.className = shareBtn.className;
  exportBtn.innerHTML = `<span aria-hidden="true" class="absolute -z-[1] rounded-[inherit] inset-0 cds-btn-squish"></span><span class="inline-flex min-w-0 items-center gap-1 ">Export</span>`;
  exportBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); exportCurrentChat(); });

  wrap.appendChild(copyBtn);
  wrap.appendChild(makeChainButton(shareBtn.className));
  wrap.appendChild(exportBtn);
  shareBtn.parentElement.insertBefore(wrap, shareBtn);
  console.log('[cce] chat top bar buttons injected');
}

// ── Script loader ─────────────────────────────────────────────────────────────

async function ensureLibs() {
  const missing = [
    ['JSZip', typeof JSZip],
    ['processTranscript', typeof processTranscript],
    ['exportBulk', typeof exportBulk],
    ['ImageClassifier', typeof ImageClassifier],
  ].filter(([, t]) => t === 'undefined').map(([name]) => name);
  if (missing.length) {
    console.error('[cce] content-script libraries missing:', missing.join(', '));
    throw new Error(`Claudette libraries not loaded: ${missing.join(', ')}`);
  }
}

// ── Injection orchestration ───────────────────────────────────────────────────
// Single poll loop drives everything. Two modes:
//   FAST (50ms) — active while we need to inject but haven't yet
//   IDLE (2000ms) — once buttons are in place, just a heartbeat check
//
// MutationObserver kicks the loop back to FAST whenever the DOM changes,
// so React re-renders that nuke our buttons get caught immediately.
// URL changes clear stale state and force a FAST cycle.

let _lastShareBtn  = null;
let _lastCancelBtn = null;
let _lastUrl       = location.href;
let _pollTimer     = null;
let _fastMode      = true;  // start fast until first successful inject
let _fastStreak    = 0;
const FAST_STREAK_MAX = 200;

function needsInjection() {
  if (getCurrentChatId() && !document.querySelector('[data-cce="chat-export"]')) return true;
  if (findCancelButton()  && !document.querySelector('[data-cce="sel-export"]'))  return true;
  return false;
}

function tryInject() {
  const urlChanged = location.href !== _lastUrl;
  if (urlChanged) {
    _lastUrl = location.href;
    _fastStreak = 0;
    _lastShareBtn  = null;
    _lastCancelBtn = null;
    closeChainPicker();
    document.querySelectorAll('[data-cce]').forEach(el => el.remove());
    recordChainVisit(getCurrentChatId());
  }

  if (location.pathname === '/new' && !document.querySelector('[data-cce="chat-chain"]'))
    document.body.append(makeChainButton('cce-chain-float'));

  // Chat top bar
  const shareBtn = Array.from(document.querySelectorAll('button')).find(btn =>
    btn.textContent.trim() === 'Share' || btn.textContent.trim().includes('Share')
  );
  if (getCurrentChatId() && shareBtn && (shareBtn !== _lastShareBtn || !document.querySelector('[data-cce="chat-export"]'))) {
    _lastShareBtn = shareBtn;
    closeChainPicker();
    document.querySelectorAll('[data-cce="btn-wrap"], [data-cce="chat-export"], [data-cce="chat-copy"]').forEach(el => el.remove());
    injectChatTopBarButton();
  }

  // Selection bar
  const cancelBtn = findCancelButton();
  if (cancelBtn && (cancelBtn !== _lastCancelBtn || !document.querySelector('[data-cce="sel-export"]'))) {
    _lastCancelBtn = cancelBtn;
    document.querySelectorAll('[data-cce="sel-export"]').forEach(el => el.remove());
    injectSelectionBarButton();
  }
  if (!cancelBtn) _lastCancelBtn = null;
  if (hideUpgradePrompts) updateUpgradePrompts();
}

function poll() {
  clearTimeout(_pollTimer);
  tryInject();
  _fastMode = needsInjection();
  _fastStreak = _fastMode ? _fastStreak + 1 : 0;
  const wait = !_fastMode ? 2000 : _fastStreak > FAST_STREAK_MAX ? 500 : 50;
  _pollTimer = setTimeout(poll, wait);
}

// MutationObserver: kick back to fast mode on any DOM change,
// but debounce so we don't call tryInject on every single node insertion.
let _mutationTimer = null;
function onMutation() {
  if (!_fastMode) {
    // Re-enter fast mode immediately so the next poll fires in 50ms
    _fastMode = true;
    clearTimeout(_pollTimer);
    _pollTimer = setTimeout(poll, 50);
  }
  // Debounced direct inject attempt — catches changes the poll might lag on
  clearTimeout(_mutationTimer);
  _mutationTimer = setTimeout(tryInject, 100);
}

// ── Upgrade prompts ──────────────────────────────────────────────────────────

let hideUpgradePrompts = false;

function upgradeText(element) {
  return element.textContent.replace(/\s+/g, ' ').trim();
}

function upgradePromptTargets() {
  const targets = new Set();
  for (const badge of document.querySelectorAll('span.border.text-accent.rounded-3xl')) {
    const wrapper = badge.parentElement;
    if (wrapper?.matches('span.contents') && wrapper.parentElement &&
        /^Code\s*Upgrade$/.test(upgradeText(wrapper.parentElement)) && upgradeText(badge) === 'Upgrade')
      targets.add(badge);
  }

  for (const link of document.querySelectorAll('a.cds-text-link-underline')) {
    const wrapper = link.parentElement;
    const pill = wrapper?.parentElement;
    if (wrapper?.matches('span') && pill?.matches('div.inline-flex.items-center.rounded-lg.h-control') &&
        /^Free plan\s*(?:·|•)?\s*Upgrade(?:\s*[×✕])?$/.test(upgradeText(pill)) &&
        upgradeText(link) === 'Upgrade')
      targets.add(pill);
  }
  return targets;
}

function updateUpgradePrompts() {
  const targets = hideUpgradePrompts ? upgradePromptTargets() : new Set();
  for (const element of document.querySelectorAll('[data-cce-upgrade-hidden]')) {
    if (!targets.has(element)) element.removeAttribute('data-cce-upgrade-hidden');
  }
  for (const element of targets) element.setAttribute('data-cce-upgrade-hidden', '');
}

function applyHideUpgradePrompts(enabled) {
  hideUpgradePrompts = enabled;
  updateUpgradePrompts();
}

async function init() {
  injectStyles();
  recordChainVisit(getCurrentChatId());
  window.addEventListener('focus', () => recordChainVisit(getCurrentChatId()));
  poll();
  const observer = new MutationObserver(onMutation);
  observer.observe(document.body, { childList: true, subtree: true });
  console.log('[cce] initialized');
}

init();

// ── STT persist bridge ────────────────────────────────────────────────────────
// stt_patch.js runs in the page world at document_start where chrome.storage
// is unavailable. We bridge the setting via a CustomEvent dispatched from here.

function dispatchSttPersist(enabled) {
  window.dispatchEvent(new CustomEvent('_cce_stt_persist', { detail: enabled }));
}

chrome.storage.sync.get({ sttPersist: false, hideUpgradePrompts: false }, (data) => {
  dispatchSttPersist(data.sttPersist);
  applyHideUpgradePrompts(data.hideUpgradePrompts);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  if ('sttPersist' in changes) dispatchSttPersist(!!changes.sttPersist.newValue);
  if ('hideUpgradePrompts' in changes) applyHideUpgradePrompts(!!changes.hideUpgradePrompts.newValue);
});

// ── Library export (triggered from popup) ────────────────────────────────────
// The content script reads the compressed snapshot and builds ZIPs locally. Only
// control messages and final counts pass between the popup and the tab.

const LIBRARY_PART_BYTES = 16 * 1024 * 1024;
let libraryExportRunning = false;

function zipSlug(s) {
  return String(s).replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'account';
}

async function exportLibraryChunks(settings) {
  let currentOrg = null;
  if (settings.images) {
    try { currentOrg = await getOrgId(); }
    catch (err) { console.warn('[cce] library export: could not detect the logged-in account:', err.message); }
  }

  const { library = {}, accountRegistry = {} } = await chrome.storage.local.get(['library', 'accountRegistry']);
  let total = 0, parts = 0, skipped = 0;
  for (const [orgId, entries] of Object.entries(library)) {
    const label = libraryAccountLabel(accountRegistry, orgId, orgId.slice(0, 8));
    const accountSettings = { ...settings, images: settings.images && orgId === currentOrg };
    const chats = Object.values(entries).sort((a, b) =>
      (a.created_at || '').localeCompare(b.created_at || '') || a.uuid.localeCompare(b.uuid));
    let batch = [], batchBytes = 0, part = 1;

    const downloadPart = async () => {
      await exportBulk(batch, accountSettings, {
        zipName: `claudette_${zipSlug(label)}_part${part}.zip`,
        progressPrefix: `${label} · part ${part}`,
      });
      total += batch.length;
      parts++;
      part++;
      batch = [];
      batchBytes = 0;
    };

    for (const chat of chats) {
      let decoded;
      try {
        decoded = await decodeLibraryArchive(chat.messages_z);
      } catch (err) {
        skipped++;
        console.error(`[cce] could not read archived chat ${chat.uuid}:`, err.message);
        continue;
      }
      if (batch.length && batchBytes + decoded.bytes > LIBRARY_PART_BYTES) await downloadPart();
      batch.push({
        success: true,
        data: {
          uuid: chat.uuid,
          name: chat.name || chat.uuid,
          created_at: chat.created_at || null,
          updated_at: chat.updated_at || null,
          current_leaf_message_uuid: chat.current_leaf_message_uuid || null,
          chat_messages: decoded.messages,
        },
      });
      batchBytes += decoded.bytes;
      if (batchBytes >= LIBRARY_PART_BYTES) await downloadPart();
    }
    if (batch.length) await downloadPart();
  }
  return { total, parts, skipped };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action !== 'exportLibraryZip') return;
  if (libraryExportRunning) {
    sendResponse({ success: false, error: 'Library export already running' });
    return false;
  }
  libraryExportRunning = true;
  (async () => {
    try {
      await ensureLibs();
      const settings = await loadSettings();
      const counts = await exportLibraryChunks(settings);
      sendResponse({ success: true, ...counts });
    } catch (err) {
      console.error('[cce] exportLibraryZip failed:', err.message);
      sendResponse({ success: false, error: err.message });
    } finally {
      libraryExportRunning = false;
    }
  })();
  return true;
});

// ── Auto-sync trigger ─────────────────────────────────────────────────────────
// With auto-sync on, ask the service worker to sync the logged-in account once per page
// load, periodically while the tab stays open, and right when the toggle is switched on.
// The worker skips accounts synced recently and ignores requests while a sync is running.

const AUTO_SYNC_INTERVAL_MS = 10 * 60 * 1000;
let _autoSyncTimer = null;

function stopAutoSync() {
  clearInterval(_autoSyncTimer);
  _autoSyncTimer = null;
}

function requestAutoSync(why) {
  try {
    if (!chrome.runtime?.id) {
      stopAutoSync(); // A content script can outlive its extension context after a reload.
      return false;
    }
    chrome.runtime.sendMessage({ action: 'sweepAccount', auto: true }, resp => {
      const error = chrome.runtime?.lastError;
      if (error?.message === 'Extension context invalidated.') {
        stopAutoSync();
        return;
      }
      if (error) {
        console.warn('[cce] auto-sync request failed:', error.message);
        return;
      }
      console.log(`[cce] auto-sync requested (${why}): ${resp?.started ? 'started' : 'already running'}`);
    });
    return true;
  } catch (err) {
    stopAutoSync();
    if (err.message !== 'Extension context invalidated.')
      console.warn('[cce] auto-sync unavailable:', err.message);
    return false;
  }
}

function applyAutoSync(enabled, why) {
  stopAutoSync();
  if (!enabled || !requestAutoSync(why)) return;
  _autoSyncTimer = setInterval(() => requestAutoSync('interval'), AUTO_SYNC_INTERVAL_MS);
}

chrome.storage.local.get({ autoSync: false }, data => applyAutoSync(!!data.autoSync, 'page load'));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !('autoSync' in changes)) return;
  applyAutoSync(!!changes.autoSync.newValue, 'toggled on');
});
