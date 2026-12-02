// Chain picker on Claude.ai. The library supplies the source sessions.
let activeChainPanel = null;
let lastChainVisit = { id: null, at: 0 };

function chainElement(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  if (tag === 'button') element.type = 'button';
  return element;
}

function closeChainPicker(restoreFocus = false) {
  if (!activeChainPanel) return;
  const { panel, button, dismiss } = activeChainPanel;
  document.removeEventListener('pointerdown', dismiss, true);
  panel.remove();
  button.setAttribute('aria-expanded', 'false');
  if (restoreFocus && button.isConnected) button.focus();
  activeChainPanel = null;
}

function makeChainButton(className = '') {
  const button = chainElement('button', 'Chain', className);
  button.dataset.cce = 'chat-chain';
  button.setAttribute('aria-controls', 'cce-chain-picker');
  button.setAttribute('aria-expanded', 'false');
  button.title = 'Manage conversation chains';
  button.onclick = event => {
    event.preventDefault();
    event.stopPropagation();
    if (activeChainPanel?.button === button) closeChainPicker(true);
    else openChainPicker(button);
  };
  return button;
}

function formatChainChat(chat) {
  const date = chat.createdAt ? new Date(chat.createdAt).toLocaleDateString() : '';
  return [chat.name, chat.account, date].filter(Boolean).join(' · ');
}

async function openChainPicker(button) {
  closeChainPicker();
  const panel = chainElement('section', '', 'cce-chain-picker');
  panel.id = 'cce-chain-picker';
  panel.dataset.cce = 'chain-picker';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Conversation chains');
  const bounds = button.getBoundingClientRect();
  panel.style.right = `${Math.max(8, innerWidth - bounds.right)}px`;
  if (bounds.top > innerHeight / 2) panel.style.bottom = `${innerHeight - bounds.top + 8}px`;
  else panel.style.top = `${bounds.bottom + 8}px`;
  const dismiss = event => {
    if (!panel.contains(event.target) && !button.contains(event.target)) closeChainPicker();
  };
  document.addEventListener('pointerdown', dismiss, true);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeChainPicker(true);
    }
  });
  activeChainPanel = { panel, button, dismiss };
  button.setAttribute('aria-expanded', 'true');

  const heading = chainElement('h2', 'Conversation chains');
  const status = chainElement('div', 'Loading library…', 'cce-chain-status');
  status.setAttribute('role', 'status');
  const body = chainElement('div', '', 'cce-chain-body');
  panel.append(heading, status, body);
  document.body.append(panel);

  try {
    const [catalog, destination] = await Promise.all([
      sendToBackground('chainCatalog'),
      location.pathname === '/new' ? sendToBackground('detectOrgAndAccount') : null,
    ]);
    catalog.destination = destination;
    if (!panel.isConnected) return;
    status.textContent = '';
    renderChainPicker(body, status, catalog);
  } catch (err) {
    console.error('[chain] picker failed:', err.message);
    status.textContent = err.message;
  }
}

function renderChainPicker(container, status, catalog, preferredChain = '') {
  container.replaceChildren();
  const list = chainElement('select');
  list.setAttribute('aria-label', 'Saved chain');
  list.append(new Option('New chain', ''));
  const projects = new Map();
  for (const chain of catalog.chains) {
    const project = chain.project || 'Unfiled';
    if (!projects.has(project)) {
      const group = chainElement('optgroup');
      group.label = project;
      projects.set(project, group);
    }
    projects.get(project).append(new Option(chain.name, chain.id));
  }
  list.append(...[...projects.values()].sort((a, b) => a.label.localeCompare(b.label)));
  list.value = preferredChain;
  const detail = chainElement('div', '', 'cce-chain-body');
  list.addEventListener('change', draw);
  container.append(list, detail);

  function draw() {
    status.textContent = '';
    detail.replaceChildren();
    const chain = catalog.chains.find(item => item.id === list.value);
    if (chain) renderSavedChain(detail, status, chain, list, catalog.destination);
    else renderNewChain(detail, status, catalog, id => renderChainPicker(container, status, catalog, id));
  }

  draw();
  list.focus();
}

