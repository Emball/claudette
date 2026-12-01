// exporter.js — converts raw Claude API conversation data to MD and packages ZIP

const EXPORTER_DEFAULTS = {
  format:        'md',
  thinking:      false,
  toolSummaries: true,
  includeBash:   false,
  toolContent:   false,
  images:        true,
  ocr:           false,
  zip:           true,
  zipFiles:      true,
  userName:      'User',
  exportFraming: true,
  ...TRANSCRIPT_DEFAULTS,
};

const TOOL_OUTPUT_MAX = 4000;

function capText(text) {
  if (text.length <= TOOL_OUTPUT_MAX) return text;
  return `${text.slice(0, TOOL_OUTPUT_MAX)}\n[truncated ${text.length - TOOL_OUTPUT_MAX} chars]`;
}

function toolInputText(input, settings, report) {
  if (!input || typeof input !== 'object') return '';
  const command = typeof input.command === 'string';
  if (!settings.truncateEmbedded) return command ? input.command : JSON.stringify(input, null, 2);
  const shortened = command ? truncateToolInput(input.command) : JSON.stringify(truncateInputObject(input), null, 2);
  if (report) recordTrim(report, 'Tool input before rendering', command ? input.command : JSON.stringify(input, null, 2), shortened);
  return shortened;
}

// Parts are { text, chained }. A chained part is a prior transcript pasted into
// this message; it is emitted bare (no label, no file/paste wrapper) so the
// sessions read as one continuous transcript.
function chainedParts(chained, settings) {
  const parts = [];
  if (!settings.omitChainHandoff) {
    console.log('[exporter] weaving explicit chain handoff');
    parts.push({ text: chained.transcript, chained: true });
  }
  if (chained.after) parts.push({ text: chained.after });
  return parts;
}

function plainTextParts(text, isHuman, settings) {
  const chained = isHuman ? splitChained(text) : null;
  return chained ? chainedParts(chained, settings) : [{ text: text || '' }];
}

function pastedParts(content, isHuman, settings) {
  const chained = isHuman ? splitChained(content) : null;
  if (chained) return chainedParts(chained, settings);
  const body = content;
  const f = safeFence(body);
  return [{ text: `*<Pasted>*\n${f}\n${body}\n${f}` }];
}

function toolResultText(block) {
  const raw = (Array.isArray(block.content) ? block.content : [])
    .map(c => (c && typeof c.text === 'string' ? c.text : ''))
    .join('\n');
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'stdout' in parsed) {
      const out = [];
      if (parsed.stdout) out.push(parsed.stdout);
      if (parsed.stderr) out.push(`[stderr]\n${parsed.stderr}`);
      if (parsed.returncode) out.push(`[returncode ${parsed.returncode}]`);
      return out.join('\n').trim();
    }
  } catch (e) {
    console.log('[exporter] tool_result text is not JSON, rendering raw');
  }
  return raw;
}

// Returns a backtick fence string safe to wrap `content` in.
// Finds the longest run of backticks in the content and uses one more (min 3).
function safeFence(content) {
  const runs = content.match(/`+/g) || [];
  const max  = runs.reduce((m, r) => Math.max(m, r.length), 2);
  return '`'.repeat(max + 1);
}

async function loadSettings() {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get(EXPORTER_DEFAULTS),
    chrome.storage.local.get('exportOptions'),
  ]);
  return { ...sync, ...local.exportOptions };
}

// --- Progress reporting ---
// Calls window.cceProgress(phase, current, total, label) if defined.
// content.js installs that hook; exporter works fine without it.

function emitProgress(phase, current, total, label) {
  try {
    if (typeof window !== 'undefined' && typeof window.cceProgress === 'function')
      window.cceProgress(phase, current, total, label);
  } catch (e) { console.warn('[exporter] progress hook failed:', e.message); }
}

// During a bulk export each chat runs its own start/message/image/done events. Folding them
// into one 'conv' position (chat index + fraction done) keeps the shared bar monotonic.
let bulkScope = null;

