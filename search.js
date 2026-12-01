// search.js — full-text search over the local library. Extension page, no network.

const PAGE_SIZE = 50;
const INDEX_BATCH = 16;
const SEARCH_DEBOUNCE_MS = 200;

const $ = id => document.getElementById(id);
const qEl = $('q'), accountEl = $('account'), senderEl = $('sender');
const sortEl = $('sort'), reloadEl = $('reload');
const statusEl = $('status'), resultsEl = $('results'), moreEl = $('more');

let library = {};
let registry = {};
let index = [];
let failedCount = 0;
let ready = false;
let matches = [];
let shown = 0;

function inputText(input) {
  return Object.values(input).map(v => typeof v === 'string' ? v : JSON.stringify(v)).join('\n');
}

// Flattens everything searchable in a message into one string. Must stay deterministic:
// snippets re-extract the same message by index.
function messageText(msg) {
  const parts = [];
  for (const b of libraryMessageBlocks(msg)) {
    if (b.type === 'text' && b.text) parts.push(b.text);
    else if (b.type === 'thinking') {
      if (b.thinking) parts.push(b.thinking);
      for (const s of b.summaries || []) if (s && s.summary) parts.push(s.summary);
    }
    else if (b.type === 'tool_use') {
      parts.push(b.title || b.name || '');
      if (b.input) parts.push(inputText(b.input));
    }
    else if (b.type === 'artifact') {
      if (b.title) parts.push(b.title);
      if (b.content) parts.push(b.content);
    }
    else if (b.type === 'document') {
      parts.push(b.name || b.document?.name || '', b.text || b.document?.text || b.document?.content || '');
    }
    else if (b.type === 'context') parts.push(b.body || b.text || b.content || '');
  }
  for (const a of libraryAttachments(msg)) {
    parts.push(a.file_name || a.name || '', a.extracted_content || a.text || a.content || '');
  }
  return parts.join('\n');
}

function accountLabel(orgId) {
  return libraryAccountLabel(registry, orgId, index.find(entry => entry.orgId === orgId)?.account);
}

async function indexOne({ orgId, conv }) {
  try {
    const msgs = conv.messages_z ? await decodeLibraryMessages(conv.messages_z) : [];
    const entries = [];
    let chars = 0, files = 0;
    msgs.forEach((m, i) => {
      const text = messageText(m);
      chars += text.length;
      files += libraryAttachments(m).length;
      if (text) entries.push({ i, s: m.sender, t: text.toLowerCase() });
    });
    const title = conv.name || 'Untitled';
    return {
      orgId, uuid: conv.uuid, title, titleLower: title.toLowerCase(), account: libraryAccountLabel(registry, orgId, conv.accountLabel),
      created: Date.parse(conv.created_at || conv.updated_at) || 0,
      updated: Date.parse(conv.updated_at || conv.created_at) || 0,
      messageCount: msgs.length, chars, files, msgs: entries,
    };
  } catch (err) {
    failedCount++;
    console.error('[search] failed to decode', orgId, conv.uuid, err);
    return null;
  }
}

async function buildIndex() {
  ready = false;
  index = [];
  failedCount = 0;
  statusEl.textContent = 'Loading library…';
  const stored = await chrome.storage.local.get(['library', 'accountRegistry']);
  library = stored.library || {};
  registry = stored.accountRegistry || {};

  const jobs = [];
  for (const [orgId, convs] of Object.entries(library)) {
    for (const conv of Object.values(convs)) jobs.push({ orgId, conv });
  }
  console.log(`[search] indexing ${jobs.length} conversations`);

  for (let i = 0; i < jobs.length; i += INDEX_BATCH) {
    const done = await Promise.all(jobs.slice(i, i + INDEX_BATCH).map(indexOne));
    for (const e of done) if (e) index.push(e);
    statusEl.textContent = `Indexing… ${Math.min(i + INDEX_BATCH, jobs.length)} / ${jobs.length}`;
  }

  populateAccounts();
  ready = true;
  console.log(`[search] index ready: ${index.length} ok, ${failedCount} failed`);
  runSearch();
}

function populateAccounts() {
  const prev = accountEl.value;
  accountEl.replaceChildren(new Option('All accounts', ''));
  const orgIds = Object.keys(library).sort((a, b) => accountLabel(a).localeCompare(accountLabel(b)));
  for (const orgId of orgIds) {
    const count = Object.keys(library[orgId]).length;
    accountEl.add(new Option(`${accountLabel(orgId)} (${count})`, orgId));
  }
  accountEl.value = [...accountEl.options].some(o => o.value === prev) ? prev : '';
}

function parseQuery(q) {
  const terms = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(q))) {
    const t = (m[1] || m[2]).toLowerCase().trim();
    if (t) terms.push(t);
  }
  return terms;
}