function renderNewChain(container, status, catalog, saved) {
  if (!catalog.chats.length) {
    container.append(chainElement('p', 'Sync an account in the Claudette Library to choose source chats.'));
    return;
  }

  const project = chainElement('input');
  project.placeholder = 'Project folder (optional)';
  project.setAttribute('aria-label', 'Project folder');
  project.maxLength = 100;
  const projectSuggestions = chainElement('datalist');
  projectSuggestions.id = 'cce-chain-projects';
  project.setAttribute('list', projectSuggestions.id);
  for (const folder of catalog.projects || []) projectSuggestions.append(new Option(folder, folder));
  const name = chainElement('input');
  name.placeholder = 'Chain name';
  name.setAttribute('aria-label', 'Chain name');
  name.maxLength = 100;
  const search = chainElement('input');
  search.type = 'search';
  search.placeholder = 'Find an archived chat';
  search.setAttribute('aria-label', 'Find an archived chat');
  const recent = chainElement('div', '', 'cce-chain-recent');
  const selectedList = chainElement('ol', '', 'cce-chain-order');
  const save = chainElement('button', 'Save chain');
  const selected = [];
  const key = chat => `${chat.orgId}/${chat.convId}`;

  function renderSelection() {
    const filter = search.value.trim().toLowerCase();
    const matches = catalog.chats.filter(chat => formatChainChat(chat).toLowerCase().includes(filter)).slice(0, 30);
    recent.replaceChildren(...matches.map(chat => {
      const button = chainElement('button', formatChainChat(chat));
      const index = selected.findIndex(item => key(item) === key(chat));
      button.setAttribute('aria-pressed', String(index >= 0));
      button.onclick = () => {
        if (index >= 0) selected.splice(index, 1);
        else {
          const before = selected.findIndex(item => item.createdAt && item.createdAt > chat.createdAt);
          selected.splice(before < 0 || !chat.createdAt ? selected.length : before, 0, chat);
        }
        renderSelection();
        [...recent.children].find(child => child.textContent === button.textContent)?.focus();
      };
      return button;
    }));
    if (!matches.length) recent.textContent = 'No matching chats.';
    selectedList.replaceChildren(...selected.map((chat, i) => {
      const row = chainElement('li', formatChainChat(chat));
      for (const [delta, arrow, label] of [[-1, '↑', 'Move earlier'], [1, '↓', 'Move later']]) {
        const button = chainElement('button', arrow);
        button.setAttribute('aria-label', `${label}: ${chat.name}`);
        const to = i + delta;
        button.disabled = to < 0 || to >= selected.length;
        button.onclick = () => {
          [selected[i], selected[to]] = [selected[to], selected[i]];
          renderSelection();
          selectedList.children[to]?.querySelector('button:not(:disabled)')?.focus();
        };
        row.append(' ', button);
      }
      return row;
    }));
    save.disabled = !name.value.trim() || !selected.length;
  }

  name.addEventListener('input', () => { save.disabled = !name.value.trim() || !selected.length; });
  search.addEventListener('input', renderSelection);
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const refs = selected.map(({ orgId, convId }) => ({ orgId, convId }));
      const { chain } = await sendToBackground('chainCreate', { name: name.value, project: project.value, refs });
      catalog.chains.push(chain);
      if (container.isConnected) saved(chain.id);
    } catch (err) {
      console.error('[chain] save failed:', err.message);
      status.textContent = err.message;
      save.disabled = false;
    }
  });

  container.append(project, projectSuggestions, name, chainElement('h3', 'Recent library chats'), search, recent,
    chainElement('h3', 'Handoff order'), selectedList, save);
  renderSelection();
}

function renderSavedChain(container, status, chain, picker, destination) {
  const order = chainElement('ol', '', 'cce-chain-order');
  order.append(...chain.sessions.map(chat => chainElement('li', formatChainChat(chat))));
  const link = chainElement('button', 'Link and send');
  link.disabled = location.pathname !== '/new' || !destination;
  const help = link.disabled
    ? 'Open a new Claude chat, then choose this chain to link it.'
    : `Send these sessions to ${destination.email || destination.orgName || destination.orgId}.`;
  container.append(order, link, chainElement('p', help));

  link.addEventListener('click', async () => {
    link.disabled = picker.disabled = true;
    status.textContent = 'Preparing handoff…';
    try {
      await sendChainHandoff(chain, container, destination.orgId);
      if (container.isConnected) closeChainPicker();
      if (location.pathname === '/new') showChainNotice('Handoff submitted. Waiting for the new chat…');
    } catch (err) {
      console.error('[chain] link failed:', err.message);
      status.textContent = err.message;
      link.disabled = picker.disabled = false;
    }
  });
}

