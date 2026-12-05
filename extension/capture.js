// Captures rendered account facts on a user-selected X Following page.
(() => {
  'use strict';
  const route = () => location.pathname.match(/^\/(\w{1,15})\/following\/?$/i)?.[1]?.toLowerCase();
  const owner = route();
  if (
    !owner ||
    location.protocol !== 'https:' ||
    location.port ||
    !['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(location.hostname)
  ) {
    console.info('Open your own X profile → Following, then open the scanner there.');
    return;
  }
  const panelId = 'following-review-extension-scanner';
  // This binding belongs to the extension's isolated world.
  if (globalThis.followingReviewPanel?.owner === owner) {
    globalThis.followingReviewPanel.show();
    return;
  }

  const cellSel = '[data-testid="UserCell"]';
  const profileLink = (handle) => 'https://x.com/' + handle;

  // Read only a following row with a numeric X account ID and a matching profile link.
  // Reading text nodes preserves adjacent bio links and emoji alt text even after removal.
  function content(node) {
    if (!node) return '';
    const parts = [];
    function visit(n) {
      if (n.nodeType === 3) parts.push(n.nodeValue);
      else if (n.nodeName === 'IMG') parts.push(n.getAttribute('alt') || '');
      else if (n.nodeName === 'BR') parts.push('\n');
      else for (const child of n.childNodes) visit(child);
    }
    visit(node);
    return parts.join('').trim();
  }
  function parse(cell) {
    const action = cell.querySelector('[data-testid$="-unfollow"]');
    const accountId = action?.getAttribute('data-testid').match(/^(\d+)-unfollow$/)?.[1];
    if (!accountId) return;
    const avatar = cell.querySelector('[data-testid^="UserAvatar-Container-"]');
    const fromAvatar = avatar?.getAttribute('data-testid').slice('UserAvatar-Container-'.length);
    const fromAction = action.getAttribute('aria-label')?.match(/@(\w{1,15})\b/)?.[1];
    if (fromAvatar && fromAction && fromAvatar.toLowerCase() !== fromAction.toLowerCase()) return;
    const handle = fromAvatar || fromAction;
    if (!handle || !/^\w{1,15}$/.test(handle)) return;
    const links = [...cell.querySelectorAll('a[href]')];
    const ownLinks = links.filter(
      (a) => a.getAttribute('href').toLowerCase().replace(/\/$/, '') === '/' + handle.toLowerCase(),
    );
    const nameLink = ownLinks.find((a) => !avatar?.contains(a) && !a.hasAttribute('tabindex'));
    if (!nameLink) return;
    const descriptions = (action.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter(Boolean);
    const bioNode =
      cell.querySelector('[data-testid="UserDescription"]') ||
      [...cell.querySelectorAll('div[dir="auto"]')].find(
        (el) =>
          !descriptions.includes(el.id) &&
          !el.closest('a, [data-testid$="-unfollow"], [data-testid="userFollowIndicator"]') &&
          !el.contains(action) &&
          !el.contains(nameLink) &&
          !nameLink.contains(el),
      );
    const bioLinks = [...(bioNode?.querySelectorAll('a[href]') || [])].map((a) => ({
      text: content(a),
      url: a.href,
      title: a.getAttribute('title') || '',
    }));
    const now = new Date().toISOString();
    const row = {
      accountId,
      handle,
      displayName: content(nameLink),
      profileUrl: profileLink(handle),
      bio: content(bioNode),
      bioLinks,
      avatarUrl: avatar?.querySelector('img[src]')?.getAttribute('src') || '',
      badges: [...nameLink.querySelectorAll('[aria-label],[data-testid^="icon-"]')].map(
        (el) => el.getAttribute('aria-label') || el.getAttribute('data-testid'),
      ),
      mutualLastSeen: cell.querySelector('[data-testid="userFollowIndicator"]') ? now : '',
      firstSeen: now,
      lastSeen: now,
    };
    return row;
  }

  function merge(old, incoming) {
    if (!old) return incoming;
    const [a, b] = old.lastSeen <= incoming.lastSeen ? [old, incoming] : [incoming, old];
    return {
      ...a,
      ...b,
      firstSeen: a.firstSeen < b.firstSeen ? a.firstSeen : b.firstSeen,
      displayName: b.displayName || a.displayName,
      avatarUrl: b.avatarUrl || a.avatarUrl,
      bio: b.bio || a.bio,
      bioLinks: b.bio ? b.bioLinks : a.bioLinks,
      mutualLastSeen: a.mutualLastSeen > b.mutualLastSeen ? a.mutualLastSeen : b.mutualLastSeen,
    };
  }

  const saved = new Map(),
    seen = new Set(),
    dirty = new Map();
  const reference = {};
  let matchedThisScan = 0,
    leftList = false;
  let fingerprints = new WeakMap();
  let db,
    saving = false,
    loaded = false,
    diskError = '';
  let status = 'Ready. Scan from the top or scroll by hand.';
  let root = null,
    running = false,
    started = false,
    timer,
    quietTries = 0,
    bottomKey = '';
  let target = 0,
    lastAdvance = 0,
    coverageWarning = false;
  const primary = () =>
    document.querySelector('[data-testid="primaryColumn"]') ||
    document.querySelector('main, [role="main"]');
  const panel = document.createElement('div');
  panel.id = panelId;
  const ui = panel.attachShadow({ mode: 'open' });
  // Build the panel with DOM APIs so it also works on pages enforcing Trusted Types.
  const el = (tag, txt, parent) => {
    const node = document.createElement(tag);
    node.textContent = txt;
    parent?.append(node);
    return node;
  };
  el(
    'style',
    `
    :host{all:initial;position:fixed;bottom:12px;right:12px;z-index:2147483647;
      font:13px/1.4 system-ui,sans-serif;color:#e8edf2;color-scheme:dark}
    details{box-sizing:border-box;background:#18222c;border:1px solid #57616c;border-radius:10px;
      padding:10px 12px;width:min(330px,calc(100vw - 24px));max-height:85vh;overflow:auto;box-shadow:0 3px 18px #0005}
    summary{cursor:pointer;font-weight:650} p{margin:7px 0} label{display:block;margin:7px 0}
    input,select,button{font:inherit;border:1px solid #657484;border-radius:5px;background:#243444;color:inherit;padding:3px 6px}
    input{width:74px} button{cursor:pointer;margin:3px 4px 0 0;padding:5px 8px}button:disabled{opacity:.55;cursor:default}
    button:focus-visible,summary:focus-visible{outline:2px solid #5cc2ff}small{display:block;margin-top:7px}
  `,
    ui,
  );
  const box = el('details', '', ui);
  box.open = true;
  globalThis.followingReviewPanel = {
    owner,
    show() {
      box.open = true;
    },
  };
  el('summary', 'Following scanner · @' + owner, box);
  const countLine = el('p', '', box),
    message = el('p', '', box);
  const targetLabel = el('label', 'Exact following count (optional) ', box);
  const expected = el('input', '', targetLabel);
  expected.type = 'number';
  expected.min = '1';
  expected.placeholder = 'e.g. 5032';
  const controls = el('div', '', box);
  const button = (label, parent, fn) => {
    const b = el('button', label, parent);
    b.type = 'button';
    b.onclick = (event) => {
      if (event.isTrusted) fn();
    };
    return b;
  };
  const start = button('Scan from top', controls, startScan);
  const toggle = button('Pause', controls, () =>
    running ? pause('Paused. Progress is retained.') : resume(),
  );
  const label = el('label', 'Export ', box),
    scope = el('select', '', label);
  for (const [value, name] of [
    ['archive', 'All saved profiles'],
    ['pass', 'Profiles seen this scan'],
    ['reference', 'Following IDs from X archive'],
  ]) {
    const o = el('option', name, scope);
    o.value = value;
  }
  const referenceOption = scope.querySelector('option[value="reference"]');
  referenceOption.disabled = true;
  button('Preferences & review', box, () =>
    chrome.runtime.sendMessage({ type: 'open-review', owner }),
  );
  button('Save raw JSON', box, saveJSON);
  const refLine = el('small', '', box),
    fileMessage = el('small', '', box);
  const storage = el('small', '', box);
  document.documentElement.append(panel);

  function render() {
    countLine.textContent =
      seen.size.toLocaleString() +
      ' seen this scan · ' +
      saved.size.toLocaleString() +
      ' saved profiles';
    message.textContent = status;
    storage.textContent = diskError
      ? 'Storage error · ' + diskError + '. Export before leaving.'
      : !loaded
        ? 'Opening local storage…'
        : saving || dirty.size
          ? 'Saving locally…'
          : 'Saved locally in this browser.';
    referenceOption.disabled = !reference.following;
    refLine.textContent = [
      reference.following &&
        matchedThisScan +
          ' of ' +
          reference.following.ids.size +
          ' X archive following IDs seen this scan',
      reference.follower &&
        reference.follower.ids.size.toLocaleString() +
          ' follower ' +
          (reference.follower.ids.size === 1 ? 'ID' : 'IDs') +
          ' loaded',
    ]
      .filter(Boolean)
      .join(' · ');
    toggle.textContent = running ? 'Pause' : 'Resume';
    toggle.disabled = leftList || !started || route() !== owner;
    start.disabled = leftList || running || route() !== owner;
  }
  let renderQueued = false;
  function changed() {
    if (!renderQueued) {
      renderQueued = true;
      setTimeout(() => {
        renderQueued = false;
        render();
      }, 100);
    }
  }

  // Transactions merge by ID against the stored row, including writes from another tab.
  function flush() {
    if (!db || !loaded || diskError || saving || !dirty.size) return;
    const batch = new Map(dirty);
    dirty.clear();
    saving = true;
    const failed = (err) => {
      saving = false;
      diskError = err?.message || 'Local write failed';
      changed();
    };
    try {
      const tx = db.transaction('accounts', 'readwrite');
      const store = tx.objectStore('accounts'),
        written = [];
      for (const row of batch.values()) {
        const get = store.get(row.accountId);
        get.onsuccess = () => {
          const combined = merge(get.result, row);
          store.put(combined);
          written.push(combined);
        };
      }
      tx.oncomplete = () => {
        for (const row of written) saved.set(row.accountId, merge(row, saved.get(row.accountId)));
        saving = false;
        flush();
        changed();
      };
      tx.onabort = () => failed(tx.error);
    } catch (err) {
      failed(err);
    }
  }
  async function refreshArchive() {
    if (!db) return;
    await new Promise((resolve, reject) => {
      const req = db.transaction('accounts').objectStore('accounts').getAll();
      req.onsuccess = () => {
        for (const row of req.result)
          saved.set(
            row.accountId,
            saved.has(row.accountId) ? merge(row, saved.get(row.accountId)) : row,
          );
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }
  function applyReference(entry) {
    if (!['follower', 'following'].includes(entry?.kind) || !Array.isArray(entry.ids)) return;
    reference[entry.kind] = { ...entry, ids: new Set(entry.ids) };
    if (entry.kind === 'following')
      matchedThisScan = [...seen].filter((id) => reference.following.ids.has(id)).length;
  }
  function readReference() {
    return new Promise((resolve, reject) => {
      const req = db.transaction('reference').objectStore('reference').getAll();
      req.onsuccess = () => {
        req.result.forEach(applyReference);
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }
  const ready = (async () => {
    try {
      db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('local-x-following-v1-' + owner, 2);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('accounts'))
            req.result.createObjectStore('accounts', { keyPath: 'accountId' });
          req.result.createObjectStore('reference', { keyPath: 'kind' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await Promise.all([refreshArchive(), readReference()]);
      if (reference.following) scope.value = 'reference';
    } catch (err) {
      diskError = err.message;
    }
    loaded = true;
    flush();
    changed();
  })();

  function remember(cell) {
    const row = parse(cell);
    if (!row) return;
    if (!seen.has(row.accountId) && reference.following?.ids.has(row.accountId)) matchedThisScan++;
    seen.add(row.accountId);
    const signature = JSON.stringify([
      row.accountId,
      row.handle,
      row.displayName,
      row.bio,
      row.bioLinks,
      row.avatarUrl,
      row.badges,
      Boolean(row.mutualLastSeen),
    ]);
    if (fingerprints.get(cell) === signature) return;
    fingerprints.set(cell, signature);
    saved.set(row.accountId, merge(saved.get(row.accountId), row));
    if (!diskError) dirty.set(row.accountId, merge(dirty.get(row.accountId), row));
    changed();
  }
  function collect(node, set) {
    if (node.nodeType !== 1) return;
    if (node.matches(cellSel)) set.add(node);
    for (const cell of node.querySelectorAll(cellSel)) set.add(cell);
  }
  function scanVisible() {
    root = primary();
    if (root) for (const cell of root.querySelectorAll(cellSel)) remember(cell);
    flush();
    changed();
  }
  function leaveList() {
    if (leftList) return;
    if (globalThis.followingReviewPanel?.owner === owner) delete globalThis.followingReviewPanel;
    chrome.runtime.onMessage.removeListener(answerSnapshot);
    leftList = true;
    observer.disconnect();
    clearTimeout(timer);
    running = false;
    status =
      'Left the original Following page. Export here, or reload your Following page and reopen the scanner from the extension.';
    start.disabled = toggle.disabled = true;
    flush();
    render();
    // A new execution on a different list must be able to open a fresh scanner.
    panel.id = panelId + '-stopped-' + owner;
    button('Close', box, () => panel.remove());
  }
  const observer = new MutationObserver((records) => {
    if (route() !== owner) {
      leaveList();
      return;
    }
    const next = primary(),
      cells = new Set();
    if (next !== root && next) collect(next, cells);
    for (const m of records) {
      if ((!root || !root.contains(m.target)) && (!next || !next.contains(m.target))) continue;
      const targetNode = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const cell = targetNode?.closest(cellSel);
      if (cell) cells.add(cell);
      for (const n of m.addedNodes) collect(n, cells);
      for (const n of m.removedNodes) collect(n, cells);
    }
    root = next;
    for (const c of cells) remember(c);
    flush();
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['data-testid', 'aria-label', 'href', 'src', 'alt', 'title'],
  });
  scanVisible();

  function scroller() {
    for (let n = (root?.querySelector(cellSel) || root)?.parentElement; n; n = n.parentElement) {
      if (
        n !== document.body &&
        n.clientHeight > 100 &&
        n.scrollHeight > n.clientHeight &&
        /^(auto|scroll|overlay)$/.test(getComputedStyle(n).overflowY)
      )
        return n;
    }
    return document.scrollingElement;
  }
  function pause(reason) {
    clearTimeout(timer);
    running = false;
    status = reason;
    flush();
    render();
  }
  function resume() {
    if (route() !== owner) return;
    running = true;
    quietTries = 0;
    bottomKey = '';
    lastAdvance = 0;
    status = 'Scanning in small steps…';
    render();
    timer = setTimeout(step, 800);
  }
  function startScan() {
    if (route() !== owner) return;
    clearTimeout(timer);
    started = true;
    target = Number(expected.value) || 0;
    seen.clear();
    matchedThisScan = 0;
    fingerprints = new WeakMap();
    coverageWarning = false;
    root = primary();
    scroller().scrollTop = 0;
    resume();
  }
  function step() {
    if (route() !== owner) {
      leaveList();
      return;
    }
    scanVisible();
    const s = scroller(),
      height = s.clientHeight,
      max = Math.max(0, s.scrollHeight - height);
    const atBottom = max - s.scrollTop <= 3;
    const cells = root ? [...root.querySelectorAll(cellSel)] : [];
    const top = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top;
    const inView = cells.some((cell) => {
      const r = cell.getBoundingClientRect();
      return r.height && r.bottom >= top && r.top <= top + height;
    });
    const retry =
      root &&
      [...root.querySelectorAll('button,[role="button"]')].some(
        (b) => !b.closest(cellSel) && /^(?:retry|try again)$/i.test(b.textContent.trim()),
      );
    if (retry) {
      pause('X offered Retry. Use its Retry button, then Resume.');
      return;
    }
    if (!atBottom && inView) {
      const before = s.scrollTop;
      s.scrollTop = Math.min(max, before + Math.max(1, Math.floor(height * 0.65)));
      if (s.scrollTop > before + 1) {
        quietTries = 0;
        bottomKey = '';
        lastAdvance = s.scrollTop;
        status = 'Scanning in small steps…';
        changed();
        timer = setTimeout(step, 900);
        return;
      }
    }
    // At a loading boundary, wait and retry. A quiet bottom is evidence, not proof of completeness.
    const key = [seen.size, max, atBottom].join('/');
    if (key !== bottomKey) {
      bottomKey = key;
      quietTries = 0;
    }
    const delays = [1500, 3000, 6000, 12000, 24000, 40000];
    if (quietTries >= delays.length) {
      const wanted = Number(expected.value) || target;
      const comparison = wanted ? ' Saw ' + seen.size + ' of ' + wanted + ' expected.' : '';
      if (atBottom && seen.size) {
        pause(
          'No new rows at the bottom after retries.' +
            comparison +
            (coverageWarning ? ' A gap was encountered; verify coverage.' : '') +
            ' Resume to check again.',
        );
      } else {
        pause(
          'No more following rows appeared here.' +
            comparison +
            ' Check X for a loading error, then Resume.',
        );
      }
      return;
    }
    if (!atBottom && !inView && cells.length && !lastAdvance && s.scrollTop < height) {
      // Some layouts put a tall header before the first row.
      const first = cells[0].getBoundingClientRect();
      if (first.top > top + height) {
        s.scrollTop += Math.floor(height * 0.55);
        timer = setTimeout(step, 900);
        return;
      }
    }
    if (atBottom && max > 0 && quietTries > 0) {
      // Re-enter the bottom viewport so X can re-evaluate its loading sentinel.
      s.scrollTop = Math.max(0, max - Math.min(240, height * 0.35));
      timer = setTimeout(() => {
        if (!running || route() !== owner) return;
        s.scrollTop = Math.min(max, s.scrollHeight - s.clientHeight);
        timer = setTimeout(step, delays[quietTries++]);
      }, 350);
    } else {
      if (!atBottom && !inView && lastAdvance) coverageWarning = true;
      timer = setTimeout(step, delays[quietTries++]);
    }
    status = atBottom
      ? 'At the bottom · waiting for another batch…'
      : 'Waiting for following rows to render…';
    changed();
  }

  async function snapshot() {
    if (route() === owner && !leftList) scanVisible();
    await ready;
    try {
      await refreshArchive();
    } catch (err) {
      diskError = err.message;
    }
    const scopeName = scope.value;
    const ids =
      scopeName === 'reference'
        ? reference.following.ids
        : scopeName === 'pass'
          ? seen
          : saved.keys();
    const accounts = Array.from(ids, (accountId) => {
      const r = saved.get(accountId) || {};
      // Existing snippet databases may contain derived verdicts. Export only observed fields.
      return {
        accountId,
        handle: r.handle || '',
        displayName: r.displayName || '',
        bio: r.bio || '',
        avatarUrl: r.avatarUrl || '',
        profileUrl: r.handle ? profileLink(r.handle) : 'https://x.com/i/user/' + accountId,
        bioLinks: r.bioLinks || [],
        badges: r.badges || [],
        firstSeen: r.firstSeen || '',
        lastSeen: r.lastSeen || '',
        mutualLastSeen: r.mutualLastSeen || '',
        followerStatus: r.mutualLastSeen
          ? 'Follows you (observed)'
          : reference.follower?.ids.has(accountId)
            ? 'Follower in X archive'
            : 'Unknown',
        source: r.handle ? 'Following page' : 'X archive ID only',
        seenThisScan: seen.has(accountId),
      };
    });
    accounts.sort(
      (a, b) =>
        (a.firstSeen || '~').localeCompare(b.firstSeen || '~') ||
        a.accountId.localeCompare(b.accountId),
    );
    return {
      listOwner: owner,
      exportedAt: new Date().toISOString(),
      scope: scopeName,
      accounts,
      scanStatus: status,
      uniqueSeenThisScan: seen.size,
      savedProfileCount: saved.size,
      expectedCount: Number(expected.value) || null,
      archiveFollowingIdsSeenThisScan: reference.following ? matchedThisScan : null,
      referenceFiles: Object.values(reference).map(({ kind, files, importedAt, ids }) => ({
        kind,
        files,
        importedAt,
        count: ids.size,
      })),
    };
  }
  function answerSnapshot(message, sender, reply) {
    if (
      message.type !== 'following-snapshot' ||
      message.owner !== owner ||
      route() !== owner ||
      leftList ||
      sender.id !== chrome.runtime.id ||
      sender.url?.split(/[?#]/, 1)[0] !== chrome.runtime.getURL('review.html')
    )
      return;
    snapshot().then(
      (data) => reply({ data }),
      (err) => reply({ error: err.message }),
    );
    return true;
  }
  chrome.runtime.onMessage.addListener(answerSnapshot);
  async function saveJSON() {
    try {
      const data = await snapshot();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      );
      const a = el('a', '');
      a.href = url;
      a.download = owner + '-following-' + data.exportedAt.replace(/[:.]/g, '-') + '.json';
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      fileMessage.textContent = 'Export failed · ' + err.message;
    }
  }
  render();
})();
