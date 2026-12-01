// Saved chains and recently opened library chats. Only the service worker writes this state.
const CHAIN_ACTIONS = {
  chainCatalog,
  chainVisit,
  chainCreate,
  chainReadChat,
  chainStartLink,
  chainCancelLink,
};
const CHAIN_PENDING_MS = 10 * 60 * 1000;
const CHAIN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
let chainWrites = Promise.resolve();

function updateChainState(update) {
  const operation = chainWrites.then(async () => {
    const { chainState = {} } = await chrome.storage.local.get('chainState');
    const state = { chains: {}, recent: {}, pending: {}, ...chainState };
    const result = update(state);
    await chrome.storage.local.set({ chainState: state });
    return result;
  });
  chainWrites = operation.catch(err => console.warn('[chain] state update failed:', err.message));
  return operation;
}

function chatKey({ orgId, convId }) {
  return `${orgId}/${convId}`;
}

function chatReference(orgId, entry, registry) {
  const account = registry[orgId];
  return {
    orgId, convId: entry.uuid, name: entry.name || 'Untitled',
    account: account?.email || account?.orgName || entry.accountLabel || orgId,
    createdAt: entry.created_at || '',
  };
}

async function chainCatalog() {
  const { library = {}, accountRegistry = {}, chainState = {} } =
    await chrome.storage.local.get(['library', 'accountRegistry', 'chainState']);
  const chats = Object.entries(library).flatMap(([orgId, entries]) =>
    Object.values(entries).map(entry => {
      const ref = chatReference(orgId, entry, accountRegistry);
      return { ...ref, openedAt: chainState.recent?.[chatKey(ref)] || 0, updatedAt: entry.updated_at || '' };
    })
  );
  chats.sort((a, b) => b.openedAt - a.openedAt || b.updatedAt.localeCompare(a.updatedAt));
  return { chats, chains: Object.values(chainState.chains || {}) };
}

function readChainChat(library, ref) {
  if (!ref || !CHAIN_ID.test(ref.orgId) || !CHAIN_ID.test(ref.convId)) throw new Error('Invalid chat reference');
  const entry = library[ref.orgId]?.[ref.convId];
  if (!entry?.messages_z) throw new Error('A selected chat is missing from the library. Sync its account and try again.');
  return entry;
}

async function chainReadChat({ ref }) {
  const { library = {} } = await chrome.storage.local.get('library');
  const entry = readChainChat(library, ref);
  const { value: messages, size } = await decompressSized(entry.messages_z, 24 * 1024 * 1024);
  if (!Array.isArray(messages)) throw new Error('The selected chat archive is invalid.');
  return { chat: {
    uuid: entry.uuid, name: entry.name, created_at: entry.created_at, updated_at: entry.updated_at,
    current_leaf_message_uuid: entry.current_leaf_message_uuid, chat_messages: messages,
  } };
}

async function chainCreate({ name, project, refs }) {
  name = typeof name === 'string' ? name.trim().slice(0, 100) : '';
  project = typeof project === 'string' ? project.trim().slice(0, 100) : '';
  if (!name || !Array.isArray(refs) || refs.length < 1) throw new Error('Enter a chain name and select at least one chat.');
  const { library = {}, accountRegistry = {} } = await chrome.storage.local.get(['library', 'accountRegistry']);
  const sessions = [...new Map(refs.map(ref => {
    const session = chatReference(ref.orgId, readChainChat(library, ref), accountRegistry);
    return [chatKey(session), session];
  })).values()];
  const chain = { id: crypto.randomUUID(), name, project, sessions };
  await updateChainState(state => { state.chains[chain.id] = chain; });
  return { chain };
}

