// Match distinctive spans of archived turns without relying on titles, speaker labels, or export framing.
const LEGACY_WORD = /[\p{L}\p{M}\p{N}]+/gu;
const LEGACY_WINDOW = 12;
const LEGACY_BASE = 16777619;
const LEGACY_TURNS_PER_CHAT = 96;
const LEGACY_SPANS_PER_TURN = 6;
const LEGACY_MAX_SHARED = 8;
const LEGACY_SAMPLE_CHARS = 2048;
const LEGACY_POWER = Array.from({ length: LEGACY_WINDOW }).reduce(value => Math.imul(value, LEGACY_BASE), 1);

function legacyText(text) {
  return text.replace(/<!--[\s\S]*?-->|<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\s*\/?>/gi, ' ')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|nbsp|amp|quot|apos|lt|gt|rsquo|lsquo|rdquo|ldquo|ndash|mdash);/gi, (_, entity) => {
      if (entity[0] !== '#') return ' ';
      const hex = entity[1].toLowerCase() === 'x';
      const value = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return value <= 0x10ffff ? String.fromCodePoint(value) : ' ';
    })
    .replace(/\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/g, ']')
    .normalize('NFKC').toLowerCase();
}

function legacySampleIndices(last, limit) {
  const count = Math.min(last + 1, limit);
  if (count <= 0) return [];
  if (count === 1) return [0];
  return Array.from({ length: count }, (_, i) => Math.round(i * last / (count - 1)));
}

function legacyWordHash(word) {
  let hash = 2166136261;
  for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), LEGACY_BASE);
  return hash;
}

function legacyFingerprint(words) {
  let hash = 0;
  for (const word of words) hash = Math.imul(hash, LEGACY_BASE) + legacyWordHash(word) | 0;
  return hash;
}

