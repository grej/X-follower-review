import { emptyPreferences, validatePreferences, rank } from './preferences.mjs';
import { accountsFrom, scanRecords, rankedCSV, saveFile, checkFileSize } from './files.mjs';

import { parseArchives, archiveStore, applyArchives } from './archives.mjs';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const owner = (params.get('owner') || '').toLowerCase();
const tab = params.get('tab');
const live = tab !== null && /^\d+$/.test(tab);
const key = 'preferences:' + owner;
const decisionPrefix = 'decision:' + owner + ':';
const overrides = new Map();
const checkPrefix = 'follower-check:' + owner + ':';
const followerChecks = new Map();
const pageSize = 25;
let preferences = emptyPreferences(),
  accounts = [],
  ranked = [],
  page = 0;
let sourceAccounts = [],
  rawById = new Map(),
  references = {};
const archiveUpdates = new BroadcastChannel('following-review-archives');
let editOriginal = null,
  pendingImport = null,
  importBase,
  generation = 0;
const notice = (msg) => {
  $('status').textContent = msg;
};
function make(tag, text, parent, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}
function act(text, parent, fn) {
  const button = make('button', text, parent);
  button.type = 'button';
  button.onclick = fn;
  return button;
}
function rerank() {
  ranked = rank(accounts, preferences, overrides, followerChecks);
  const counts = { Review: 0, 'Check follower': 0, Keep: 0, Unranked: 0 };
  for (const item of ranked) counts[item.group]++;
  $('counts').textContent =
    ranked.length.toLocaleString() +
    ' accounts · ' +
    counts.Review +
    ' to review · ' +
    counts['Check follower'] +
    ' to check · ' +
    counts.Keep +
    ' keep · ' +
    counts.Unranked +
    ' unranked';
  $('export').disabled = !ranked.length;
  renderPage();
}
function renderPage() {
  const group = $('group').value,
    query = $('search').value.toLowerCase().trim();
  const visible = ranked.filter(
    (item) =>
      (!group || item.group === group) &&
      (!query ||
        [item.row.handle, '@' + item.row.handle, item.row.displayName, item.row.bio].some((s) =>
          s.toLowerCase().includes(query),
        )),
  );
  const pages = Math.ceil(visible.length / pageSize);
  page = Math.max(0, Math.min(page, pages - 1));
  const list = $('list');
  list.replaceChildren();
  if (!visible.length)
    make(
      'p',
      accounts.length
        ? 'No accounts match this view.'
        : 'Open a scanner export or refresh a captured Following list to preview your rules.',
      list,
      'empty',
    );
  for (const item of visible.slice(page * pageSize, (page + 1) * pageSize)) {
    const row = item.row;
    const card = make('article', '', list, 'card');
    card.dataset.group = item.group;
    const head = make('div', '', card, 'cardhead');
    const link = make('a', row.handle ? '@' + row.handle : 'Account ' + row.accountId, head);
    // A decision follows the ID even if a handle changes or a file contains a stale handle.
    link.href = 'https://x.com/i/user/' + row.accountId;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (row.displayName) make('span', row.displayName, head);
    make('span', item.rank ? 'Review #' + item.rank : item.group, head, 'tag');
    const label = make('label', 'My decision ', head, 'decision');
    const select = make('select', '', label);
    select.setAttribute('aria-label', 'Decision for ' + (row.handle || row.accountId));
    for (const [value, name] of [
      ['', 'Use rules'],
      ['keep', 'Keep'],
      ['review', 'Review'],
    ]) {
      make('option', name, select).value = value;
    }
    select.value = overrides.get(row.accountId) || '';
    select.onchange = async () => {
      select.disabled = true;
      const value = select.value;
      try {
        if (value) await chrome.storage.local.set({ [decisionPrefix + row.accountId]: value });
        else await chrome.storage.local.remove(decisionPrefix + row.accountId);
        if (value) overrides.set(row.accountId, value);
        else overrides.delete(row.accountId);
        rerank();
      } catch (err) {
        select.value = overrides.get(row.accountId) || '';
        select.disabled = false;
        notice(err.message);
      }
    };
    const relationship = item.checkedAt
      ? 'You checked on ' + item.checkedAt.slice(0, 10) + ' · did not follow you'
      : row.followerStatus;
    make(
      'div',
      'Source #' + row.position.toLocaleString() + ' · Follower status: ' + relationship,
      card,
      'meta',
    );
    if (item.group === 'Check follower' || item.checkedAt) {
      const checkLabel = make('label', '', card, 'check');
      const check = make('input', '', checkLabel);
      check.type = 'checkbox';
      check.checked = Boolean(item.checkedAt);
      checkLabel.append('I checked on X: this account does not follow me');
      check.onchange = async () => {
        check.disabled = true;
        try {
          if (check.checked)
            await chrome.storage.local.set({
              [checkPrefix + row.accountId]: new Date().toISOString(),
            });
          else await chrome.storage.local.remove(checkPrefix + row.accountId);
        } catch (err) {
          check.checked = Boolean(item.checkedAt);
          check.disabled = false;
          notice(err.message);
        }
      };
    }
    if (row.bio) make('p', row.bio, card, 'bio');
    if (item.reasons.length) {
      const reasons = make('ul', '', card, 'evidence');
      for (const reason of item.reasons) make('li', reason, reasons);
    }
  }
  $('page').textContent = pages ? 'Page ' + (page + 1) + ' of ' + pages : '0 results';
  $('prev').disabled = page === 0;
  $('next').disabled = page >= pages - 1;
}
function showPreferences() {
  $('keepFollowers').checked = preferences.keepFollowers;
  $('checkUnknown').checked = preferences.checkUnknown;
  const list = $('rules');
  list.replaceChildren();
  if (!preferences.rules.length) make('p', 'No topic rules yet.', list, 'hint');
  for (const rule of preferences.rules) {
    const line = make('div', '', list, 'rule');
    make('b', rule.label, line);
    make(
      'span',
      rule.action === 'keep' ? 'Keep · ' : 'Review +' + rule.weight + ' · ',
      line,
      'meta',
    );
    act('Edit', line, () => editRule(rule));
    act('Remove', line, async () => {
      try {
        await update((p) => {
          p.rules.splice(locate(p, rule), 1);
        });
        if (editOriginal?.label === rule.label) closeEditor();
      } catch (err) {
        notice(err.message);
      }
    });
  }
}
function locate(p, original) {
  const i = p.rules.findIndex((r) => r.label === original.label);
  if (i < 0 || JSON.stringify(p.rules[i]) !== JSON.stringify(original))
    throw Error('This rule changed in another tab. Reopen it before editing.');
  return i;
}
async function update(mutate) {
  // A lock and a fresh read preserve unrelated changes made in another review tab.
  await navigator.locks.request(key, async () => {
    const data = await chrome.storage.local.get(key);
    const p = validatePreferences(data[key] || emptyPreferences());
    mutate(p);
    const next = validatePreferences(p);
    await chrome.storage.local.set({ [key]: next });
    preferences = next;
  });
  showPreferences();
  rerank();
}
function editRule(rule = null) {
  editOriginal = rule;
  $('editorTitle').textContent = rule ? 'Edit rule' : 'New rule';
  $('action').value = rule?.action || 'keep';
  $('label').value = rule?.label || '';
  for (const k of ['any', 'all', 'except']) $(k).value = (rule?.[k] || []).join('\n');
  $('conditions').open = Boolean(rule?.all.length || rule?.except.length);
  $('weight').value = rule?.weight || 1;
  $('weightLabel').hidden = $('action').value !== 'review';
  $('ruleError').textContent = '';
  $('ruleForm').hidden = false;
  $('label').focus();
}
function closeEditor() {
  $('ruleForm').hidden = true;
  editOriginal = null;
}
$('action').onchange = () => {
  $('weightLabel').hidden = $('action').value !== 'review';
};
$('newRule').onclick = () => editRule();
$('cancel').onclick = closeEditor;
$('ruleForm').onsubmit = async (event) => {
  event.preventDefault();
  const phrases = (id) =>
    $(id)
      .value.split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  const rule = {
    label: $('label').value,
    action: $('action').value,
    weight: Number($('weight').value),
    any: phrases('any'),
    all: phrases('all'),
    except: phrases('except'),
  };
  try {
    await update((p) => {
      if (editOriginal) p.rules[locate(p, editOriginal)] = rule;
      else p.rules.push(rule);
    });
    closeEditor();
  } catch (err) {
    $('ruleError').textContent = err.message;
  }
};
for (const id of ['keepFollowers', 'checkUnknown'])
  $(id).onchange = async () => {
    const value = $(id).checked;
    try {
      await update((p) => {
        p[id] = value;
      });
    } catch (err) {
      showPreferences();
      notice(err.message);
    }
  };