function reportProgress(phase, current, total, label) {
  if (bulkScope && (phase === 'start' || phase === 'message' || phase === 'image' || phase === 'done')) {
    if (phase === 'start') bulkScope.frac = 0;
    else if (phase === 'message') bulkScope.frac = total > 0 ? current / total : 0;
    else if (phase === 'done') bulkScope.frac = 1;
    const detail = phase === 'image' ? `${bulkScope.name} · ${label} (${current + 1}/${total})` : bulkScope.name;
    emitProgress('conv', bulkScope.index + bulkScope.frac, bulkScope.total, detail);
    return;
  }
  emitProgress(phase, current, total, label);
}

// --- Message chain builder ---

function buildMessageChain(conv) {
  const msgMap = {};
  const messages = conv.chat_messages || [];
  messages.forEach(m => { msgMap[m.uuid] = m; });

  const leafUuid = conv.current_leaf_message_uuid;
  if (!leafUuid || !msgMap[leafUuid]) {
    console.log('[exporter] no leaf uuid, falling back to flat order');
    return messages;
  }

  const chain = [];
  let cur = msgMap[leafUuid];
  while (cur) {
    chain.unshift(cur);
    cur = cur.parent_message_uuid ? msgMap[cur.parent_message_uuid] : null;
  }
  console.log(`[exporter] built chain: ${chain.length} messages from leaf`);
  return chain;
}

function sanitizeFilename(name) {
  return name.replace(/[^a-z0-9_\-. ]/gi, '_').trim().slice(0, 80);
}

function chatTitle(conv) {
  return sanitizeFilename(conv.name || conv.uuid) || String(conv.uuid).slice(0, 8);
}

function dedupeName(name, taken, keepExt) {
  const dot = keepExt ? name.lastIndexOf('.') : -1;
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let out = name, n = 1;
  while (taken.has(out.toLowerCase())) out = `${stem}_${++n}${ext}`;
  taken.add(out.toLowerCase());
  return out;
}

function addNonImageFile(list, filename, content) {
  if (list.some(f => f.filename === filename && f.content === content)) return;
  const taken = new Set(list.map(f => f.filename.toLowerCase()));
  list.push({ filename: dedupeName(filename, taken, true), content });
}

function inferLang(filename, content) {
  const ext = (filename || '').split('.').pop().toLowerCase();
  const langMap = {
    js: 'js', ts: 'ts', py: 'python', rb: 'ruby', go: 'go',
    rs: 'rust', java: 'java', cpp: 'cpp', c: 'c', cs: 'csharp',
    html: 'html', css: 'css', json: 'json', yaml: 'yaml', yml: 'yaml',
    sh: 'bash', bash: 'bash', md: 'md', sql: 'sql', swift: 'swift',
    kt: 'kotlin', php: 'php', r: 'r', scala: 'scala',
  };
  return langMap[ext] || '';
}

// --- Image routing ---

async function classifyAndRouteFile(file, images, settings, imageIndex, imageTotal, imagePrefix) {
  // Support both live API response (preview_asset.url) and slimmed library cache (preview_path)
  const rawUrl = file.preview_asset?.url || file.preview_url || file.preview_path || null;
  const previewUrl = rawUrl
    ? (rawUrl.startsWith('http') ? rawUrl : `https://claude.ai${rawUrl}`)
    : null;

  const fname = file.file_name || 'image';
  const imgLabel = settings.ocr ? `OCR: ${fname}` : `Image: ${fname}`;

  reportProgress('image', imageIndex, imageTotal, imgLabel);

  if (!previewUrl)
    return `*<Screenshot: ${fname}>*\n\`\`\`\nno preview available\n\`\`\``;

  // Dimensions may come from preview_asset (live) or from stored image_width/height (library cache)
  const width  = file.preview_asset?.image_width  || file.image_width  || null;
  const height = file.preview_asset?.image_height || file.image_height || null;

  const result = await ImageClassifier.classify(
    previewUrl, width, height, images.length, settings
  );

  if (result.tier === 'skip') return '';

  if (result.tier === 'photo-nozip')
    return `*<Photo: ${fname}>*`;

  if (result.tier === 'screenshot-text') {
    const f = safeFence(result.text);
    return `*<Screenshot: ${fname}>*\n${f}\n${result.text}\n${f}`;
  }

  if (result.tier === 'screenshot-notext')
    return `*<Screenshot: ${fname}>*\n\`\`\`\nno extractable text\n\`\`\``;

  // 'save' — write blob to ZIP root
  if (result.tier === 'save' && result.blob) {
    const ext   = result.blob.type.split('/')[1] || 'webp';
    const iname = dedupeName(
      imagePrefix + (file.file_name || `image_${images.length + 1}.${ext}`),
      new Set(images.map(i => i.filename.toLowerCase())),
      true
    );
    images.push({ filename: iname, blob: result.blob });
    const isPhoto = result.isPhoto;
    return `*<${isPhoto ? 'Photo' : 'Screenshot'}: ${iname}>*`;
  }

  return `*<Screenshot: ${fname}>*\n\`\`\`\nfetch failed\n\`\`\``;
}

