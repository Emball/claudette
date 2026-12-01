// Shared helpers for the offline library pages.
async function decodeLibraryMessages(encoded) {
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('deflate-raw'));
  const messages = await new Response(stream).json();
  if (!Array.isArray(messages)) throw new Error('Invalid conversation archive');
  return messages;
}

function libraryAccountLabel(registry, orgId, fallback) {
  const account = registry[orgId];
  return account?.email || account?.orgName || fallback || orgId;
}

function libraryDate(value, includeTime = false) {
  const date = new Date(value || NaN);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    ...(includeTime ? { timeStyle: 'short' } : {}),
  }).format(date);
}

function libraryLength(total, singular, plural = singular + 's') {
  return `${total.toLocaleString()} ${total === 1 ? singular : plural}`;
}

function libraryMessageBlocks(message) {
  if (Array.isArray(message.content) && message.content.length) return message.content;
  const text = typeof message.content === 'string' ? message.content : message.text;
  return text ? [{ type: 'text', text }] : [];
}

function libraryAttachments(message) {
  return [...(message.attachments || []), ...(message.files || [])];
}

function libraryActiveBranch(messages, leafId) {
  if (!leafId) return null;
  const byId = new Map(messages.map(message => [message.uuid, message]));
  const active = [];
  const seen = new Set();
  let message = byId.get(leafId);
  while (message && !seen.has(message.uuid)) {
    active.push(message);
    seen.add(message.uuid);
    message = byId.get(message.parent_message_uuid);
  }
  return active.length ? active.reverse() : null;
}
