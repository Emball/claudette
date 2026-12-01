// Backup and restore run locally in the extension page.
const backupElement = id => document.getElementById(id);
const backupKeys = ['library', 'accountRegistry', 'chainState'];

function backupForm(formId, statusId, progress, action) {
  const form = backupElement(formId);
  const status = backupElement(statusId);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button');
    if (submit.disabled) return;
    submit.disabled = true;
    status.textContent = progress;
    try {
      status.textContent = await action();
      form.reset();
    } catch (err) {
      console.warn('[backup]', err.message);
      status.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
}

backupForm('backup-form', 'backup-status', 'Encrypting backup…', async () => {
  const passphrase = backupElement('backup-passphrase').value;
  if (passphrase.length < 12) throw new Error('Use a passphrase of at least 12 characters.');
  if (passphrase !== backupElement('backup-confirm').value) throw new Error('The passphrases do not match.');
  const state = await withArchiveLock(() => chrome.storage.local.get(backupKeys));
  const blob = await encodeLibraryBackup(snapshotLibraryBackup(state), passphrase);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `claudette-${new Date().toISOString().slice(0, 10)}.claudette-backup`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'Encrypted backup downloaded.';
});

backupForm('restore-form', 'restore-status', 'Opening backup…', async () => {
  const file = backupElement('backup-file').files[0];
  if (!file) throw new Error('Choose a backup file.');
  const archive = await decodeLibraryBackup(file, backupElement('restore-passphrase').value);
  const added = await withArchiveLock(async () => {
    const current = await chrome.storage.local.get(backupKeys);
    const result = mergeLibraryBackup(current, archive);
    await chrome.storage.local.set(result.storage);
    return result.added;
  });
  return `Backup restored. ${added.toLocaleString()} new chat${added === 1 ? '' : 's'} added.`;
});