// --- Content block renderer ---

async function contentBlocksToParts(blocks, nonImageFiles, settings, isHuman, exportState) {
  if (!Array.isArray(blocks)) return [];
  const parts = [];
  const add = text => parts.push({ text });

  for (const block of blocks) {

    if (block.type === 'thinking') {
      if (settings.thinking) {
        const thought = (block.thinking || block.text || '').trim();
        if (thought) {
          add(`> *${thought}*`);
        } else if (Array.isArray(block.summaries)) {
          for (const s of block.summaries) {
            const t = ((s && s.summary) || '').trim();
            if (t) add(`> *${t}*`);
          }
        }
      }
      continue;
    }

    if (block.type === 'text') {
      if (block.is_paste || block.paste_id) {
        parts.push(...pastedParts((block.text || '').trim(), isHuman, settings));
      } else {
        parts.push(...plainTextParts(block.text || '', isHuman, settings));
      }
      continue;
    }

    if (block.type === 'tool_use') {
      if (!settings.toolSummaries) continue;
      const name = block.name || 'tool';
      if (!settings.includeBash && name.toLowerCase().includes('bash')) continue;
      const title = block.title || name;
      add(`> **${title}**`);
      if (settings.toolContent) {
        const raw = toolInputText(block.input, settings, exportState.report).trim();
        const input = capText(raw);
        recordTrim(exportState.report, 'Tool input size limit', raw, input);
        if (input) { const f = safeFence(input); add(`${f}\n${input}\n${f}`); }
      }
      continue;
    }

    if (block.type === 'tool_result') {
      if (!settings.toolSummaries || !settings.toolContent) continue;
      if (!settings.includeBash && (block.name || '').toLowerCase().includes('bash')) continue;
      const raw = toolResultText(block).trim();
      const output = capText(raw);
      recordTrim(exportState.report, 'Tool output size limit', raw, output);
      if (output) { const f = safeFence(output); add(`*<Output>*\n${f}\n${output}\n${f}`); }
      continue;
    }

    if (block.type === 'image') {
      if (!settings.images) continue;
      console.log('[exporter] inline image block — skipping, handled via files[]');
      continue;
    }

    if (block.type === 'artifact') {
      const fname   = block.title || `artifact_${parts.length}`;
      const lang    = block.language || inferLang(fname, block.content);
      const content = block.content || '';
      const comment = lang === 'python' ? `# ${fname}` : `// ${fname}`;
      const f3 = safeFence(content);
      add(`${f3}${lang}\n${comment}\n${content}\n${f3}`);
      continue;
    }

    if (block.type === 'document') {
      const name = block.name || block.document?.name || 'file';
      const text = block.text || block.document?.text || block.document?.content || '';
      if (!text.trim()) {
        console.warn('[exporter] document block has no text, noting it:', name, Object.keys(block));
        add(`*<File not exported: ${name} (no extractable text)>*`);
        continue;
      }
      const pinned = pinDocument(exportState, name, text);
      if (pinned) { add(pinned); continue; }
      const chained = isHuman ? splitChained(text) : null;
      if (chained) { parts.push(...chainedParts(chained, settings)); continue; }
      const lang  = inferLang(name, text);
      const comment = lang === 'python' ? `# ${name}` : `// ${name}`;
      const shown = text.trim();
      const f4 = safeFence(shown);
      const entry = `*<File: ${name}>*\n${f4}${lang}\n${comment}\n${shown}\n${f4}`;
      if (settings.zipFiles) addNonImageFile(nonImageFiles, name, text.trim());
      add(entry);
      continue;
    }

    if (block.type === 'context') {
      const content = block.body || block.content || block.text || '';
      parts.push(...pastedParts(content.trim(), isHuman, settings));
      continue;
    }

    console.warn('[exporter] unknown block type:', block.type, block);
  }

  return parts;
}

