// search.js — full-text search over the local library. Extension page, no network.

const PAGE_SIZE = 50;
const INDEX_BATCH = 8;
const SEARCH_DEBOUNCE_MS = 200;

const $ = id => document.getElementById(id);
const qEl = $('q'), accountEl = $('account'), senderEl = $('sender');
const sortEl = $('sort'), thenSortEl = $('then-sort'), reloadEl = $('reload');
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
  const title = conv.name || 'Untitled';
  const metadata = {
    orgId, uuid: conv.uuid, title, titleLower: title.toLowerCase(),
    account: libraryAccountLabel(registry, orgId, conv.accountLabel),
    created: Date.parse(conv.created_at || conv.updated_at) || 0,
    updated: Date.parse(conv.updated_at || conv.created_at) || 0,
  };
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
    return { ...metadata, messageCount: msgs.length, chars, files, msgs: entries };
  } catch (err) {
    failedCount++;
    console.error('[search] failed to decode', orgId, conv.uuid, err);
    return { ...metadata, unreadable: true, msgs: [] };
  }
}

async function buildIndex() {
  resetLegacyScan();
  ready = false;
  index = [];
  failedCount = 0;
  statusEl.textContent = 'Loading library…';
  const stored = await chrome.storage.local.get(['library', 'accountRegistry', 'chainState']);
  library = stored.library || {};
  registry = stored.accountRegistry || {};

  const jobs = [];
  for (const [orgId, convs] of Object.entries(library)) {
    for (const conv of Object.values(convs)) jobs.push({ orgId, conv });
  }
  console.log(`[search] indexing ${jobs.length} conversations`);

  for (let i = 0; i < jobs.length; i += INDEX_BATCH) {
    const done = await Promise.all(jobs.slice(i, i + INDEX_BATCH).map(indexOne));
    index.push(...done);
    statusEl.textContent = `Indexing… ${Math.min(i + INDEX_BATCH, jobs.length)} / ${jobs.length}`;
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  populateAccounts();
  loadProjects(stored.chainState || {}, index);
  ready = true;
  console.log(`[search] index ready: ${index.length} chats, ${failedCount} unreadable`);
  runSearch();
  startLegacyScan(index, library);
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
  return [...new Set(terms)];
}

function countOccurrences(text, term) {
  let count = 0;
  let position = 0;
  while ((position = text.indexOf(term, position)) !== -1) {
    count++;
    position += term.length;
  }
  return count;
}

function matchChat(e, terms, sender) {
  const result = { e, terms, best: null, titleHits: 0, counts: [], occurrences: 0, matchedMessages: 0 };
  if (!terms.length)
    return sender === 'any' || e.msgs.some(message => message.s === sender) ? result : null;

  const inTitle = terms.map(term => e.titleLower.includes(term));
  result.titleHits = inTitle.filter(Boolean).length;
  result.counts = terms.map(() => 0);
  let bestCoverage = 0;
  let bestCount = 0;
  for (const message of e.msgs) {
    if (sender !== 'any' && message.s !== sender) continue;
    let coverage = 0;
    let count = 0;
    for (let i = 0; i < terms.length; i++) {
      const hits = countOccurrences(message.t, terms[i]);
      if (!hits) continue;
      result.counts[i] += hits;
      count += hits;
      coverage++;
    }
    if (!count) continue;
    result.matchedMessages++;
    result.occurrences += count;
    if (coverage > bestCoverage || (coverage === bestCoverage && count > bestCount)) {
      result.best = message;
      bestCoverage = coverage;
      bestCount = count;
    }
  }
  return terms.every((_, i) => inTitle[i] || result.counts[i]) ? result : null;
}

function runSearch() {
  if (!ready) return;
  const terms = parseQuery(qEl.value);
  matches = [];

  const org = accountEl.value;
  const sender = senderEl.value;
  for (const e of index) {
    if ((org && e.orgId !== org) || !chatVisibleInProject(e, terms.length > 0)) continue;
    const result = matchChat(e, terms, sender);
    if (result) matches.push(result);
  }
  const empty = !index.length;
  const resultLabel = projectFilterEl.value && !terms.length ? 'standalone chat' : 'chat';
  statusEl.textContent = empty
    ? 'Library is empty. Sync an account from the extension’s Library menu.'
    : libraryLength(matches.length, resultLabel) + (terms.length ? ' matching' : '') +
      (org ? ` in ${accountLabel(org)}` : '') +
      (failedCount ? ` · ${libraryLength(failedCount, 'unreadable archive')}` : '');
  sortResults();
}

function sortResults() {
  if (!ready) return;
  const primary = sortEl.value === 'auto'
    ? (matches[0]?.terms.length ? 'relevance' : 'newest')
    : sortEl.value;
  const secondary = thenSortEl.value;
  matches.sort((a, b) => compareMatches(a, b, primary) || compareMatches(a, b, secondary) ||
    compareMatches(a, b, 'newest') || a.e.title.localeCompare(b.e.title) ||
    a.e.orgId.localeCompare(b.e.orgId) || a.e.uuid.localeCompare(b.e.uuid));
  resultsEl.replaceChildren();
  shown = 0;
  showMore();
}

function compareMatches(a, b, sort) {
  switch (sort) {
    case 'newest':
      return b.e.created - a.e.created;
    case 'oldest':
      return ((a.e.created || Infinity) - (b.e.created || Infinity)) || 0;
    case 'updated':
      return b.e.updated - a.e.updated;
    case 'account':
      return a.e.account.localeCompare(b.e.account);
    case 'messages':
      return (b.e.messageCount ?? -1) - (a.e.messageCount ?? -1);
    case 'length':
      return (b.e.chars ?? -1) - (a.e.chars ?? -1);
    case 'title':
      return a.e.title.localeCompare(b.e.title);
    case 'relevance':
      return b.titleHits - a.titleHits || b.occurrences - a.occurrences || b.matchedMessages - a.matchedMessages;
    default:
      return 0;
  }
}

function showMore() {
  const next = matches.slice(shown, shown + PAGE_SIZE);
  next.forEach(renderResult);
  shown += next.length;
  moreEl.hidden = shown >= matches.length;
}

function renderResult({ e, best, terms, titleHits, counts, occurrences, matchedMessages }) {
  const box = document.createElement('div');
  box.className = 'result';

  const link = document.createElement('a');
  const params = new URLSearchParams({ account: e.orgId, chat: e.uuid });
  if (best) params.set('match', best.i);
  link.href = `library_chat.html?${params}`;
  link.target = '_blank';
  link.rel = 'noopener';
  if (titleHits) link.append(...highlightMatches(e.title, terms));
  else link.textContent = e.title;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const created = libraryDate(e.created);
  const updated = libraryDate(e.updated);
  const who = best ? (best.s === 'human' ? 'you' : 'Claude') : null;
  meta.textContent = [
    e.account, created && `Created ${created}`, updated && updated !== created && `Updated ${updated}`,
    e.unreadable ? 'Archived text unavailable' : libraryLength(e.messageCount, 'message'),
    !e.unreadable && libraryLength(e.chars, 'character'),
    e.files && libraryLength(e.files, 'attachment'), who && `Match in ${who}`,
  ].filter(Boolean).join(' · ');

  const snip = document.createElement('div');
  snip.className = 'snippet';

  box.append(link, meta);
  if (terms.length) {
    const countsLine = document.createElement('div');
    countsLine.className = 'match-count';
    const coverage = `${libraryLength(occurrences, 'transcript match', 'transcript matches')} in ${libraryLength(matchedMessages, 'message')}`;
    const breakdown = terms.length > 1
      ? terms.map((term, i) => `“${term}” ×${counts[i].toLocaleString()}`).join(' · ')
      : '';
    countsLine.textContent = [titleHits && 'Title match', !e.unreadable && coverage, !e.unreadable && breakdown]
      .filter(Boolean).join(' · ');
    box.append(countsLine);
  }
  if (best) box.append(snip);
  appendChatProjectControl(box, e);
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

  return highlightMatches(snip, terms);
}

function highlightMatches(text, terms) {
  const alternatives = [...terms].sort((a, b) => b.length - a.length).map(escapeRe);
  const re = new RegExp('(' + alternatives.join('|') + ')', 'gi');
  const nodes = [];
  text.split(re).forEach((part, i) => {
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
for (const option of sortEl.options) {
  if (option.value !== 'auto') thenSortEl.add(new Option(option.textContent, option.value));
}
sortEl.addEventListener('change', sortResults);
thenSortEl.addEventListener('change', sortResults);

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
