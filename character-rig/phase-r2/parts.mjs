const pair = (left, right, rule) => ({ [left]: { ...rule, side: 'left' }, [right]: { ...rule, side: 'right' } });
const rule = (region, kind, roles, order) => ({ region, kind, roles, order });
const rigid = (...roles) => rule('body', 'rigid', roles);
const waistCloth = /スカート|裾|skirt|hem\b/i;
const shoulderCloth = /ケープ|マント|マフラー|cape|cloak|scarf/i;
const hangingCloth = name => waistCloth.test(name) ? rule('clothing', 'swing', ['pelvis']) :
  shoulderCloth.test(name) ? rule('clothing', 'swing', ['spine']) : null;
const known = {
  'head-1': rule('face', 'rigid', ['head'], 30),
  'body-1': rule('body', 'deform', ['pelvis', 'spine'], 20),
  'body-2': rigid('neck'),
  ...pair('body-3', 'body-4', rigid('hand')),
  ...pair('body-5', 'body-6', rigid('toe')),
  'body-7': rule('clothing', 'deform', ['pelvis', 'spine']),
  'body-8': rule('ornament', 'unresolved', []),
  ...pair('limb-1', 'limb-2', rule('body', 'deform', ['upperArm', 'forearm'])),
  ...pair('limb-3', 'limb-4', rule('body', 'deform', ['thigh', 'shin'])),
};

const names = [
  [/^(背景|床|参考|ガイド|background|floor|reference|guide)$/i, 'fixed', rule('fixed', 'fixed', [])],
  [/前髪|front.?hair|fringe|bangs/i, 'hair-1'],
  [/後ろ髪|後髪|back.?hair/i, 'hair-2'],
  [/横髪|毛束|髪|hair|ponytail|twintail/i, 'hair-5'],
  [/上腕|upper.?arm/i, 'upperArm', rigid('upperArm')],
  [/前腕|fore.?arm|lower.?arm/i, 'forearm', rigid('forearm')],
  [/肩|shoulder/i, 'shoulder', rigid('shoulder')],
  [/手先|手首|手$|hand/i, 'hand', rigid('hand')],
  [/太もも|大腿|thigh|upper.?leg/i, 'thigh', rigid('thigh')],
  [/すね|脛|下腿|shin|lower.?leg/i, 'shin', rigid('shin')],
  [/足先|靴|足$|foot|shoe|toe/i, 'toe', rigid('toe')],
  [/腕|^arm/i, 'arm', rule('body', 'deform', ['upperArm', 'forearm'])],
  [/脚|^leg/i, 'leg', rule('body', 'deform', ['thigh', 'shin'])],
  [/目|眉|口|eye|brow|mouth/i, 'face-1', rule('face', 'rigid', ['head'], 31)],
  [/顔|頭|head|face/i, 'head-1'],
  [/首|neck/i, 'body-2'],
  [/袖|sleeve/i, 'sleeve', rule('clothing', 'deform', ['upperArm', 'forearm'])],
  [/衣服|服|シャツ|スカート|コート|cloth|skirt|shirt|coat|jacket|wear/i, 'body-7'],
  [/胴|体幹|torso|body/i, 'body-1'],
  [/装飾|アクセサリ|ornament|accessor/i, 'body-8'],
];

function nameSide(name) {
  const left = /左|(?:^|[_ -])(?:left|l)(?:$|[_ -])/i.test(name) || /[a-z]L$/.test(name);
  const right = /右|(?:^|[_ -])(?:right|r)(?:$|[_ -])/i.test(name) || /[a-z]R$/.test(name);
  return left === right ? 'unspecified' : left ? 'left' : 'right';
}

function fromCode(code) {
  if (known[code]) return known[code];
  if (/^face-[1-8]$/.test(code)) return rule('face', 'rigid', ['head'], 31);
  if (!/^hair-(?:[1-9]|1[0-2])$/.test(code)) return null;
  const side = ['hair-3', 'hair-8'].includes(code) ? 'left' :
    ['hair-4', 'hair-9'].includes(code) ? 'right' : 'unspecified';
  return { ...rule('hair', code === 'hair-1' ? 'rigid' : 'swing', ['head'],
    code === 'hair-1' ? 40 : code === 'hair-2' ? 0 : undefined), side };
}

