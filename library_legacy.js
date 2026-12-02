// Find references to older library chats in pasted human messages.
const LEGACY_FRAME = /^\[Claudette Chat Export: ("[^\r\n]*"|[^\r\n]*)\][ \t]*\r?$/gim;
const LEGACY_ROLE = /^(?:\*\*)?(You|User|Human|Claude|Assistant):(?:\*\*)?[ \t]+/gim;
const ANCHOR_LENGTH = 96;
const PREFIX_LENGTH = 24;

function legacyName(text) {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function legacyAnchors(messages) {
  const anchors = new Map();
  for (const message of messages) {
    if (message.sender !== 'human' && message.sender !== 'assistant') continue;
    const text = libraryMessageBlocks(message).filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (/\[Claudette (?:Chat Export|Chain Handoff):/i.test(text)) continue;
    const anchor = legacyName(text).slice(0, ANCHOR_LENGTH);
    if (anchor.length >= 48) anchors.set(anchor, message.sender);
    if (anchors.size >= 40) break;
  }
  return anchors;
}

function compareArchiveChronology(a, b) {
  return (a.created || Infinity) - (b.created || Infinity) ||
    archiveChatKey(a).localeCompare(archiveChatKey(b));
}

function legacyDetector(chats) {
  const byName = new Map();
  const byAnchor = new Map();
  const byStart = new Map();
  for (const chat of chats) {
    if (!chat.legacyAnchors?.size) continue;
    const name = legacyName(chat.title);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(chat);
    for (const [anchor, role] of chat.legacyAnchors) {
      const key = role + ':' + anchor;
      if (!byAnchor.has(key)) byAnchor.set(key, []);
      byAnchor.get(key).push(chat);
      const prefix = anchor.slice(0, PREFIX_LENGTH);
      if (!byStart.has(prefix)) byStart.set(prefix, []);
      byStart.get(prefix).push({ source: chat, anchor, role });
    }
  }

  const edges = new Map();
  function scan(dest, text) {
    if (text.length < 96 || /^\s*\[claudette chain handoff:/i.test(text)) return;
    const destId = archiveChatKey(dest);
    const eligible = source => archiveChatKey(source) !== destId &&
      (!source.created || !dest.created || source.created <= dest.created);
    const found = new Set();
    const names = new Set();
    for (const header of text.matchAll(LEGACY_FRAME)) names.add(legacyName(header[1].replace(/^"|"$/g, '')));
    if (names.size) {
      const body = legacyName(text);
      for (const name of names) {
        const evidence = (byName.get(name) || []).filter(eligible).map(source => {
          const shared = [...source.legacyAnchors.keys()].filter(anchor => body.includes(anchor));
          return { source, score: shared.length >= 2 ? shared.length : shared[0]?.length === ANCHOR_LENGTH ? 1 : 0 };
        }).sort((a, b) => b.score - a.score);
        if (evidence[0]?.score > (evidence[1]?.score || 0)) found.add(evidence[0].source);
      }
    } else {
      const roles = [...text.matchAll(LEGACY_ROLE)];
      const candidates = new Map();
      for (const [i, role] of roles.entries()) {
        const speaker = /^(claude|assistant)$/i.test(role[1]) ? 'assistant' : 'human';
        const anchor = legacyName(text.slice(role.index + role[0].length, roles[i + 1]?.index)).slice(0, ANCHOR_LENGTH);
        for (const source of byAnchor.get(speaker + ':' + anchor) || []) {
          if (!eligible(source)) continue;
          if (!candidates.has(source)) candidates.set(source, new Set());
          candidates.get(source).add(speaker);
        }
      }
      let credible = [...candidates].filter(([, speakers]) => speakers.size === 2);
      if (!credible.length && text.length >= 256) {
        const body = legacyName(text);
        for (const word of body.matchAll(/\S+/g)) {
          const prefix = body.slice(word.index, word.index + PREFIX_LENGTH);
          for (const { source, anchor, role } of byStart.get(prefix) || []) {
            if (!eligible(source) || !body.startsWith(anchor, word.index)) continue;
            if (!candidates.has(source)) candidates.set(source, new Set());
            candidates.get(source).add(role);
          }
        }
        credible = [...candidates].filter(([, speakers]) => speakers.size === 2);
      }
      if (credible.length === 1) found.add(credible[0][0]);
    }

    for (const source of found) {
      const sourceId = archiveChatKey(source);
      if (!edges.has(destId)) edges.set(destId, new Set());
      edges.get(destId).add(sourceId);
    }
  }
  return { scan, edges };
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

function reviewLegacyLinks(links, chats, chains) {
  const byId = new Map(chats.map(chat => [archiveChatKey(chat), chat]));
  const known = new Map();
  for (const chain of chains) {
    const earlier = [];
    for (const session of chain.sessions) {
      const key = archiveChatKey(session);
      if (!known.has(key)) known.set(key, new Set());
      for (const parent of earlier) known.get(key).add(parent);
      earlier.push(key);
    }
  }
  const pending = new Map();
  for (const [to, from] of links) {
    if (!byId.has(to)) continue;
    const sources = [...from].filter(id => byId.has(id) && !known.get(to)?.has(id));
    if (sources.length) pending.set(to, new Set(sources));
  }
  return legacyChainGroups(pending, byId).map(ids => ids.map(id => byId.get(id)));
}

function legacyChainGroups(edges, byId) {
  const neighbours = new Map();
  const downstream = new Map();
  const connect = (a, b) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a).add(b);
  };
  for (const [to, earlier] of edges) {
    for (const from of earlier) {
      connect(from, to);
      if (!downstream.has(from)) downstream.set(from, []);
      downstream.get(from).push(to);
      connect(to, from);
    }
  }
  const seen = new Set();
  const proposals = [];
  for (const key of neighbours.keys()) {
    if (seen.has(key)) continue;
    const component = new Set([key]);
    for (const id of component) {
      seen.add(id);
      for (const neighbor of neighbours.get(id)) component.add(neighbor);
    }
    const incoming = new Map([...component].map(id => [id, edges.get(id)?.size || 0]));
    const available = [...component].filter(id => !incoming.get(id));
    const order = [];
    while (available.length === 1) {
      const id = available.pop();
      order.push(id);
      for (const next of downstream.get(id) || []) {
        const count = incoming.get(next) - 1;
        incoming.set(next, count);
        if (!count) available.push(next);
      }
    }
    if (order.length === component.size) proposals.push(order);
    else {
      // Branched evidence is shown as separate observed links, without inferring an order between branches.
      for (const to of component) {
        for (const from of edges.get(to) || []) {
          if (edges.get(from)?.has(to)) continue;
          proposals.push([from, to]);
        }
      }
    }
  }
  return proposals.sort((a, b) => compareArchiveChronology(byId.get(a[0]), byId.get(b[0])));
}