$('group').onchange = $('search').oninput = () => {
  page = 0;
  renderPage();
};
$('prev').onclick = () => {
  page--;
  renderPage();
};
$('next').onclick = () => {
  page++;
  renderPage();
};
$('export').onclick = () =>
  saveFile(owner + '-review.csv', rankedCSV(ranked), 'text/csv;charset=utf-8');
$('exportPrefs').onclick = () =>
  saveFile(
    'following-review-rules.json',
    JSON.stringify(preferences, null, 2) + '\n',
    'application/json',
  );
$('importPrefs').onclick = () => $('prefsFile').click();
$('prefsFile').onchange = async () => {
  const file = $('prefsFile').files[0];
  if (!file) return;
  $('confirmImport').hidden = true;
  pendingImport = null;
  try {
    checkFileSize(file.size, 'rules');
    const candidate = validatePreferences(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
    const preview = rank(accounts, candidate, overrides, followerChecks);
    const totals = Object.create(null);
    for (const { group } of preview) totals[group] = (totals[group] || 0) + 1;
    $('importSummary').textContent =
      'Replace the rules for @' +
      owner +
      ' with ' +
      candidate.rules.length +
      ' imported rules? With this data: ' +
      (totals.Review || 0) +
      ' review, ' +
      (totals['Check follower'] || 0) +
      ' check follower, ' +
      (totals.Keep || 0) +
      ' keep. Rules: ' +
      (candidate.rules.map((r) => r.label).join(', ') || 'none') +
      '.';
    pendingImport = candidate;
    importBase = JSON.stringify(preferences);
    $('confirmImport').hidden = false;
  } catch (err) {
    notice('Could not import rules. ' + err.message);
  }
  $('prefsFile').value = '';
};
$('cancelImport').onclick = () => {
  pendingImport = null;
  $('confirmImport').hidden = true;
};
$('applyImport').onclick = async () => {
  if (!pendingImport) return;
  const candidate = pendingImport;
  try {
    await update((p) => {
      if (JSON.stringify(p) !== importBase)
        throw Error('Your preferences changed. Select the rules file again to preview it.');
      Object.assign(p, candidate);
    });
    $('cancelImport').click();
    closeEditor();
    notice('Imported rules saved for @' + owner + '.');
  } catch (err) {
    notice(err.message);
  }
};
function refreshArchiveView() {
  const useFollowing = Boolean(references.following && $('archiveScope').checked);
  accounts = applyArchives(sourceAccounts, references, useFollowing);
  $('archiveScopeLabel').hidden = !references.following;
  const summary = [];
  if (references.following) {
    const matched = sourceAccounts.filter((row) =>
      references.following.ids.has(row.accountId),
    ).length;
    summary.push(
      matched + ' of ' + references.following.ids.size + ' archive following IDs in this source',
    );
  }
  if (references.follower) summary.push(references.follower.ids.size + ' archive follower IDs');
  $('archiveSummary').textContent = summary.join(' · ');
  $('positionHint').textContent = useFollowing
    ? 'Source position follows your archive’s ID order.'
    : 'Source position counts records from 1 in the selected file or scan snapshot.';
  $('saveSnapshot').disabled = !accounts.length;
  page = 0;
  rerank();
}
function setAccounts(raw, description) {
  sourceAccounts = accountsFrom(raw);
  rawById = new Map(raw.map((row) => [row.accountId, row]));
  refreshArchiveView();
  notice(description);
}
$('archiveScope').onchange = refreshArchiveView;
$('importArchive').onclick = () => $('archiveFiles').click();
$('archiveFiles').onchange = async () => {
  const files = [...$('archiveFiles').files];
  if (!files.length) return;
  $('importArchive').disabled = true;
  try {
    const entries = await parseArchives(files);
    references = await archiveStore(owner, entries);
    if (entries.some((entry) => entry.kind === 'following')) $('archiveScope').checked = true;
    refreshArchiveView();
    archiveUpdates.postMessage(owner);
    notice('Archive saved in the extension for @' + owner + '.');
  } catch (err) {
    notice('Could not import archive. ' + err.message);
  } finally {
    $('archiveFiles').value = '';
    $('importArchive').disabled = false;
  }
};
archiveUpdates.onmessage = async (event) => {
  if (event.data !== owner) return;
  try {
    references = await archiveStore(owner);
    refreshArchiveView();
  } catch (err) {
    notice('Could not reload archive. ' + err.message);
  }
};
$('saveSnapshot').onclick = () => {
  const exportedAt = new Date().toISOString();
  const records = accounts.map((row) => {
    const raw = rawById.get(row.accountId) || {};
    const record = {
      accountId: row.accountId,
      handle: row.handle,
      displayName: row.displayName,
      bio: row.bio,
      firstSeen: row.firstSeen,
      profileUrl: row.profileUrl,
      followerStatus: row.followerStatus,
    };
    for (const field of [
      'avatarUrl',
      'bioLinks',
      'badges',
      'lastSeen',
      'mutualLastSeen',
      'seenThisScan',
    ]) {
      if (Object.hasOwn(raw, field)) record[field] = raw[field];
    }
    return { ...record, source: row.handle ? 'Following page' : 'X archive ID only' };
  });
  const data = {
    listOwner: owner,
    exportedAt,
    scope: $('archiveScope').checked ? 'reference' : 'source',
    referenceFiles: Object.values(references).map(({ kind, files, importedAt, ids }) => ({
      kind,
      files,
      importedAt,
      count: ids.size,
    })),
    accounts: records,
  };
  saveFile(
    owner + '-following-' + exportedAt.replace(/[:.]/g, '-') + '.json',
    JSON.stringify(data, null, 2),
    'application/json',
  );
};
$('openFile').onclick = () => $('scanFile').click();
$('scanFile').onchange = async () => {
  const file = $('scanFile').files[0];
  if (!file) return;
  const request = ++generation;
  try {
    checkFileSize(file.size, 'scan');
    const data = scanRecords(await file.text(), file.name, owner);
    if (request === generation)
      setAccounts(
        data,
        'Opened ' + file.name + ' for @' + owner + '. Source positions follow this file.',
      );
  } catch (err) {
    if (request === generation) notice('Could not open scan. ' + err.message);
  }
  $('scanFile').value = '';
};
async function refresh() {
  const request = ++generation;
  notice('Reading captured accounts from @' + owner + '…');
  try {
    const reply = await chrome.tabs.sendMessage(
      Number(tab),
      { type: 'following-snapshot', owner },
      { frameId: 0 },
    );
    if (request !== generation) return;
    if (reply?.error || reply?.data?.listOwner !== owner)
      throw Error(reply?.error || 'No matching scan.');
    setAccounts(
      reply.data.accounts,
      'Loaded the scanner’s selected scope for @' +
        owner +
        '. Source positions follow first observation time, with ties ordered by account ID.',
    );
  } catch (err) {
    if (request === generation)
      notice(
        'Could not refresh the Following tab. Reopen the scanner on @' +
          owner +
          '’s list or open a scan file. ' +
          err.message,
      );
  }
}
$('refresh').onclick = refresh;
$('chooseOwner').onsubmit = (e) => {
  e.preventDefault();
  const name = $('ownerInput').value.trim().replace(/^@/, '').toLowerCase();
  if (/^\w{1,15}$/.test(name)) location.search = new URLSearchParams({ owner: name });
};
async function start() {
  if (!/^\w{1,15}$/.test(owner)) {
    $('chooseOwner').hidden = false;
    return;
  }
  $('ownerName').textContent = '@' + owner;
  // Subscribe before the read so subsequently written settings stay visible across tabs.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let redraw = false;
    if (Object.hasOwn(changes, key)) {
      preferences = validatePreferences(changes[key].newValue || emptyPreferences());
      showPreferences();
      redraw = true;
    }
    for (const [k, change] of Object.entries(changes)) {
      if (k.startsWith(checkPrefix)) {
        if (change.newValue) followerChecks.set(k.slice(checkPrefix.length), change.newValue);
        else followerChecks.delete(k.slice(checkPrefix.length));
        redraw = true;
        continue;
      }
      if (!k.startsWith(decisionPrefix)) continue;
      const id = k.slice(decisionPrefix.length);
      if (change.newValue) overrides.set(id, change.newValue);
      else overrides.delete(id);
      redraw = true;
    }
    if (redraw) rerank();
  });
  const stored = await chrome.storage.local.get(null);
  preferences = validatePreferences(stored[key] || emptyPreferences());
  for (const [k, value] of Object.entries(stored)) {
    if (k.startsWith(decisionPrefix)) overrides.set(k.slice(decisionPrefix.length), value);
    if (k.startsWith(checkPrefix)) followerChecks.set(k.slice(checkPrefix.length), value);
  }
  references = await archiveStore(owner);
  $('archiveScope').checked = Boolean(references.following);
  $('actions').hidden = false;
  $('workspace').hidden = false;
  $('refresh').hidden = !live;
  showPreferences();
  refreshArchiveView();
  if (live) await refresh();
  else notice('Open a scan file for @' + owner + '. CSV files use the account selected here.');
}
start().catch((err) => notice('Could not open the review. ' + err.message));
