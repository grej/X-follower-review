import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArchives, applyArchives } from '../extension/archives.mjs';
import { accountsFrom, checkFileSize, parseCSV, rankedCSV } from '../extension/files.mjs';
import { emptyPreferences, rank } from '../extension/preferences.mjs';
import { listOwner } from '../extension/navigation.mjs';

function archive(kind, part, ...ids) {
  const rows = ids.map((accountId) => ({ [kind]: { accountId } }));
  return new File(
    ['window.YTD.' + kind + '.part' + part + ' = ' + JSON.stringify(rows) + ';'],
    kind + (part ? '-part' + part : '') + '.js',
  );
}

test('archive parts are validated before merging and follower facts stay separate from source records', async () => {
  const list = await parseArchives([
    archive('following', 1, '302'),
    archive('follower', 0, '301'),
    archive('following', 0, '301'),
  ]);
  const refs = Object.fromEntries(list.map((item) => [item.kind, item]));
  const source = accountsFrom([{ accountId: '301', handle: 'sampleclub', bio: 'Weekend tickets' }]);
  const enriched = applyArchives(source, refs, true);
  assert.equal(enriched.length, 2);
  assert.equal(enriched.find((r) => r.accountId === '302').handle, '');
  assert.equal(enriched.find((r) => r.accountId === '301').knownFollower, true);
  assert.equal(source[0].knownFollower, false);
  assert.deepEqual(
    enriched.map((r) => r.position),
    [1, 2],
  );
  await assert.rejects(parseArchives([archive('following', 1, '301')]), /starting at part 0/);
  await assert.rejects(
    parseArchives([archive('follower', 0, '301'), archive('follower', 0, '301')]),
    /Duplicate/,
  );
});
test('import boundaries reject unsupported sizes and types; spreadsheet text preserves Unicode', () => {
  assert.doesNotThrow(() => checkFileSize(64 * 1024 * 1024, 'scan'));
  assert.throws(() => checkFileSize(64 * 1024 * 1024 + 1, 'archive'), /MiB/);
  assert.throws(() => checkFileSize(1024 * 1024 + 1, 'rules'), /MiB/);
  assert.throws(() => accountsFrom([{ accountId: '89', handle: 'club', bio: {} }]), /Invalid bio/);
  assert.throws(() => parseCSV('accountId,bio,handle,handle'), /unique/);
  const rows = accountsFrom([{ accountId: '89', handle: 'club', displayName: '＠Festival' }]);
  assert.equal(parseCSV(rankedCSV(rank(rows, emptyPreferences())))[0].displayName, "'＠Festival");
  assert.equal(listOwner('https://x.com:8443/club/following'), '');
});
