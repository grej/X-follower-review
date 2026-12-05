// A preferences document contains literals and switches only. All rules are opt-in.
export function emptyPreferences() {
  return { version: 1, keepFollowers: false, checkUnknown: false, rules: [] };
}
function tokens(value) {
  return (
    value
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(' ') || ''
  );
}
function terms(list, field) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 160)
    throw Error(field + ' must be a list of up to 160 phrases.');
  const clean = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string' || !entry.trim() || entry.length > 120 || !tokens(entry)) {
      throw Error(field + ' contains an empty or invalid phrase.');
    }
    const term = entry.trim();
    if (term.startsWith('@') && !/^@\w{1,15}$/.test(term))
      throw Error('Use @ followed by one complete handle.');
    clean.add(term);
  }
  return [...clean];
}
export function validatePreferences(input) {
  if (input?.version !== 1 || !Array.isArray(input.rules) || input.rules.length > 100) {
    throw Error('Expected a version 1 preferences file with up to 100 rules.');
  }
  for (const name of ['keepFollowers', 'checkUnknown']) {
    if (typeof input[name] !== 'boolean') throw Error(name + ' must be true or false.');
  }
  const labels = new Set();
  let phrases = 0;
  const rules = input.rules.map((r) => {
    const label = typeof r?.label === 'string' ? r.label.trim() : '';
    if (!label || label.length > 100 || labels.has(label.toLowerCase()))
      throw Error('Give each rule a unique label of up to 100 characters.');
    labels.add(label.toLowerCase());
    if (!['keep', 'review'].includes(r.action)) throw Error('Choose Keep or Review for each rule.');
    const any = terms(r.any, 'Any'),
      all = terms(r.all, 'All'),
      except = terms(r.except, 'Except');
    phrases += any.length + all.length + except.length;
    if (phrases > 1000) throw Error('Use up to 1,000 phrases across all rules.');
    if (!any.length && !all.length) throw Error('Add at least one phrase to Any or All.');
    const weight = r.weight ?? 1;
    if (!Number.isInteger(weight) || weight < 1 || weight > 10)
      throw Error('Rule weights must be whole numbers from 1 to 10.');
    return { label, action: r.action, weight: r.action === 'keep' ? 1 : weight, any, all, except };
  });
  return {
    version: 1,
    keepFollowers: input.keepFollowers,
    checkUnknown: input.checkUnknown,
    rules,
  };
}
export function prepareAccount(row) {
  const fields = [
    ['bio', row.bio],
    ['name', row.displayName],
    ['handle', row.handle],
  ];
  const indexed = fields.map(([name, value]) => {
    const raw = String(value || '');
    const split = raw.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, ' ');
    return [name, ' ' + tokens(raw) + ' ', ' ' + tokens(split) + ' '];
  });
  return { ...row, indexed };
}
function compileTerm(term) {
  return {
    term,
    literal: ' ' + tokens(term) + ' ',
    handle: term.startsWith('@') ? term.slice(1).toLowerCase() : '',
  };
}
function match(row, t) {
  if (t.handle) return row.handle.toLowerCase() === t.handle ? t.term + ' (handle)' : '';
  const field = row.indexed.find(
    ([, raw, split]) => raw.includes(t.literal) || split.includes(t.literal),
  );
  return field ? t.term + ' (' + field[0] + ')' : '';
}
export function compilePreferences(source) {
  const p = validatePreferences(source);
  return {
    ...p,
    rules: p.rules.map((r) => ({
      ...r,
      any: r.any.map(compileTerm),
      all: r.all.map(compileTerm),
      except: r.except.map(compileTerm),
    })),
  };
}
export function evaluate(row, p, override = '', checkedAt = '') {
  const keep = [],
    review = [];
  let score = 0;
  if (override === 'keep') keep.push('You marked this account Keep.');
  if (p.keepFollowers && row.knownFollower) keep.push('Follower evidence: ' + row.followerStatus);
  if (override === 'review') review.push('You marked this account for review.');
  for (const rule of p.rules) {
    if (rule.except.some((t) => match(row, t))) continue;
    const all = [];
    for (const term of rule.all) {
      const evidence = match(row, term);
      if (!evidence) break;
      all.push(evidence);
    }
    if (all.length !== rule.all.length) continue;
    let any = '';
    for (const term of rule.any) {
      any = match(row, term);
      if (any) break;
    }
    if (rule.any.length && !any) continue;
    const evidence = [any, ...all].filter(Boolean).join(', ');
    const why = rule.label + ' — ' + evidence;
    if (rule.action === 'keep') keep.push(why);
    else {
      score += rule.weight;
      review.push(why + ' (+' + rule.weight + ')');
    }
  }
  if (keep.length) return { group: 'Keep', score: 0, reasons: keep, pinned: false };
  if (!review.length) return { group: 'Unranked', score: 0, reasons: [], pinned: false };
  const check = p.checkUnknown && !row.knownFollower && !checkedAt;
  if (check) review.push('Check whether this account follows you.');
  return {
    group: check ? 'Check follower' : 'Review',
    score,
    reasons: review,
    pinned: override === 'review',
  };
}
const ordering = { Review: 0, 'Check follower': 1, Unranked: 2, Keep: 3 };
export function rank(accounts, preferences, overrides = new Map(), followerChecks = new Map()) {
  const p = compilePreferences(preferences);
  const items = accounts.map((row) => {
    const checkedAt = row.knownFollower ? '' : followerChecks.get(row.accountId) || '';
    return { row, checkedAt, ...evaluate(row, p, overrides.get(row.accountId), checkedAt) };
  });
  items.sort(
    (a, b) =>
      ordering[a.group] - ordering[b.group] ||
      Number(b.pinned) - Number(a.pinned) ||
      b.score - a.score ||
      a.row.position - b.row.position,
  );
  let rank = 0;
  return items.map((item) => ({ ...item, rank: item.group === 'Review' ? ++rank : null }));
}
