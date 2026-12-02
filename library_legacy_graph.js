// Turn observed paste links into reviewable paths while keeping alternate continuations separate.
function compareArchiveChronology(a, b) {
  return (a.created || Infinity) - (b.created || Infinity) ||
    archiveChatKey(a).localeCompare(archiveChatKey(b));
}

function reviewLegacyLinks(links, chats, chains) {
  const byId = new Map(chats.map(chat => [archiveChatKey(chat), chat]));
  const parents = new Map([...links].map(([to, from]) => [to, new Set(from)]));
  const confirmed = new Map();
  for (const chain of chains) {
    const earlier = [];
    for (const session of chain.sessions) {
      const key = archiveChatKey(session);
      if (!confirmed.has(key)) confirmed.set(key, new Set());
      for (const parent of earlier) confirmed.get(key).add(parent);
      const previous = earlier.at(-1);
      if (byId.has(key) && byId.has(previous) && key !== previous) {
        if (!parents.has(key)) parents.set(key, new Set());
        parents.get(key).add(previous);
      }
      earlier.push(key);
    }
  }
  return legacyChainGroups(parents, confirmed, byId).map(ids => ids.map(id => byId.get(id)));
}

function legacyChainGroups(parents, confirmed, byId) {
  const chronology = (a, b) => compareArchiveChronology(byId.get(a), byId.get(b));
  const outgoing = new Map();
  const incoming = new Map();
  for (const [to, sources] of parents) {
    if (!byId.has(to)) continue;
    for (const from of sources) {
      if (from === to || !byId.has(from)) continue;
      if (!incoming.has(from)) incoming.set(from, 0);
      incoming.set(to, (incoming.get(to) || 0) + 1);
      if (!outgoing.has(from)) outgoing.set(from, []);
      outgoing.get(from).push(to);
    }
  }

  const order = [...incoming.keys()].filter(id => !incoming.get(id)).sort(chronology);
  for (const from of order) {
    for (const to of outgoing.get(from) || []) {
      const count = incoming.get(to) - 1;
      incoming.set(to, count);
      if (!count) order.push(to);
    }
  }

  // When a paste quotes a complete chain, a direct reference to its ancestor is
  // redundant if that ancestor can already reach the chat through earlier sessions.
  const index = new Map(order.map((id, i) => [id, i]));
  const reachable = new Map();
  const forward = new Map();
  const backward = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const from = order[i];
    const reached = new Set();
    const children = (outgoing.get(from) || []).filter(to => index.has(to))
      .sort((a, b) => index.get(a) - index.get(b));
    const kept = [];
    for (const to of children) {
      if (reached.has(to)) continue;
      kept.push(to);
      reached.add(to);
      for (const descendant of reachable.get(to)) reached.add(descendant);
      if (!backward.has(to)) backward.set(to, []);
      backward.get(to).push(from);
    }
    reachable.set(from, reached);
    forward.set(from, kept);
  }

  const unused = new Map([...forward].map(([from, children]) => [
    from, new Set(children.filter(to => !confirmed.get(to)?.has(from))),
  ]));
  const proposals = [];
  for (const from of order) {
    for (const to of unused.get(from)) {
      unused.get(from).delete(to);
      const before = [from];
      let at = from;
      while (backward.has(at)) {
        const choices = backward.get(at);
        const previous = choices.find(id => unused.get(id).has(at)) ?? (choices.length === 1 ? choices[0] : null);
        if (previous === null) break;
        unused.get(previous).delete(at);
        before.push(previous);
        at = previous;
      }

      const path = before.reverse();
      path.push(to);
      at = to;
      while (forward.get(at).length) {
        const choices = forward.get(at);
        const next = unused.get(at).values().next().value ?? (choices.length === 1 ? choices[0] : null);
        if (next === null) break;
        unused.get(at).delete(next);
        path.push(next);
        at = next;
      }
      proposals.push(path);
    }
  }

  // An inconsistent cycle cannot supply a reliable session order.
  for (const [from, children] of outgoing) {
    for (const to of children) {
      if (index.has(from) && index.has(to)) continue;
      if (!confirmed.get(to)?.has(from) && !parents.get(from)?.has(to)) proposals.push([from, to]);
    }
  }
  return proposals.sort((a, b) => chronology(a[0], b[0]) || b.length - a.length ||
    chronology(a.at(-1), b.at(-1)));
}