function newChatEditor() {
  if (location.pathname !== '/new') throw new Error('Open a new chat to link this chain.');
  const editors = [...document.querySelectorAll('[contenteditable="true"], textarea')]
    .filter(el => el.getClientRects().length);
  if (editors.length !== 1) throw new Error('Could not identify the new chat composer.');
  const editor = editors[0];
  if ((editor.value ?? editor.innerText ?? '').trim()) throw new Error('Clear the current draft before linking.');
  return editor;
}

function newChatSendButton() {
  const buttons = [...document.querySelectorAll('button[data-testid="chat-input-send"]')]
    .filter(button => button.getClientRects().length);
  return buttons.length === 1 ? buttons[0] : null;
}

async function sendChainHandoff(chain, container, targetOrgId) {
  const editor = newChatEditor();
  const handoffId = crypto.randomUUID();
  const refs = chain.sessions.map(({ orgId, convId }) => ({ orgId, convId }));
  const saved = await loadSettings();
  const settings = {
    ...saved, exportFraming: true, exportInstructions: '',
    images: false, zipFiles: false, omitChainHandoff: true,
  };
  const transcripts = [];
  let chars = 0;
  for (const ref of refs) {
    if (!container.isConnected) throw new Error('The chain picker was closed.');
    const { chat } = await sendToBackground('chainReadChat', { ref });
    const { text } = await conversationToText(chat, settings);
    transcripts.push(text);
    chars += text.length;
    if (chars > 1_000_000) throw new Error('This handoff is too long. Create a chain with fewer source chats.');
  }
  const body = processTranscript(transcripts.join('\n\n'), settings);
  const extra = saved.exportInstructions?.trim();
  const preamble = "Hi Claude, I’m Claudette. I’m passing along earlier conversations so you can continue with that context.";
  const text = [
    `[Claudette Chain Handoff: ${handoffId}]`, preamble, extra, body,
    `[End Claudette Chain Handoff: ${handoffId}]`,
  ].filter(Boolean).join('\n\n');

  if (!container.isConnected || newChatEditor() !== editor) throw new Error('The new chat composer changed.');
  await sendToBackground('chainStartLink', { chainId: chain.id, handoffId, refs, targetOrgId });
  try {
    if (!container.isConnected || newChatEditor() !== editor) throw new Error('The new chat composer changed.');
    const data = new DataTransfer();
    data.setData('text/plain', text);
    editor.focus();
    const event = new ClipboardEvent('paste', {
      clipboardData: data, bubbles: true, cancelable: true, composed: true,
    });
    editor.dispatchEvent(event);
    const normalize = value => value.replace(/\s+/g, ' ').trim();
    const expected = normalize(text);
    for (let attempt = 0; event.defaultPrevented && attempt < 10; attempt++) {
      if (!container.isConnected || location.pathname !== '/new' || !editor.isConnected)
        throw new Error('The new chat composer changed.');
      const draft = normalize(editor.value ?? editor.innerText ?? '');
      const send = newChatSendButton();
      if (draft === expected && send && !send.disabled && send.getAttribute('aria-disabled') !== 'true') {
        send.click();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Claude did not show a complete, sendable handoff. Review or clear the draft before trying again.');
  } catch (err) {
    await sendToBackground('chainCancelLink', { handoffId }).catch(error => {
      console.warn('[chain] cancel failed:', error.message);
    });
    throw err;
  }
}

function showChainNotice(text) {
  document.querySelector('[data-cce="chain-notice"]')?.remove();
  const notice = chainElement('div', text, 'cce-chain-notice');
  notice.dataset.cce = 'chain-notice';
  notice.setAttribute('role', 'status');
  document.body.append(notice);
  setTimeout(() => notice.remove(), 6500);
}

function recordChainVisit(convId) {
  if (!convId) {
    lastChainVisit = { id: null, at: 0 };
    return;
  }
  if (lastChainVisit.id === convId && Date.now() - lastChainVisit.at < 30000) return;
  lastChainVisit = { id: convId, at: Date.now() };
  sendToBackground('chainVisit', { convId }).then(result => {
    if (result.linked && getCurrentChatId() === convId) showChainNotice(`Linked to ${result.linked}.`);
  }).catch(err => {
    if (err.message !== 'Extension context invalidated.') console.warn('[chain] visit failed:', err.message);
  });
}
