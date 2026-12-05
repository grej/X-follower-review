import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyPreferences, validatePreferences, rank } from '../extension/preferences.mjs';
import { accountsFrom, readScan, parseCSV, rankedCSV } from '../extension/files.mjs';
import { listOwner } from '../extension/navigation.mjs';

const facts = [
  {
    accountId: '100',
    handle: 'lakeclub',
    bio: 'Lake walks. Weekend tickets at the box office.',
    followerStatus: 'Follows you (observed)',
  },
  { accountId: '101', handle: 'CityEvents', bio: 'Weekend tickets available.' },
  { accountId: '102', handle: 'newsroom', bio: 'We review weekend tickets.' },
  { accountId: '103', handle: 'TicketSeller', bio: 'Ticketing software.' },
  {
    accountId: '104',
    handle: 'museum',
    bio: 'Weekend tickets available.',
    followerStatus: 'Follower in X archive',
  },
];
const rows = accountsFrom(facts);
const ticket = {
  label: 'Ticket offers',
  action: 'review',
  weight: 3,
  all: ['weekend'],
  any: ['tickets'],
  except: ['we review'],
};
test('no topics or relationships get a default verdict; previous export scores are ignored', () => {
  const a = accountsFrom([{ ...facts[0], group: 'Keep', reviewRank: 1, reasons: 'old score' }]);
  assert.equal(rank(a, emptyPreferences())[0].group, 'Unranked');
  assert.equal(rank(rows, emptyPreferences()).filter((r) => r.rank).length, 0);
});
test('whole-word phrases, all, any, exclusions, exact handles, and camel case', () => {
  const p = {
    ...emptyPreferences(),
    rules: [
      ticket,
      { label: 'Events club', action: 'keep', any: ['city events'] },
      { label: 'One account', action: 'review', weight: 8, any: ['@newsroom'] },
    ],
  };
  const items = rank(rows, p);
  assert.deepEqual(
    items.filter((r) => r.group === 'Review').map((r) => [r.row.handle, r.score, r.rank]),
    [
      ['newsroom', 8, 1],
      ['lakeclub', 3, 2],
      ['museum', 3, 3],
    ],
  );
  assert.equal(items.find((r) => r.row.handle === 'CityEvents').group, 'Keep');
  assert.equal(items.find((r) => r.row.handle === 'TicketSeller').group, 'Unranked');
  const s = rank(rows, {
    ...emptyPreferences(),
    rules: [{ label: 'A word', action: 'review', any: ['ticket'] }],
  });
  assert.equal(s.find((r) => r.row.handle === 'TicketSeller').score, 1);
  assert.equal(s.find((r) => r.row.handle === 'lakeclub').score, 0);
});
test('keep takes precedence over a manual review and follower unknowns have their own queue', () => {
  const p = { ...emptyPreferences(), keepFollowers: true, checkUnknown: true, rules: [ticket] };
  const items = rank(
    rows,
    p,
    new Map([
      ['100', 'review'],
      ['102', 'keep'],
      ['104', 'review'],
    ]),
  );
  assert.deepEqual(
    items.map((r) => [r.row.handle, r.group]),
    [
      ['CityEvents', 'Check follower'],
      ['TicketSeller', 'Unranked'],
      ['lakeclub', 'Keep'],
      ['newsroom', 'Keep'],
      ['museum', 'Keep'],
    ],
  );
  assert.equal(items.filter((r) => r.rank).length, 0);
});
test('rule files validate, can be edited and re-ranked, and overrides survive a handle change', () => {
  assert.throws(() =>
    validatePreferences({ ...emptyPreferences(), rules: [{ label: 'Empty', action: 'keep' }] }),
  );
  assert.throws(() => validatePreferences({ ...emptyPreferences(), rules: [ticket, ticket] }));
  assert.throws(() =>
    validatePreferences({ ...emptyPreferences(), rules: [{ ...ticket, weight: -5 }] }),
  );
  const a = accountsFrom([{ ...facts[1], handle: 'renamed' }]);
  assert.equal(rank(a, emptyPreferences(), new Map([['101', 'keep']]))[0].group, 'Keep');
  assert.equal(rank(a, { ...emptyPreferences(), rules: [ticket] })[0].group, 'Review');
});
test('scanner CSV round-trip, embedded newlines and quote escaping, preserved text IDs, owner checks', () => {
  const a = accountsFrom([
    { accountId: '9007199254740993123', handle: 'club', bio: 'A "club", with\nweekend tickets.' },
  ]);
  const csv = rankedCSV(rank(a, { ...emptyPreferences(), rules: [ticket] }));
  const imported = readScan(csv, 'test.csv', 'owner');
  assert.equal(imported[0].accountId, a[0].accountId);
  assert.equal(imported[0].bio, a[0].bio);
  assert.equal(rank(imported, emptyPreferences())[0].group, 'Unranked');
  assert.equal(parseCSV(csv)[0].reviewRank, '1');
  assert.throws(() => readScan('{"listOwner":"second","accounts":[]}', 'x.json', 'owner'));
  assert.throws(() => accountsFrom([facts[0], facts[0]]));
});
test('CSV output neutralizes formula-like profile text; unsupported pages cannot activate the scanner', () => {
  const a = accountsFrom([{ accountId: '1', handle: 'club', bio: '=test()' }]);
  assert.equal(parseCSV(rankedCSV(rank(a, emptyPreferences())))[0].bio, "'=test()");
  assert.equal(listOwner('https://x.com/Example/following'), 'example');
  assert.equal(listOwner('https://example.com/someone/following'), '');
  assert.equal(listOwner('https://x.com/Example/followers'), '');
});
test('an explicit relationship check releases held matches; a positive badge or archive still wins', () => {
  const policy = {
    ...emptyPreferences(),
    checkUnknown: true,
    keepFollowers: true,
    rules: [ticket],
  };
  const date = '2026-01-01T08:00:00.000Z';
  const checked = new Map(facts.map((r) => [r.accountId, date]));
  const items = rank(rows, policy, new Map(), checked);
  const released = items.find((r) => r.row.handle === 'CityEvents');
  assert.equal(released.group, 'Review');
  assert.equal(released.checkedAt, date);
  for (const handle of ['lakeclub', 'museum']) {
    const mutual = items.find((r) => r.row.handle === handle);
    assert.equal(mutual.group, 'Keep');
    assert.equal(mutual.checkedAt, '');
  }
  assert.match(rankedCSV(items), /Not following at manual check/);
});
