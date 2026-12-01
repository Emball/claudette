// Read-only chat reader backed by local storage.
const chatElement = id => document.getElementById(id);
const originalLink = chatElement('original');
const archiveStatus = chatElement('state');
const messageList = chatElement('messages');
const branchToggle = chatElement('branch');
const archiveParams = new URLSearchParams(location.search);
const archiveId = /^[a-f0-9-]{36}$/i;

function isMarkdownFile(name) {
  return /\.(?:md|markdown|mdown)$/i.test(name);
}

function addDisclosure(parent, label, text, markdown = true) {
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = label;
  details.append(summary);
  if (markdown) appendArchiveMarkdown(details, text);
  else if (typeof text === 'string' && text) details.append(archiveCode(text));
  parent.append(details);
}

function renderArchiveMessage(message, isMatch) {
  const turn = document.createElement('article');
  const human = message.sender === 'human';
  turn.className = `turn ${human ? 'human' : 'assistant'}${isMatch ? ' match' : ''}`;
  const header = document.createElement('div');
  header.className = 'turn-header';
  const role = document.createElement('strong');
  role.textContent = human ? 'You' : 'Claude';
  header.append(role);
  const stamp = libraryDate(message.created_at, true);
  if (stamp) {
    const time = document.createElement('time');
    time.dateTime = message.created_at;
    time.textContent = stamp;
    header.append(time);
  }
  turn.append(header);

  for (const block of libraryMessageBlocks(message)) {
    if (block.type === 'text') appendArchiveMarkdown(turn, block.text);
    else if (block.type === 'thinking') {
      const thought = [block.thinking, ...(block.summaries || []).map(item => item?.summary)].filter(Boolean).join('\n\n');
      if (thought) addDisclosure(turn, 'Thinking', thought);
    } else if (block.type === 'artifact') {
      const title = block.title || 'Artifact';
      addDisclosure(turn, title, block.content,
        isMarkdownFile(title) || /^(?:md|markdown)$/i.test(block.language || ''));
    } else if (block.type === 'document') {
      const content = block.text || block.document?.text || block.document?.content;
      const name = block.name || block.document?.name || 'Document';
      addDisclosure(turn, name, content || 'No archived document text.', isMarkdownFile(name));
    } else if (block.type === 'context') {
      addDisclosure(turn, 'Pasted context', block.body || block.text || block.content);
    } else if (block.type === 'tool_use' || block.type === 'tool_result') {
      const input = block.input?.command || (block.input ? JSON.stringify(block.input, null, 2) : '');
      const output = Array.isArray(block.content) ? block.content.map(item => item.text || '').join('\n') : block.content;
      addDisclosure(turn, block.title || block.name || 'Tool', input || output, false);
    }
  }

  for (const attachment of libraryAttachments(message)) {
    const filename = attachment.file_name || attachment.name || 'Attachment';
    const text = attachment.extracted_content || attachment.text || attachment.content;
    if (typeof text === 'string' && text) {
      addDisclosure(turn, filename, text, isMarkdownFile(filename));
    } else {
      const label = document.createElement('span');
      label.className = 'attachment';
      label.textContent = filename + (attachment.file_kind === 'image' ? ' · archived image reference' : ' · file reference');
      turn.append(label);
    }
  }
  return turn;
}

async function openArchive() {
  const orgId = archiveParams.get('account');
  const uuid = archiveParams.get('chat');
  if (!archiveId.test(orgId || '') || !archiveId.test(uuid || '')) throw new Error('This archive link is incomplete.');
  const { library = {}, accountRegistry = {} } = await chrome.storage.local.get(['library', 'accountRegistry']);
  const entry = library[orgId]?.[uuid];
  if (!entry?.messages_z) throw new Error('This chat is no longer in the local library. Sync its account to restore it.');

  const all = await decodeLibraryMessages(entry.messages_z);
  const active = libraryActiveBranch(all, entry.current_leaf_message_uuid);
  const chronological = [...all].sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
  const selectedIndex = archiveParams.get('match');
  const match = selectedIndex !== null && /^\d+$/.test(selectedIndex) ? all[Number(selectedIndex)] : null;
  let showAll = !active || (match && !active.includes(match));

  const title = entry.name || 'Untitled';
  chatElement('title').textContent = title;
  document.title = `${title} · Claudette library`;
  originalLink.href = `https://claude.ai/chat/${uuid}`;
  originalLink.hidden = false;

  function render(scrollToMatch = false) {
    const messages = showAll ? chronological : active;
    const date = libraryDate(entry.created_at, true);
    const updated = libraryDate(entry.updated_at, true);
    chatElement('metadata').textContent = [
      libraryAccountLabel(accountRegistry, orgId, entry.accountLabel), date && `Created ${date}`,
      updated && updated !== date && `Updated ${updated}`,
      libraryLength(messages.length, 'message'),
    ].filter(Boolean).join(' · ');
    branchToggle.hidden = !active || active.length === all.length;
    branchToggle.textContent = showAll ? 'Show active branch' : 'Show all archived branches';
    const content = document.createDocumentFragment();
    for (const message of messages) content.append(renderArchiveMessage(message, message === match));
    messageList.replaceChildren(content);
    archiveStatus.hidden = messages.length > 0;
    archiveStatus.textContent = 'There are no saved messages in this chat.';
    if (scrollToMatch) messageList.querySelector('.match')?.scrollIntoView({ block: 'start' });
  }

  branchToggle.addEventListener('click', () => {
    showAll = !showAll;
    render();
  });
  render(!!match);
}

openArchive().catch(err => {
  console.error('[library chat] open failed:', err);
  archiveStatus.textContent = err.message;
});
