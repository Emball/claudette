// Versioned, authenticated backups. The file contains public format parameters and encrypted archive data.
const BACKUP_MAGIC = new TextEncoder().encode('CLAUDETTE-LIBRARY-V1\n');
const BACKUP_SALT_BYTES = 16;
const BACKUP_IV_BYTES = 12;
const BACKUP_HEADER_BYTES = BACKUP_MAGIC.length + BACKUP_SALT_BYTES + BACKUP_IV_BYTES;
const BACKUP_KDF_ROUNDS = 600_000;
const BACKUP_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function backupKey(passphrase, salt, usage) {
  const password = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: BACKUP_KDF_ROUNDS },
    password, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

async function encodeLibraryBackup(archive, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(BACKUP_SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(BACKUP_IV_BYTES));
  const header = new Uint8Array(BACKUP_HEADER_BYTES);
  header.set(BACKUP_MAGIC);
  header.set(salt, BACKUP_MAGIC.length);
  header.set(iv, BACKUP_MAGIC.length + salt.length);
  const key = await backupKey(passphrase, salt, 'encrypt');
  const compressed = new Blob([JSON.stringify(archive)]).stream().pipeThrough(new CompressionStream('gzip'));
  const plain = await new Response(compressed).arrayBuffer();
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: header }, key, plain);
  return new Blob([header, ciphertext], { type: 'application/octet-stream' });
}

async function decodeLibraryBackup(file, passphrase) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length <= BACKUP_HEADER_BYTES + 16 || !BACKUP_MAGIC.every((byte, i) => bytes[i] === byte))
    throw new Error('This file is not a supported Claudette backup.');
  const header = bytes.subarray(0, BACKUP_HEADER_BYTES);
  const saltEnd = BACKUP_MAGIC.length + BACKUP_SALT_BYTES;
  const salt = header.subarray(BACKUP_MAGIC.length, saltEnd);
  const iv = header.subarray(saltEnd);
  const key = await backupKey(passphrase, salt, 'decrypt');
  let plain;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: header }, key, bytes.subarray(BACKUP_HEADER_BYTES));
  } catch {
    throw new Error('The passphrase did not unlock this backup, or the file was damaged.');
  }
  const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'));
  const archive = await new Response(stream).json();
  validateLibraryBackup(archive);
  return archive;
}

function backupRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function backupChatKey(key) {
  const [orgId, convId, extra] = key.split('/');
  return extra === undefined && BACKUP_ID.test(orgId || '') && BACKUP_ID.test(convId || '');
}

function validateLibraryBackup(archive) {
  if (!backupRecord(archive) || archive.version !== 1 || !backupRecord(archive.library) ||
      !backupRecord(archive.accountRegistry) || !backupRecord(archive.chainState))
    throw new Error('The backup does not contain a valid library.');
  for (const [orgId, chats] of Object.entries(archive.library)) {
    if (!BACKUP_ID.test(orgId) || !backupRecord(chats)) throw new Error('Invalid account archive.');
    for (const [convId, chat] of Object.entries(chats)) {
      if (!BACKUP_ID.test(convId) || !backupRecord(chat) || chat.uuid !== convId ||
          typeof chat.messages_z !== 'string' || (chat.name != null && typeof chat.name !== 'string') ||
          [chat.updated_at, chat.created_at].some(date => date != null && typeof date !== 'string'))
        throw new Error('Invalid chat archive.');
    }
  }
  for (const [orgId, account] of Object.entries(archive.accountRegistry)) {
    if (!BACKUP_ID.test(orgId) || !backupRecord(account) ||
        [account.email, account.orgName].some(value => value != null && typeof value !== 'string'))
      throw new Error('Invalid account details.');
  }
  const { chains, projects, projectChats } = archive.chainState;
  const name = value => typeof value === 'string' && value.length <= 100;
  if (!backupRecord(chains) || !Array.isArray(projects) || !projects.every(name) ||
      !backupRecord(projectChats) || !Object.entries(projectChats).every(([key, value]) => backupChatKey(key) && name(value)))
    throw new Error('Invalid project data.');
  for (const [id, chain] of Object.entries(chains)) {
    if (!BACKUP_ID.test(id) || !backupRecord(chain) || chain.id !== id ||
        !name(chain.name) || !name(chain.project) || !Array.isArray(chain.sessions) ||
        !chain.sessions.every(ref => backupRecord(ref) && BACKUP_ID.test(ref.orgId) && BACKUP_ID.test(ref.convId) &&
          [ref.name, ref.account, ref.createdAt].every(value => typeof value === 'string')))
      throw new Error('Invalid saved chain.');
  }
}

function snapshotLibraryBackup(state) {
  const { library = {}, accountRegistry = {}, chainState = {} } = state;
  const { chains = {}, projects = [], projectChats = {} } = chainState;
  return { version: 1, library, accountRegistry, chainState: { chains, projects, projectChats } };
}

function mergeLibraryBackup(current, backup) {
  const { library = {}, accountRegistry = {}, chainState = {} } = current;
  let added = 0;
  for (const [orgId, entries] of Object.entries(backup.library)) {
    const target = library[orgId] ??= {};
    for (const [convId, entry] of Object.entries(entries)) {
      if (!target[convId]) added++;
      if (!target[convId] || (entry.updated_at || '') > (target[convId].updated_at || '')) target[convId] = entry;
    }
  }
  const restored = backup.chainState;
  return {
    added,
    storage: {
      library,
      accountRegistry: { ...backup.accountRegistry, ...accountRegistry },
      chainState: {
        ...chainState,
        chains: { ...restored.chains, ...chainState.chains },
        projects: [...new Set([...(chainState.projects || []), ...restored.projects])],
        projectChats: { ...restored.projectChats, ...chainState.projectChats },
      },
    },
  };
}