// --- Message renderer ---

async function messageToText(msg, images, nonImageFiles, settings, imgCounters, exportState) {
  const userLabel = (settings.userName || 'User').trim() || 'User';
  const isHuman = msg.sender === 'human';
  const role = isHuman ? `**${userLabel}:**` : '**Claude:**';
  const parts = [];

  if (Array.isArray(msg.content)) {
    const completeText = isHuman && msg.content.length > 1 && msg.content.every(block => block.type === 'text')
      ? splitChained(msg.content.map(block => block.text || '').join('\n'))
      : null;
    if (completeText) parts.push(...chainedParts(completeText, settings));
    else parts.push(...await contentBlocksToParts(msg.content, nonImageFiles, settings, isHuman, exportState));
  } else if (typeof msg.content === 'string') {
    parts.push(...plainTextParts(msg.content, isHuman, settings));
  } else if (msg.text) {
    parts.push(...plainTextParts(msg.text, isHuman, settings));
  }

  const allFiles = [...(msg.attachments || []), ...(msg.files || [])];
  for (const file of allFiles) {
    const rawName = file.file_name || file.name;
    const name    = rawName || 'untitled';
    if (file.success === false) {
      console.warn('[exporter] attachment flagged success:false, noting it:', name);
      parts.push({ text: `*<File not exported: ${name} (upload failed)>*` });
      continue;
    }

    if (file.file_kind === 'image') {
      if (!settings.images) {
        imgCounters.omitted = (imgCounters.omitted || 0) + 1;
        parts.push({ text: `*<Image not exported: ${name}>*` });
        continue;
      }
      const idx   = imgCounters.current++;
      const total = imgCounters.total;
      let rendered;
      try {
        rendered = await classifyAndRouteFile(file, images, settings, idx, total, exportState.imagePrefix);
      } catch(e) {
        console.error('[exporter] classifyAndRouteFile threw:', e);
        rendered = `*<Screenshot: ${name}>*\n\`\`\`\nprocessing failed\n\`\`\``;
      }
      if (rendered) parts.push({ text: rendered });
    } else {
      const content = file.extracted_content || file.text || file.content || '';
      if (!content.trim()) {
        console.warn('[exporter] attachment has no extracted text, noting it:', name, Object.keys(file));
        parts.push({ text: `*<File not exported: ${name} (no extractable text)>*` });
        continue;
      }

      const pinned = rawName && pinDocument(exportState, name, content);
      if (pinned) { parts.push({ text: pinned }); continue; }
      const chained = isHuman ? splitChained(content) : null;
      if (chained) { parts.push(...chainedParts(chained, settings)); continue; }

      const hasExt = rawName && rawName.includes('.');
      const lang   = inferLang(name, content);
      const shown  = content.trim();
      const f      = safeFence(shown);

      if (!hasExt) {
        parts.push({ text: `${f}${lang}\n${shown}\n${f}` });
      } else {
        const comment = lang === 'python' ? `# ${name}` : `// ${name}`;
        parts.push({ text: `*<File: ${name}>*\n${f}${lang}\n${comment}\n${shown}\n${f}` });
        if (settings.zipFiles) addNonImageFile(nonImageFiles, name, content.trim());
      }
    }
  }

  // Consecutive normal parts share one role label; chained transcripts break
  // the run and are emitted bare, in order.
  const segments = [];
  let group = [];
  const flush = () => {
    const text = group.map(p => p.text).join('\n\n').trim();
    if (text) segments.push(`${role} ${text}`);
    group = [];
  };
  for (const part of parts) {
    if (part.chained) { flush(); segments.push(part.text); }
    else group.push(part);
  }
  flush();

  return segments.length ? segments.join('\n\n') : `${role} `;
}

// --- Conversation renderer ---

const FRAME_FOOTER = '[End of Claudette Chat Export]';

