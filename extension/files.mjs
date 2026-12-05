import { prepareAccount } from './preferences.mjs';

const maxRows = 100000;
const MiB = 1024 * 1024;
const byteLimits = { scan: 64 * MiB, archive: 64 * MiB, rules: MiB };

export function checkFileSize(bytes, kind) {
  if (bytes > byteLimits[kind])
    throw Error('The ' + kind + ' import exceeds ' + byteLimits[kind] / MiB + ' MiB.');
}

export function parseCSV(text) {
  const records = [];
  let row = [],
    cell = '',
    quoted = false,
    closed = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    if (cell.length > MiB || row.length >= 128 || records.length > maxRows + 1)
      throw Error('CSV exceeds the supported field, column or record limit.');
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ',') {
      row.push(cell);
      cell = '';
      closed = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
      closed = false;
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed || c === '"') throw Error('Unexpected character in a CSV field.');
    else cell += c;
  }
  if (quoted) throw Error('The CSV ends inside a quoted field.');
  if (cell || row.length || closed) {
    row.push(cell);
    records.push(row);
  }
  const headers = records.shift() || [];
  if (new Set(headers).size !== headers.length) throw Error('CSV column names must be unique.');
  if (!['accountId', 'handle', 'bio'].every((k) => headers.includes(k)))
    throw Error('Choose a scanner CSV with accountId, handle and bio columns.');
  return records
    .filter((r) => !(r.length === 1 && !r[0]))
    .map((r) => {
      if (r.length !== headers.length) throw Error('A CSV record has the wrong number of columns.');
      return Object.fromEntries(headers.map((k, i) => [k, r[i]]));
    });
}
export function accountsFrom(raw) {
  if (!Array.isArray(raw) || raw.length > maxRows)
    throw Error('Expected an accounts array with up to 100,000 entries.');
  const ids = new Set();
  return raw.map((r, index) => {
    if (typeof r?.accountId !== 'string' || !/^\d{1,20}$/.test(r.accountId))
      throw Error('Expected a numeric account ID stored as text on record ' + (index + 1));
    if (ids.has(r.accountId)) throw Error('Duplicate account ID on record ' + (index + 1));
    ids.add(r.accountId);
    for (const [field, limit] of [
      ['handle', 16],
      ['displayName', 1024],
      ['bio', 16384],
      ['firstSeen', 64],
    ]) {
      if (r[field] != null && (typeof r[field] !== 'string' || r[field].length > limit))
        throw Error('Invalid ' + field + ' on record ' + (index + 1));
    }
    const handle = (r.handle || '').replace(/^@/, '');
    if (handle && !/^\w{1,15}$/.test(handle))
      throw Error('Invalid handle on record ' + (index + 1));
    const badge = Boolean(r.mutualLastSeen) || r.followerStatus === 'Follows you (observed)';
    const archive = r.followerStatus === 'Follower in X archive';
    return prepareAccount({
      accountId: r.accountId,
      handle,
      displayName: String(r.displayName || ''),
      bio: String(r.bio || ''),
      firstSeen: String(r.firstSeen || ''),
      position: index + 1,
      knownFollower: badge || archive,
      followerStatus: badge
        ? 'Follows you (observed)'
        : archive
          ? 'Follower in X archive'
          : 'Unknown',
      profileUrl: handle ? 'https://x.com/' + handle : 'https://x.com/i/user/' + r.accountId,
    });
  });
}
export function scanRecords(text, filename, owner) {
  if (/\.csv$/i.test(filename)) return parseCSV(text);
  const data = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (typeof data.listOwner !== 'string' || data.listOwner.toLowerCase() !== owner) {
    throw Error('Choose a scan JSON exported for @' + owner + '.');
  }
  return data.accounts;
}
export function readScan(text, filename, owner) {
  return accountsFrom(scanRecords(text, filename, owner));
}
function csvCell(value) {
  let s = String(value ?? '');
  if (/^[\s\p{Cc}\p{Cf}]*[=+@-]|^[\t\r\n]/u.test(s.normalize('NFKC'))) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
export function rankedCSV(items) {
  const headers = [
    'reviewRank',
    'group',
    'score',
    'reasons',
    'sourcePosition',
    'accountId',
    'handle',
    'displayName',
    'profileUrl',
    'bio',
    'followerStatus',
    'firstSeen',
  ];
  const lines = items.map(({ row, rank, group, score, reasons, checkedAt }) => [
    rank,
    group,
    score,
    reasons.join(' | '),
    row.position,
    row.accountId,
    row.handle,
    row.displayName,
    row.profileUrl,
    row.bio,
    checkedAt ? 'Not following at manual check ' + checkedAt : row.followerStatus,
    row.firstSeen,
  ]);
  return '\uFEFF' + [headers, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n');
}
export function saveFile(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