function legacyAnchors(messages) {
  const turns = messages.filter(message => message.sender === 'human' || message.sender === 'assistant');
  const anchors = new Map();
  for (const turn of legacySampleIndices(turns.length - 1, LEGACY_TURNS_PER_CHAT)) {
    const raw = libraryMessageBlocks(turns[turn]).filter(block =>
      block.type === 'text' && !block.is_paste && !block.paste_id).map(block => block.text).join('\n');
    if (/\[Claudette (?:Chat Export|Chain Handoff):/i.test(raw)) continue;
    const text = legacyText(raw);
    const offsets = text.length <= LEGACY_SAMPLE_CHARS
      ? [0]
      : legacySampleIndices(text.length - LEGACY_SAMPLE_CHARS, 3);
    for (const offset of offsets) {
      const words = [...text.slice(offset, offset + LEGACY_SAMPLE_CHARS).matchAll(LEGACY_WORD)];
      // Skip a potentially clipped word when sampling the middle of a long turn.
      if (offset && words[0]?.index === 0) words.shift();
      const lastStart = words.length - LEGACY_WINDOW;
      let positions = legacySampleIndices(lastStart, offsets.length === 1 ? LEGACY_SPANS_PER_TURN : 2);
      if (offsets.length > 1 && offset === 0) positions = [0, LEGACY_WINDOW];
      if (offsets.length > 1 && offset === offsets.at(-1)) positions = [Math.max(0, lastStart - LEGACY_WINDOW), lastStart];
      for (const i of positions) {
        const window = words.slice(i, i + LEGACY_WINDOW);
        if (window.length < LEGACY_WINDOW) continue;
        const tokens = window.map(word => word[0]);
        if (new Set(tokens).size < 5) continue;
        const signature = tokens.join(' ');
        if (!anchors.has(signature)) {
          const last = window.at(-1);
          anchors.set(signature, {
            signature, hash: legacyFingerprint(tokens), turn,
            start: offset + window[0].index, end: offset + last.index + last[0].length,
          });
        }
      }
    }
  }
  return [...anchors.values()];
}

function legacyPasteText(message) {
  const pieces = libraryMessageBlocks(message).map(block => {
    if (block.type === 'text') return block.text;
    if (block.type === 'context') return block.body || block.text || block.content;
    if (block.type === 'document') return block.text || block.document?.text || block.document?.content;
  });
  for (const file of libraryAttachments(message)) pieces.push(file.extracted_content || file.text || file.content);
  return pieces.filter(value => typeof value === 'string').join('\n');
}

function legacyCorroborated(matches) {
  const spans = [...matches.values()];
  const first = spans[0];
  const other = spans.find(span => span.turn !== first.turn);
  if (other && spans.some(span => {
    const earlier = span.turn === first.turn ? other : first;
    return span.position - earlier.position >= LEGACY_WINDOW;
  })) return true;
  // A paste can omit every other turn. Require three separate spans to accept one retained turn.
  const turns = new Map();
  for (const span of spans) {
    const previous = turns.get(span.turn);
    if (previous && (span.start < previous.end || span.position - previous.position < LEGACY_WINDOW)) continue;
    const count = (previous?.count || 0) + 1;
    if (count >= 3) return true;
    turns.set(span.turn, { end: span.end, position: span.position, count });
  }
  return false;
}

function legacyDetector(chats) {
  const fingerprints = new Map();
  for (const source of chats) {
    const sourceId = archiveChatKey(source);
    for (const anchor of source.legacyAnchors || []) {
      if (!fingerprints.has(anchor.hash)) fingerprints.set(anchor.hash, []);
      const candidates = fingerprints.get(anchor.hash);
      if (candidates.length <= LEGACY_MAX_SHARED) candidates.push({ source, sourceId, anchor });
    }
  }

  const edges = new Map();
  const quotedTurns = new Map();
  function link(from, to) {
    if (!edges.has(to)) edges.set(to, new Set());
    edges.get(to).add(from);
  }

  function scan(dest, raw, turn) {
    if (raw.length < 64 || /^\s*\[claudette chain handoff:/i.test(raw)) return;
    const destId = archiveChatKey(dest);
    const candidates = new Map();
    const hashes = new Int32Array(LEGACY_WINDOW);
    const words = new Array(LEGACY_WINDOW);
    let hash = 0;
    let position = 0;
    for (const match of legacyText(raw).matchAll(LEGACY_WORD)) {
      const i = position % LEGACY_WINDOW;
      const word = match[0];
      const wordHash = legacyWordHash(word);
      hash = Math.imul(hash, LEGACY_BASE) + wordHash - Math.imul(hashes[i], LEGACY_POWER) | 0;
      hashes[i] = wordHash;
      words[i] = word;
      position++;
      if (position < LEGACY_WINDOW) continue;
      const hits = fingerprints.get(hash);
      if (!hits?.length || hits.length > LEGACY_MAX_SHARED) continue;
      const start = position % LEGACY_WINDOW;
      const signature = words.slice(start).concat(words.slice(0, start)).join(' ');
      for (const { source, sourceId, anchor } of hits) {
        if (anchor.signature !== signature || sourceId === destId || quotedTurns.get(sourceId)?.has(anchor.turn) ||
          (source.created && dest.created && source.created > dest.created)) continue;
        if (!candidates.has(source)) candidates.set(source, new Map());
        const spans = candidates.get(source);
        if (!spans.has(signature)) spans.set(signature, { ...anchor, position: position - LEGACY_WINDOW });
      }
    }

    const credible = [...candidates].filter(([, spans]) => legacyCorroborated(spans));
    const ownership = new Map();
    for (const [, spans] of credible) {
      for (const signature of spans.keys()) ownership.set(signature, (ownership.get(signature) || 0) + 1);
    }
    const ordered = [];
    for (const [source, spans] of credible) {
      const distinct = [...spans.values()].filter(span => ownership.get(span.signature) === 1);
      if (!distinct.length) continue;
      link(archiveChatKey(source), destId);
      ordered.push({ source, first: distinct[0].position, last: distinct.at(-1).position + LEGACY_WINDOW });
    }

    // Avoid treating a continuation's copied human turn as that chat's own text.
    if (ordered.length && turn !== undefined) {
      if (!quotedTurns.has(destId)) quotedTurns.set(destId, new Set());
      quotedTurns.get(destId).add(turn);
    }

    // A single paste can contain multiple manually assembled sessions. Infer order only
    // when their distinguishing excerpts occupy separate runs and the dates agree.
    ordered.sort((a, b) => a.first - b.first);
    for (let i = 1; i < ordered.length; i++) {
      const before = ordered[i - 1], after = ordered[i];
      if (before.last <= after.first && before.source.created && before.source.created < after.source.created)
        link(archiveChatKey(before.source), archiveChatKey(after.source));
    }
  }
  return { scan, edges };
}
