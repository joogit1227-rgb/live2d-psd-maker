import settings from './partPromptTemplates.json' with { type: 'json' };

export const { imageModel: modelId, resolutions, maximumSplit, generation, imageFormat } = settings;
export const aspectRatios = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '1:4', '4:1', '1:8', '8:1'];

const groups = {
  hair: ['前髪', '後ろ髪', '左横髪', '右横髪', '毛束', 'アホ毛', 'ポニーテール', '左ツインテール', '右ツインテール', 'サイドテール', 'お団子', '三つ編み'],
  head: ['髪なしの頭部'],
  body: ['胴体', '首', '左手', '右手', '左足', '右足', '衣服', 'アクセサリー'],
  limb: ['左腕', '右腕', '左脚', '右脚'],
  face: ['左目', '右目', '左眉', '右眉', 'まばたき', '口を閉じる', '口を開く', '表情差分'],
  custom: ['その他'],
};
export const partOptions = Object.entries(groups).flatMap(([group, names]) =>
  names.map((name, index) => ({ id: group + '-' + (index + 1), name, group })));

export const hairParts = partOptions.filter(part => part.group === 'hair');
export const bodyParts = settings.body.map(id => partOptions.find(part => part.id === id));
export const hairPresets = settings.presets;

const missingHairInstruction = '元の絵にない髪は描き足さず、対象が存在しないときは画像を作らずに知らせてください。';
const preserveHair = '髪を結んだり編んだりせず、原画にない髪は描き足しません。';
const noVisibleHair = '原画に髪がまったく見えない場合だけ、その旨を知らせてください。';

export function updateHairPrompt(partId, method, prompt) {
  if (!['segment', 'edit'].includes(method) || !hairParts.some(part => part.id === partId)) return prompt;
  const area = settings.hairFallbackAreas[partId] ?? '指定した部位に近い位置で、実際に見えている髪';
  const secondaryFallback = '目安の位置にも髪が見えなければ、最も近くに見える髪から自然にまとまった一束を切り出します。' +
    '原画のどこかに髪が見えていれば、説明だけで終えず、その髪の透過PNGを返してください。';
  const preserve = method === 'edit'
    ? '見えている髪の色や形を保ち、顔・服・ほかの髪に隠れたつながりだけを自然に補います。結び直したり編み足したりして髪型を変えません。'
    : preserveHair;
  const guidance = preserve + secondaryFallback + noVisibleHair;
  return prompt.replace(missingHairInstruction,
    '指定の髪型が原画にあれば、その髪を切り出します。見当たらない場合は、' + area +
    'から自然にまとまった部分を切り出し、透過PNGを返します。' + guidance)
    .replace(preserveHair + noVisibleHair, guidance);
}

export function templateFor(partId, name, method = 'segment') {
  const part = partOptions.find(option => option.id === partId);
  if (!part) throw new Error('部位を選んでください。');
  const common = settings.common;
  if (method === 'decompose') return {
    id: 'layers/decompose@1',
    text: common + ' 背景と「' + name + '」を含む3枚のフルキャンバスレイヤーに分けます。背景は最初に、前景は背面から順に出力します。',
  };
  const detail = part.group === 'head' && method === 'segment' ? '見えている顔と耳の輪郭を保ち、髪を取り除きます。'
    : settings.detail[part.group] + (part.group === 'hair' ? missingHairInstruction : '');
  const isHairEdit = part.group === 'hair' && method === 'edit';
  const hairSelection = part.group === 'hair' && ['segment', 'edit'].includes(method);
  const target = hairSelection ? '「' + name + '」を目印に、対象の髪を元の位置に透過PNGとして出力します。'
    : '「' + name + '」だけを元の位置に、透過PNGとして出力します。';
  return {
    id: part.id + '/' + method + (isHairEdit ? '@2' : hairSelection ? '@3' : '@1'),
    text: common + ' ' + target + updateHairPrompt(partId, method, detail) +
      (method === 'repair' ? ' 白で示す領域だけを補い、黒の範囲の画素を維持します。'
        : method === 'edit' ? ' 見えている部分の形・色・位置を保ち、対象を1枚の素材にするために必要な隠れた範囲を自然につないでください。'
          : ' 見えている範囲を抜き出します。'),
  };
}

export function splitTargets({ id, name, count, extra = '', area = '', row, fromPart = false, method = 'segment' }) {
  if (!Number.isInteger(count) || count < 0 || count > maximumSplit) throw new Error('分ける枚数を確認してください。');
  const targetMethod = fromPart ? 'segment' : method;
  const template = templateFor(id, name, targetMethod);
  const source = fromPart
    ? '最初の画像は完成原画です。2枚目の透過画像にある選択パーツだけを分割し、座標、色、線、形、毛先を保ちます。元パーツの外に描き足しません。'
    : template.text;
  const subject = !fromPart && hairParts.some(part => part.id === id) ? '対象として選んだ実際の髪' : '「' + name + '」';
  return Array.from({ length: count }, (_, index) => {
    const numbered = count > 1 ? name + ' ' + (index + 1) : name;
    const split = count > 1
      ? subject + 'を自然な境界で独立した' + count + '枚に分ける想定で、画面の左から右、同じ位置なら上から下に数えた' +
        (index + 1) + '番目だけを出力します。他の断片と重複させず、完成原画と同じ位置で透過PNGを1枚返してください。'
      : '';
    return { id, name: numbered, method: targetMethod, slot: row + ':' + (index + 1),
      allocation: { name, count, index, area },
      prompt: [source, area && '原画での位置の目印は「' + area + '」です。', split, extra].filter(Boolean).join(' ') };
  });
}

export function countConflict(text, counts) {
  for (const [name, number] of counts) {
    const afterName = text.normalize('NFKC').split(name).slice(1);
    for (const part of afterName) {
      const count = /^\s*(?:を|は|については|[：:])?[^、。\n0-9]{0,20}(\d+)\s*(?:パーツ|枚|分割|つ|個)/u.exec(part);
      if (count && Number(count[1]) !== number) return { name, number, stated: Number(count[1]) };
    }
  }
  return null;
}