function runSearch() {
  if (!ready) return;
  const terms = parseQuery(qEl.value);
  resultsEl.replaceChildren();
  moreEl.hidden = true;
  matches = [];
  shown = 0;

  const org = accountEl.value;
  const sender = senderEl.value;
  for (const e of index) {
    if (org && e.orgId !== org) continue;
    const pool = sender === 'any' ? e.msgs : e.msgs.filter(m => m.s === sender);
    const titleHits = terms.filter(t => e.titleLower.includes(t)).length;
    if (!terms.length && sender !== 'any' && !pool.length) continue;
    if (!terms.every(t => e.titleLower.includes(t) || pool.some(m => m.t.includes(t)))) continue;

    let best = null, bestHits = 0, fullMatches = 0;
    for (const m of terms.length ? pool : []) {
      const hits = terms.filter(t => m.t.includes(t)).length;
      if (hits === terms.length) fullMatches++;
      if (hits > bestHits) { bestHits = hits; best = m; }
    }
    const score = titleHits * 50 + (titleHits === terms.length ? 100 : 0) + fullMatches * 10 + bestHits;
    matches.push({ e, best, score, terms });
  }
  matches.sort(compareMatches);
  const empty = !index.length && !failedCount;
  statusEl.textContent = empty
    ? 'Library is empty. Sync an account from the extension’s Library menu.'
    : libraryLength(matches.length, 'chat') + (terms.length ? ' matching' : '') +
      (org ? ` in ${accountLabel(org)}` : '') +
      (failedCount ? ` · ${libraryLength(failedCount, 'unreadable archive')}` : '');
  showMore();
}

function compareMatches(a, b) {
  const newest = b.e.created - a.e.created;
  const sorts = {
    newest,
    oldest: (a.e.created || Infinity) - (b.e.created || Infinity),
    updated: b.e.updated - a.e.updated,
    account: a.e.account.localeCompare(b.e.account),
    messages: b.e.messageCount - a.e.messageCount,
    length: b.e.chars - a.e.chars,
    title: a.e.title.localeCompare(b.e.title),
    relevance: b.score - a.score,
  };
  return sorts[sortEl.value] || newest || a.e.title.localeCompare(b.e.title) ||
    a.e.orgId.localeCompare(b.e.orgId) || a.e.uuid.localeCompare(b.e.uuid);
}

function showMore() {
  const next = matches.slice(shown, shown + PAGE_SIZE);
  next.forEach(renderResult);
  shown += next.length;
  moreEl.hidden = shown >= matches.length;
}

function renderResult({ e, best, terms }) {
  const box = document.createElement('div');
  box.className = 'result';

  const link = document.createElement('a');
  const params = new URLSearchParams({ account: e.orgId, chat: e.uuid });
  if (best) params.set('match', best.i);
  link.href = `library_chat.html?${params}`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = e.title;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const created = libraryDate(e.created);
  const updated = libraryDate(e.updated);
  const who = best ? (best.s === 'human' ? 'you' : 'Claude') : null;
  meta.textContent = [
    e.account, created && `Created ${created}`, updated && updated !== created && `Updated ${updated}`,
    libraryLength(e.messageCount, 'message'), libraryLength(e.chars, 'character'),
    e.files && libraryLength(e.files, 'attachment'), who && `Match in ${who}`,
  ].filter(Boolean).join(' · ');

  const snip = document.createElement('div');
  snip.className = 'snippet';

  box.append(link, meta, snip);
  resultsEl.append(box);
  if (best) fillSnippet(snip, library[e.orgId][e.uuid].messages_z, best, terms).catch(err => console.error('[search] snippet failed', e.uuid, err));
}

async function fillSnippet(el, encoded, best, terms) {
  const msgs = await decodeLibraryMessages(encoded);
  const msg = msgs[best.i];
  if (!msg || !el.isConnected) return;
  el.replaceChildren(...buildSnippet(messageText(msg), terms));
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function buildSnippet(text, terms) {
  const lower = text.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    const p = lower.indexOf(t);
    if (p !== -1 && (pos === -1 || p < pos)) pos = p;
  }
  if (pos === -1) pos = 0;
  const start = Math.max(0, pos - 120);
  const end = Math.min(text.length, pos + 280);
  let snip = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) snip = '…' + snip;
  if (end < text.length) snip += '…';

  const re = new RegExp('(' + terms.map(escapeRe).join('|') + ')', 'gi');
  const nodes = [];
  snip.split(re).forEach((part, i) => {
    if (!part) return;
    if (i % 2) {
      const mk = document.createElement('mark');
      mk.textContent = part;
      nodes.push(mk);
    } else {
      nodes.push(document.createTextNode(part));
    }
  });
  return nodes;
}

let debounce = null;
qEl.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, SEARCH_DEBOUNCE_MS); });
qEl.addEventListener('keydown', ev => { if (ev.key === 'Enter') { clearTimeout(debounce); runSearch(); } });
accountEl.addEventListener('change', runSearch);
senderEl.addEventListener('change', runSearch);
moreEl.addEventListener('click', showMore);
sortEl.addEventListener('change', runSearch);

async function reloadLibrary() {
  reloadEl.disabled = true;
  resultsEl.replaceChildren();
  moreEl.hidden = true;
  try {
    await buildIndex();
  } catch (err) {
    console.error('[search] index failed', err);
    statusEl.textContent = `Could not load the library: ${err.message}`;
  } finally {
    reloadEl.disabled = false;
  }
}

reloadEl.addEventListener('click', reloadLibrary);
reloadLibrary();
