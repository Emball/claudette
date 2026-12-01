// The library, account registry and chain catalog share this write lock across extension contexts.
function withArchiveLock(task) {
  return navigator.locks.request('claudette-library', task);
}

function libraryProjectNames(state) {
  const names = [...(state.projects || [])];
  for (const chain of Object.values(state.chains || {})) {
    if (chain.project) names.push(chain.project);
  }
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

function archiveChatKey({ orgId, convId, uuid }) {
  return `${orgId}/${convId || uuid}`;
}

function trimmedLibraryName(value) {
  return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}