async function chainStartLink({ chainId, handoffId, refs, targetOrgId }, sender) {
  const url = new URL(sender.url);
  if (sender.tab?.id == null || url.pathname !== '/new' || !CHAIN_ID.test(handoffId) || !Array.isArray(refs))
    throw new Error('Open a new chat to link this chain.');
  const orgId = await detectOrgId();
  if (orgId !== targetOrgId) throw new Error('The active Claude account changed. Reopen the chain picker.');
  await updateChainState(state => {
    const chain = state.chains[chainId];
    if (!chain || refs.length !== chain.sessions.length || refs.some((ref, i) => chatKey(ref) !== chatKey(chain.sessions[i])))
      throw new Error('This chain has changed. Open it again and prepare a new handoff.');
    for (const [tabId, pending] of Object.entries(state.pending)) {
      if (Date.now() - pending.startedAt > CHAIN_PENDING_MS) delete state.pending[tabId];
    }
    if (Object.values(state.pending).some(item => item.chainId === chainId))
      throw new Error('This chain already has a pending handoff.');
    state.pending[sender.tab.id] = { chainId, handoffId, orgId, startedAt: Date.now() };
  });
  return {};
}

async function chainCancelLink({ handoffId }, sender) {
  await updateChainState(state => {
    const tabId = sender.tab?.id;
    if (state.pending[tabId]?.handoffId === handoffId) delete state.pending[tabId];
  });
  return {};
}

function handoffMessage(message, handoffId) {
  const open = `[Claudette Chain Handoff: ${handoffId}]`;
  const close = `[End Claudette Chain Handoff: ${handoffId}]`;
  const hasMarker = value => typeof value === 'string' &&
    value.trimStart().startsWith(open) && value.includes(close);
  const blocks = Array.isArray(message.content) ? message.content : [];
  const content = blocks.map(block => block.text || block.body || block.content ||
    block.document?.text || block.document?.content || '').join('\n');
  return hasMarker(message.text) || hasMarker(message.content) || hasMarker(content) ||
    [...(message.attachments || []), ...(message.files || [])].some(file =>
      hasMarker(file.extracted_content || file.text || file.content));
}

async function chainVisit({ convId }, sender) {
  if (sender.tab?.id == null || !CHAIN_ID.test(convId) ||
      new URL(sender.url).pathname !== `/chat/${convId}`) return {};

  const { orgId, email, orgName } = await detectOrgAndAccount();
  const ref = { orgId, convId };
  const pending = await updateChainState(state => {
    state.recent[chatKey(ref)] = Date.now();
    const recent = Object.entries(state.recent).sort((a, b) => b[1] - a[1]).slice(0, 250);
    state.recent = Object.fromEntries(recent);
    const item = state.pending[sender.tab.id];
    if (item?.orgId === orgId && Date.now() - item.startedAt <= CHAIN_PENDING_MS) return item;
  });
  if (!pending) return {};

  // The chat URL can become visible before the initial message is available through the read API.
  for (const wait of [0, 600, 1500, 3000, 5000]) {
    if (wait) await delay(wait);
    try {
      const data = await fetchConversation(orgId, convId);
      const messages = data.chat_messages || data.messages || [];
      const firstHuman = messages.filter(message => message.sender === 'human')
        .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''))[0];
      if (!firstHuman || !handoffMessage(firstHuman, pending.handoffId)) continue;

      const entry = await makeLibraryEntry(convId, data);
      entry.needsRefresh = true;
      entry.accountLabel = email || orgName || orgId;
      await mergeLibraryEntries(orgId, { [convId]: entry });
      const session = chatReference(orgId, entry, {});
      return await updateChainState(state => {
        const current = state.pending[sender.tab.id];
        if (current?.handoffId !== pending.handoffId) return {};
        const chain = state.chains[pending.chainId];
        if (!chain) throw new Error('The saved chain is missing.');
        if (!chain.sessions.some(saved => chatKey(saved) === chatKey(session))) chain.sessions.push(session);
        delete state.pending[sender.tab.id];
        return { linked: chain.name };
      });
    } catch (err) {
      console.warn('[chain] could not verify handoff:', err.message);
    }
  }
  return {};
}
