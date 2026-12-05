// Imported relationship lists belong to the extension origin. Never send these to a content script.
import { accountsFrom, checkFileSize } from './files.mjs';

export async function parseArchives(files) {
  const total = files.reduce((bytes, file) => bytes + file.size, 0);
  checkFileSize(total, 'archive');
  const groups = new Map();
  for (const file of files) {
    const match = file.name.match(/^(following|follower)(?:-part(\d+))?\.js$/i);
    if (!match) throw Error('Choose follower.js, following.js, or their numbered parts.');
    const kind = match[1].toLowerCase();
    const part = Number(match[2] || 0);
    const text = (await file.text()).trim();
    const prefix = text.match(/^window\.YTD\.(following|follower)\.part(\d+)\s*=\s*/);
    if (!prefix || prefix[1] !== kind || Number(prefix[2]) !== part)
      throw Error('Unexpected archive header in ' + file.name);
    const items = JSON.parse(text.slice(prefix[0].length).replace(/;\s*$/, ''));
    if (!Array.isArray(items)) throw Error('Expected an ID list in ' + file.name);
    if (!groups.has(kind)) groups.set(kind, { kind, ids: new Set(), files: [], parts: new Set() });
    const group = groups.get(kind);
    if (group.parts.has(part)) throw Error('Duplicate archive part.');
    group.parts.add(part);
    group.files.push(file.name);
    for (const item of items) {
      const id = item?.[kind]?.accountId;
      if (typeof id !== 'string' || !/^\d{1,20}$/.test(id))
        throw Error('Invalid account ID in ' + file.name);
      group.ids.add(id);
      if (kind === 'following' && group.ids.size > 100000)
        throw Error('A following archive can contain up to 100,000 accounts.');
    }
  }
  return [...groups.values()].map(({ kind, ids, files, parts }) => {
    for (let part = 0; part < parts.size; part++) {
      if (!parts.has(part))
        throw Error('Choose all parts of ' + kind + ' together, starting at part 0.');
    }
    return { kind, ids, files, importedAt: new Date().toISOString() };
  });
}

export async function archiveStore(owner, entries = []) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('following-review-private-archives', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('lists');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('lists', entries.length ? 'readwrite' : 'readonly');
      const store = tx.objectStore('lists'),
        refs = {};
      for (const entry of entries) store.put(entry, [owner, entry.kind]);
      for (const kind of ['following', 'follower']) {
        const req = store.get([owner, kind]);
        req.onsuccess = () => {
          if (req.result) refs[kind] = req.result;
        };
      }
      tx.oncomplete = () => resolve(refs);
      tx.onabort = () => reject(tx.error || Error('Archive storage transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

export function applyArchives(source, refs, useFollowing) {
  let accounts = source;
  if (useFollowing && refs.following) {
    const byId = new Map(source.map((row) => [row.accountId, row]));
    accounts = Array.from(refs.following.ids, (accountId, i) => {
      const row = byId.get(accountId) || accountsFrom([{ accountId }])[0];
      return { ...row, position: i + 1 };
    });
  }
  if (!refs.follower) return accounts;
  return accounts.map((row) =>
    !row.knownFollower && refs.follower.ids.has(row.accountId)
      ? { ...row, knownFollower: true, followerStatus: 'Follower in X archive' }
      : row,
  );
}