export function classifyPart(part, asset, currentOriginal) {
  if (part.guideStatic) return { part: 'fixed', side: 'unspecified', ...rule('fixed', 'fixed', []), trusted: true };
  const source = asset.source;
  const name = part.name.normalize('NFKC').trim();
  if (source?.kind === 'gemini') {
    const code = part.material?.partId ?? source.part;
    const match = currentOriginal?.sha256 && source.inputSha256 === currentOriginal.sha256;
    const base = (code === 'body-7' && hangingCloth(name)) || fromCode(code);
    if (match && base) {
      const slot = source.slot?.split(':')[0];
      const group = source.parentPartId ?? (source.jobId && slot ? source.jobId + '/' + slot : undefined);
      return { ...base, part: code, side: part.material?.side ?? base.side ?? 'unspecified',
        ...(group && { group }), trusted: true };
    }
    if (!match) return { ...rule('unknown', 'unresolved', []), part: 'unknown', side: 'unspecified', stale: true };
  }
  const loose = hangingCloth(name);
  if (loose) return { ...loose, part: 'body-7', side: 'unspecified', trusted: false };
  for (const [pattern, code, base] of names) {
    if (pattern.test(name)) return { ...(base ?? fromCode(code)), part: code, side: nameSide(name), trusted: false };
  }
  return { ...rule('unknown', 'unresolved', []), part: 'unknown', side: 'unspecified', trusted: false };
}

const overlaps = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export function resolveLayerEdges(ids, edges) {
  const outgoing = new Map(ids.map(id => [id, new Set()]));
  const counts = new Map(ids.map(id => [id, 0]));
  for (const [first, last] of edges) {
    if (!outgoing.has(first) || !counts.has(last) || outgoing.get(first).has(last)) continue;
    outgoing.get(first).add(last);
    counts.set(last, counts.get(last) + 1);
  }
  const found = [], placed = new Set();
  while (found.length < ids.length) {
    const next = ids.find(id => !placed.has(id) && counts.get(id) === 0);
    if (next === undefined) return { order: ids, conflict: true };
    found.push(next);
    placed.add(next);
    for (const last of outgoing.get(next)) counts.set(last, counts.get(last) - 1);
  }
  return { order: found, conflict: false };
}

export function proposeLayerOrder(parts, rows, eligible) {
  const ids = parts.map(part => part.id);
  const warnings = new Set(), edges = [];
  const sections = new Map();
  let section = 0;
  for (const part of parts) {
    if (eligible.has(part.id) && part.visible && !part.locked && !part.groupId) sections.set(part.id, section);
    else section++;
  }
  for (const [index, first] of ids.entries()) for (const last of ids.slice(index + 1)) {
    const a = rows.get(first), b = rows.get(last);
    const movable = sections.has(first) && sections.get(first) === sections.get(last);
    if (!movable) { edges.push([first, last]); continue; }
    if (!overlaps(a.bounds, b.bounds)) continue;
    const hasClothes = a.tag.region === 'clothing' || b.tag.region === 'clothing';
    if (hasClothes && a.tag.order !== 0 && b.tag.order !== 0) { warnings.add(first); warnings.add(last); continue; }
    const ar = a.tag.order ?? (a.tag.region === 'body' || a.tag.region === 'clothing' ? 20 : undefined);
    const br = b.tag.order ?? (b.tag.region === 'body' || b.tag.region === 'clothing' ? 20 : undefined);
    if (ar !== undefined && br !== undefined && ar !== br) edges.push(ar < br ? [first, last] : [last, first]);
    else if (a.tag.region === 'hair' && b.tag.region === 'hair') { warnings.add(first); warnings.add(last); }
  }
  const result = resolveLayerEdges(ids, edges);
  return { ...result, warnings: [...warnings] };
}