function frameHeader(conv, settings, imgCounters) {
  const lines = [`[Claudette Chat Export: "${conv.name || conv.uuid}"]`];
  if (settings.images && settings.ocr && imgCounters.total > 0)
    lines.push("Note: OCR is enabled; treat OCR'd text as a guide, not verbatim — it is error-prone.");
  if (!settings.images && imgCounters.omitted > 0)
    lines.push('Note: image export was disabled; attachments are listed by name only.');
  return lines.join('\n');
}

function exportSection(label, content) {
  const fence = safeFence(content);
  return `[Claudette ${label}]\n${fence}\n${content}\n${fence}`;
}

function pinDocument(state, name, text) {
  if (!state.pinNames.has(name.toLowerCase())) return null;
  const label = name.replace(/[\r\n]+/g, ' ');
  let versions = state.pinned.get(label);
  if (!versions) state.pinned.set(label, versions = new Set());
  versions.add(text);
  return `*<Pinned file: ${label} (see appendix)>*`;
}

async function conversationToText(conv, settings, { imagePrefix = '', report } = {}) {
  const exportState = {
    imagePrefix, report, pinned: new Map(),
    pinNames: new Set((settings.pinnedFilenames || '').split('\n').map(name => name.trim().toLowerCase()).filter(Boolean)),
  };
  const images        = [];
  const nonImageFiles = [];
  const chain         = buildMessageChain(conv);

  // Count total images upfront so progress bar has a denominator
  let totalImages = 0;
  if (settings.images) {
    for (const m of chain) {
      const all = [...(m.attachments || []), ...(m.files || [])];
      totalImages += all.filter(f => f.file_kind === 'image' && f.success !== false).length;
    }
  }
  const imgCounters = { current: 0, total: totalImages, omitted: 0 };

  reportProgress('start', 0, chain.length, conv.name || conv.uuid);

  const lines = [];
  for (let i = 0; i < chain.length; i++) {
    reportProgress('message', i, chain.length, conv.name || conv.uuid);
    const text = await messageToText(chain[i], images, nonImageFiles, settings, imgCounters, exportState);
    if (!settings.omitChainHandoff || !/^\*\*[^*]+:\*\* $/.test(text)) lines.push(text);
  }

  const body = processTranscript(lines.join('\n\n'), settings, report);
  const instructions = settings.exportInstructions?.trim()
    ? exportSection('Export Instructions', settings.exportInstructions)
    : '';
  const instructionsFirst = settings.instructionsPosition === 'start';
  const sections = [
    settings.exportFraming ? frameHeader(conv, settings, imgCounters) : '',
    instructionsFirst ? instructions : '',
    body,
  ];
  for (const [name, versions] of exportState.pinned) {
    for (const text of versions) {
      sections.push(exportSection(`Pinned Document: ${name}`, text));
      if (settings.zipFiles) addNonImageFile(nonImageFiles, name, text);
    }
  }
  if (!instructionsFirst) sections.push(instructions);
  if (settings.exportFraming) sections.push(FRAME_FOOTER);
  const text = sections.filter(Boolean).join('\n\n');
  console.log(`[exporter] rendered ${chain.length} messages, ${images.length} images, ${nonImageFiles.length} files`);
  reportProgress('done', chain.length, chain.length, conv.name || conv.uuid);
  return { text, images, nonImageFiles };
}

// --- ZIP builder ---

function buildZip(title, text, ext, images, nonImageFiles, settings) {
  const zip = new JSZip();
  zip.file(`${title}.${ext}`, text);
  if (settings.zip && images.length > 0)
    images.forEach(img => zip.file(img.filename, img.blob));
  if (settings.zipFiles) addZipDocuments(zip, nonImageFiles);
  return zip;
}

function zipFilenames(zip) {
  return new Set(Object.keys(zip.files).map(name => name.toLowerCase()));
}

function addZipDocuments(zip, documents) {
  const names = zipFilenames(zip);
  for (const { filename, content } of documents) zip.file(dedupeName(filename, names, true), content);
}

function addTrimReport(zip, reports) {
  const name = dedupeName('trim-report.json', zipFilenames(zip), true);
  zip.file(name, JSON.stringify({ transcripts: reports }, null, 2));
}

async function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// --- Export entry points ---

