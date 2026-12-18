import { hairParts, hairPresets, maximumSplit, splitTargets } from '../../phase2c/partPrompts.mjs';

const settingsKey = 'rig-hair-presets-v1';
const partDescriptions = {
  'hair-1': '額にかかる髪',
  'hair-2': '後頭部から首や背中側に垂れる髪',
  'hair-3': '顔の左側で、こめかみや耳の周りにかかる髪',
  'hair-4': '顔の右側で、こめかみや耳の周りにかかる髪',
  'hair-5': '流れや輪郭がまとまって見える髪の一束',
  'hair-6': '頭のてっぺんから飛び出した細い毛',
  'hair-7': '後頭部の中央で一つに結んだ髪',
  'hair-8': '左右二つに結んだ髪のうち、左側の束',
  'hair-9': '左右二つに結んだ髪のうち、右側の束',
  'hair-10': '頭の左右どちらか片側で一つに結んだ髪',
  'hair-11': '髪を丸くまとめた部分',
  'hair-12': '三つの毛束を交互に編んだ部分',
};

function readSavedPresets() {
  try {
    const data = JSON.parse(localStorage.getItem(settingsKey) ?? 'null');
    if (Array.isArray(data?.presets)) return data.presets;
  } catch { /* The built-in presets remain available. */ }
  return [];
}

function nextPresetName(presets) {
  let lastNumber = 0n;
  for (const { name } of presets) {
    const match = /^髪Part([0-9]+)$/.exec(name);
    if (!match) continue;
    const number = BigInt(match[1]);
    if (number > lastNumber) lastNumber = number;
  }
  return '髪Part' + (lastNumber + 1n);
}

export function createHairControls(el, change) {
  const fields = el('hair-rows'), preset = el('preset'), custom = el('saved-preset');
  const method = el('hair-method');
  let rows = [], saved = readSavedPresets();

  function showLibraryStatus(message) {
    const status = el('hair-library-status');
    status.textContent = message;
    status.hidden = false;
  }

  function showSaved() {
    custom.replaceChildren(new Option('保存した分け方を選ぶ', ''));
    for (const [index, item] of saved.entries()) custom.add(new Option(item.name, String(index)));
    custom.hidden = !saved.length;
  }

  function update() {
    el('hair-total').textContent = '希望の合計 ' + rows.reduce((sum, row) => sum + (row.count.valueAsNumber || 0), 0) + '枚';
    change();
  }

  function add(part, count, area = '') {
    const row = document.createElement('div');
    row.className = 'part-materials-hair-row';
    const name = document.createElement(part.id === 'custom-1' ? 'input' : 'span');
    if (part.id === 'custom-1') {
      name.value = part.name;
      name.maxLength = 60;
      name.setAttribute('aria-label', '追加する部位の名前');
      name.addEventListener('input', change);
    } else name.textContent = part.name;
    const countInput = document.createElement('input');
    countInput.type = 'number';
    countInput.min = '0';
    countInput.max = String(maximumSplit);
    countInput.step = '1';
    countInput.value = String(count);
    countInput.setAttribute('aria-label', part.name + 'の希望枚数');
    countInput.addEventListener('input', update);
    const buttons = [-1, 1].map(offset => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = offset < 0 ? '−' : '＋';
      button.setAttribute('aria-label', part.name + (offset < 0 ? 'を1枚減らす' : 'を1枚増やす'));
      button.onclick = () => {
        countInput.value = String(Math.min(maximumSplit, Math.max(0, (countInput.valueAsNumber || 0) + offset)));
        update();
      };
      return button;
    });
    const partLabel = document.createElement('div');
    partLabel.className = 'part-materials-hair-label';
    partLabel.append(name);
    if (partDescriptions[part.id]) {
      const description = document.createElement('small');
      description.id = 'part-materials-description-' + part.id;
      description.textContent = partDescriptions[part.id];
      partLabel.append(description);
      countInput.setAttribute('aria-describedby', description.id);
    }
    row.append(partLabel, buttons[0], countInput, buttons[1]);
    if (area) {
      const hint = document.createElement('small');
      hint.textContent = area;
      row.append(hint);
    }
    fields.append(row);
    rows.push({ part, name, count: countInput, area });
  }

  function fill(values) {
    rows = [];
    fields.replaceChildren();
    for (const part of hairParts) {
      const value = values.find(item => item.id === part.id);
      add(part, value?.count ?? 0, value?.area ?? '');
    }
    for (const value of values.filter(item => item.id === 'custom-1')) add(value, value.count, value.area);
    update();
  }

  function read() {
    return rows.map(({ part, name, count, area }) => ({
      id: part.id, name: (name.value ?? name.textContent).trim(), count: count.valueAsNumber, area,
    }));
  }

  function loadPreset() {
    const counts = hairPresets[preset.value] ?? hairPresets.custom;
    fill(hairParts.slice(0, counts.length).map((part, index) => ({ id: part.id, count: counts[index] })));
    el('hair-details').open = preset.value === 'custom';
  }

  preset.onchange = loadPreset;
  el('hair-custom').onclick = () => { add({ id: 'custom-1', name: '新しい毛束' }, 1); update(); };
  el('save-preset').onclick = () => {
    try {
      const items = read();
      if (!items.some(item => item.count > 0)) throw new Error('保存する部位を1つ以上選んでください。');
      if (items.some(item => !Number.isInteger(item.count) || item.count < 0 || item.count > maximumSplit ||
          (item.count > 0 && !item.name))) throw new Error('部位の名前と希望枚数を確認してください。');
      const current = readSavedPresets();
      const name = el('preset-name').value.trim() || nextPresetName(current);
      const next = [...current.filter(item => item.name !== name), { name, items, extra: el('extra').value, method: method.value }];
      localStorage.setItem(settingsKey, JSON.stringify({ version: 1, presets: next }));
      saved = next;
      showSaved();
      showLibraryStatus('「' + name + '」を保存しました。');
    } catch (error) { showLibraryStatus(error.message); }
  };
  custom.onchange = () => {
    if (!custom.value) return;
    const item = saved[Number(custom.value)];
    preset.value = 'custom';
    method.value = item.method === 'segment' ? 'segment' : 'edit';
    el('extra').value = item.extra;
    fill(item.items);
    el('hair-details').open = true;
    showLibraryStatus('「' + item.name + '」を読み込みました。');
  };
  showSaved();
  loadPreset();
  return {
    read,
    targets(extra) {
      return read().flatMap((item, index) => {
        if (item.count > 0 && !item.name) throw new Error('追加する部位に名前を付けてください。');
        return splitTargets({ ...item, extra, row: index + 1, method: method.value });
      });
    },
  };
}
