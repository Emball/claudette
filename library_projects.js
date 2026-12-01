// Project organization and review of locally detected legacy chains.
const projectFilterEl = document.getElementById('library-project');
const projectForm = document.getElementById('create-project');
const projectStatus = document.getElementById('project-status');
const chainList = document.getElementById('project-chains');
const legacyList = document.getElementById('legacy-chains');
let projectState = {};
let projectArchive = [];
let projectNames = [];
let projectChainChats = new Set();
let legacyChainSignature = '';
let legacySuggestions = [];

function projectElement(tag, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function projectChatLink(chat) {
  const link = projectElement('a', chat.title || chat.name);
  link.href = `library_chat.html?${new URLSearchParams({ account: chat.orgId, chat: chat.convId || chat.uuid })}`;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

function projectChoices(label, current, emptyLabel) {
  const select = projectElement('select');
  select.setAttribute('aria-label', label);
  select.add(new Option(emptyLabel, ''));
  for (const name of projectNames) select.add(new Option(name, name));
  if (projectNames.includes(current)) select.value = current;
  return select;
}

async function projectAction(action, data) {
  const response = await chrome.runtime.sendMessage({ action, ...data });
  if (!response?.success) throw new Error(response?.error || 'Could not update the library.');
  return response;
}

async function reloadProjects(preferred = projectFilterEl.value) {
  const { chainState = {} } = await chrome.storage.local.get('chainState');
  loadProjects(chainState, projectArchive, preferred);
  runSearch();
}

async function submitProjectAction(control, message, task) {
  control.disabled = true;
  projectStatus.textContent = '';
  try {
    await task();
    projectStatus.textContent = message;
  } catch (error) {
    console.error('[projects] update failed:', error.message);
    projectStatus.textContent = error.message;
    control.disabled = false;
    return false;
  }
  control.disabled = false;
  return true;
}

function chainMembersList(sessions) {
  const list = projectElement('ol');
  for (const session of sessions) {
    const item = projectElement('li');
    item.append(projectChatLink(session), projectElement('small', session.account || ''));
    list.append(item);
  }
  return list;
}

function renderProjectChains() {
  chainList.replaceChildren();
  projectChainChats = new Set();
  const choice = projectFilterEl.value;
  const visible = Object.values(projectState.chains || {}).filter(chain => !choice || chain.project === choice);
  document.getElementById('project-chains-panel').hidden = !visible.length;
  document.getElementById('project-chains-heading').textContent = `Saved chains (${visible.length})`;
  for (const chain of visible) {
    for (const session of chain.sessions) projectChainChats.add(archiveChatKey(session));
    const card = projectElement('details');
    card.append(projectElement('summary', `${chain.name} · ${libraryLength(chain.sessions.length, 'chat')}`));
    card.append(chainMembersList(chain.sessions));
    const move = projectChoices(`Project for chain ${chain.name}`, chain.project, 'No project');
    move.addEventListener('change', async () => {
      const project = move.value;
      const saved = await submitProjectAction(move, 'Chain updated.', async () => {
        await projectAction('libraryMoveChain', { chainId: chain.id, project });
        await reloadProjects(project || choice);
      });
      if (!saved) move.value = chain.project;
    });
    card.append(move);
    chainList.append(card);
  }
}

function renderLegacySuggestions(candidates) {
  legacyList.replaceChildren();
  document.getElementById('legacy-heading').textContent = `Detected chains (${candidates.length})`;
  if (!candidates.length) {
    legacyList.append(projectElement('p', 'No unconfirmed matches found in archived pastes.'));
    return;
  }
  for (const chats of candidates) {
    const card = projectElement('div');
    card.className = 'project-card';
    const name = projectElement('input');
    name.type = 'text';
    name.maxLength = 100;
    name.value = trimmedLibraryName(chats[0].title) || 'Untitled';
    name.setAttribute('aria-label', 'Project name for detected chain');
    const confirm = projectElement('button', 'Confirm chain');
    confirm.type = 'button';
    confirm.addEventListener('click', () => submitProjectAction(confirm, 'Detected chain confirmed.', async () => {
      const refs = chats.map(chat => ({ orgId: chat.orgId, convId: chat.uuid }));
      const { chain } = await projectAction('libraryConfirmLegacyChain', { refs, project: name.value });
      await reloadProjects(chain.project);
    }));
    card.append(chainMembersList(chats), name, confirm);
    legacyList.append(card);
  }
}

function loadProjects(state, chats, preferred = projectFilterEl.value) {
  const chains = Object.values(state.chains || {});
  const signature = JSON.stringify(chains.map(chain => chain.sessions.map(archiveChatKey)));
  if (chats !== projectArchive || signature !== legacyChainSignature) {
    legacySuggestions = legacyPriorChats(chats, chains);
    legacyChainSignature = signature;
    projectArchive = chats;
  }
  projectState = state;
  projectNames = libraryProjectNames(state);
  const previous = projectFilterEl.value;
  projectFilterEl.replaceChildren(new Option('All chats', ''));
  for (const name of projectNames) projectFilterEl.add(new Option(name, name));
  projectFilterEl.value = projectNames.includes(preferred) ? preferred : '';
  renderProjectChains();
  if (projectFilterEl.value && projectFilterEl.value !== previous)
    document.getElementById('project-chains-panel').open = true;
  renderLegacySuggestions(legacySuggestions);
}

function chatVisibleInProject(chat, searching) {
  const project = projectFilterEl.value;
  if (!project) return true;
  const key = archiveChatKey(chat);
  if (projectChainChats.has(key)) return searching;
  return projectState.projectChats?.[key] === project;
}

function appendChatProjectControl(box, chat) {
  if (!projectNames.length) return;
  const ref = { orgId: chat.orgId, convId: chat.uuid };
  const previous = projectState.projectChats?.[archiveChatKey(ref)] || '';
  const control = projectChoices(`Project for ${chat.title}`, previous, 'File in project…');
  control.className = 'chat-project';
  control.addEventListener('change', async () => {
    const project = control.value;
    const saved = await submitProjectAction(control, 'Chat project updated.', async () => {
      await projectAction('libraryFileChat', { ref, project });
      await reloadProjects();
    });
    if (!saved) control.value = previous;
  });
  box.append(control);
}

projectFilterEl.addEventListener('change', () => {
  renderProjectChains();
  if (projectFilterEl.value) document.getElementById('project-chains-panel').open = true;
  runSearch();
});
projectForm.addEventListener('submit', async event => {
  event.preventDefault();
  const input = document.getElementById('project-name');
  const button = document.getElementById('project-create');
  await submitProjectAction(button, 'Project ready. Use a chat’s project menu to add it.', async () => {
    await projectAction('libraryCreateProject', { name: input.value });
    input.value = '';
    await reloadProjects('');
  });
});