async function exportSingle(conv, settingsOverride) {
  const settings = settingsOverride || await loadSettings();
  const format   = settings.format || 'md';
  const ext      = format === 'txt' ? 'txt' : 'md';
  const title    = chatTitle(conv);
  console.log(`[exporter] exporting single: ${conv.uuid}`);

  const report = settings.includeTrimReport ? createTrimReport() : null;
  const { text, images, nonImageFiles } = await conversationToText(conv, settings, { report });
  const needsZip = report || (images.length > 0 && settings.zip) || (nonImageFiles.length > 0 && settings.zipFiles);

  if (!needsZip) {
    await triggerDownload(new Blob([text], { type: 'text/plain' }), `${title}.${ext}`);
    console.log(`[exporter] single done (no zip): ${title}.${ext}`);
    return;
  }

  const zip  = buildZip(title, text, ext, images, nonImageFiles, settings);
  if (report) addTrimReport(zip, [{ file: `${title}.${ext}`, ...report }]);
  const blob = await zip.generateAsync({ type: 'blob' });
  await triggerDownload(blob, `${title}.zip`);
  console.log(`[exporter] single done (zip): ${title}.zip`);
}

async function exportBulk(results, settingsOverride, opts = {}) {
  const settings = settingsOverride || await loadSettings();
  const format   = settings.format || 'md';

  if (!opts.zipName && results.length === 1 && results[0].success && results[0].data)
    return exportSingle(results[0].data, settings);

  console.log(`[exporter] bulk export: ${results.length} results`);
  const ext = format === 'txt' ? 'txt' : 'md';
  const zip = new JSZip();
  let ok = 0, fail = 0;
  const usedTitles = new Set();
  const reports = [];
  const documents = [];

  try {
    for (let ri = 0; ri < results.length; ri++) {
      const result = results[ri];
      const rawName  = result.data?.name || result.uuid || '';
      const chatName = opts.progressPrefix ? `${opts.progressPrefix} · ${rawName}` : rawName;
      bulkScope = { index: ri, total: results.length, name: chatName, frac: 0 };
      reportProgress('conv', ri, results.length, chatName);
      if (!result.success || !result.data) {
        console.warn('[exporter] skipping failed result:', result.error || result.uuid);
        fail++;
        continue;
      }
      const conv   = result.data;
      const title  = dedupeName(chatTitle(conv), usedTitles, false);
      const report = settings.includeTrimReport ? createTrimReport() : null;
      const { text, images, nonImageFiles } = await conversationToText(conv, settings, { imagePrefix: `${title}_`, report });
      const filename = `${title}.${ext}`;
      zip.file(filename, text);
      if (settings.zip && images.length > 0)
        images.forEach(img => zip.file(img.filename, img.blob));
      if (settings.zipFiles && nonImageFiles.length > 0)
        for (const f of nonImageFiles) documents.push({ filename: `${title}_${f.filename}`, content: f.content });
      if (report) reports.push({ file: filename, ...report });
      ok++;
    }
  } finally {
    bulkScope = null;
  }

  console.log(`[exporter] bulk: ${ok} ok, ${fail} failed`);
  addZipDocuments(zip, documents);
  if (reports.length) addTrimReport(zip, reports);
  reportProgress('zipping', ok + fail, results.length, 'Packaging ZIP…');
  const blob = await zip.generateAsync({ type: 'blob' });
  await triggerDownload(blob, opts.zipName || `claude_export_${Date.now()}.zip`);
  reportProgress('done', results.length, results.length, 'Done');
  console.log('[exporter] bulk zip downloaded');
}

// --- Clipboard export ---

// Expose conversationToText for content.js inline fallback
window._cceConversationToText = conversationToText;

// copyChatText: same rendering pipeline as exportSingle, but writes to clipboard.
// Respects all extension settings (format, thinking, tools, images, ocr).
// Images and files are NOT included in the clipboard text (only their labels/text).
async function copyChatText(conv, settingsOverride) {
  const settings = settingsOverride || await loadSettings();
  console.log(`[exporter] clipboard copy: ${conv.uuid}`);
  const { text } = await conversationToText(conv, settings);
  await navigator.clipboard.writeText(text);
  reportProgress('done', 1, 1, 'Copied to clipboard');
  console.log('[exporter] copied to clipboard');
}

// Expose for content.js
window.copyChatText = copyChatText;
