import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, readJson, timestampId, writeJson } from './utils.mjs';
import { MOTION_DEFINITIONS } from './motionDefinitions.mjs';

// Live2D のモーション（.motion3.json）は、パラメータごとのキーフレーム曲線を
// 並べただけの JSON です。リグやメッシュを触らず、モデルが持っている
// パラメータの範囲内なら、このファイルだけで動きを追加できます。
//
// 生成と検証を別関数に分けているのは、生成側の計算違い（件数・範囲・継ぎ目）を
// 検証側が独立に検出できるようにするためです。

export const MOTION3_VERSION = 3;
export const MOTION3_FPS = 30;

// Segments の先頭は [開始時刻, 開始値]。以降はセグメント種別ごとに
// 0/2/3 = [種別, 終了時刻, 終了値]、1 = [種別, c1t, c1v, c2t, c2v, 終了時刻, 終了値]。
export const SEGMENT_TYPES = { linear: 0, bezier: 1, stepped: 2, inverseStepped: 3 };

const EPSILON = 1e-6;
const INTERPOLATIONS = new Set(['bezier', 'linear']);

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function assertNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} は数値で指定してください。`);
  return value;
}

// 1本の曲線を Segments 配列へ変換する。
// 既定の Bezier は制御点を1/3間隔・値は両端と同じにする（Cubism Editor の
// 既定イーズと同じ形）。この形は区間の外へ値が膨らまないため、パラメータ範囲を
// 超えにくい。
function buildCurve(definition, duration, index) {
  const { id, keys, target = 'Parameter', interpolation = 'bezier' } = definition || {};
  if (typeof id !== 'string' || !id) throw new Error(`curves[${index}].id を指定してください。`);
  if (!Array.isArray(keys) || keys.length < 2) throw new Error(`${id}: キーを2点以上指定してください。`);
  if (!INTERPOLATIONS.has(interpolation)) throw new Error(`${id}: interpolation は bezier か linear を指定してください。`);
  const points = keys.map((key, keyIndex) => {
    if (!Array.isArray(key) || key.length !== 2) throw new Error(`${id}: keys[${keyIndex}] は [秒, 値] で指定してください。`);
    return [round6(assertNumber(key[0], `${id} の時刻`)), round6(assertNumber(key[1], `${id} の値`))];
  });
  if (Math.abs(points[0][0]) > EPSILON) throw new Error(`${id}: 最初のキーを t=0 にしてください。`);
  if (Math.abs(points[points.length - 1][0] - duration) > EPSILON) {
    throw new Error(`${id}: 最後のキーを t=${round6(duration)} にしてください。`);
  }
  for (let i = 1; i < points.length; i += 1) {
    if (!(points[i][0] > points[i - 1][0])) throw new Error(`${id}: キーの時刻は昇順にしてください（t=${points[i][0]}）。`);
  }

  const segments = [points[0][0], points[0][1]];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [t0, v0] = points[i];
    const [t1, v1] = points[i + 1];
    if (interpolation === 'linear') {
      segments.push(SEGMENT_TYPES.linear, t1, v1);
    } else {
      const third = (t1 - t0) / 3;
      segments.push(SEGMENT_TYPES.bezier, round6(t0 + third), v0, round6(t1 - third), v1, t1, v1);
    }
  }
  const pointCount = interpolation === 'linear' ? points.length : 1 + 3 * (points.length - 1);
  return {
    curve: { Target: target, Id: id, Segments: segments },
    segmentCount: points.length - 1,
    pointCount,
  };
}

export function buildMotion({ duration, curves, loop = false, fps = MOTION3_FPS, userData = [] }) {
  assertNumber(duration, 'duration');
  if (duration <= 0) throw new Error('duration は0より大きい秒数で指定してください。');
  if (!Array.isArray(curves) || curves.length === 0) throw new Error('curves を1本以上指定してください。');
  if (!Number.isInteger(fps) || fps <= 0) throw new Error('fps は正の整数で指定してください。');
  const built = curves.map((curve, index) => buildCurve(curve, duration, index));
  const data = Array.isArray(userData) ? userData : [];
  const meta = {
    Duration: round6(duration),
    Loop: Boolean(loop),
    AreBeziersRestricted: true,
    CurveCount: built.length,
    Fps: fps,
    TotalSegmentCount: built.reduce((sum, item) => sum + item.segmentCount, 0),
    TotalPointCount: built.reduce((sum, item) => sum + item.pointCount, 0),
    UserDataCount: data.length,
    TotalUserDataSize: 0,
  };
  return { Version: MOTION3_VERSION, Meta: meta, Curves: built.map((item) => item.curve), UserData: data };
}

// Segments を読み直してキー時刻・値、件数、制御点の異常を取り出す。
// 検証側は生成側の内部状態を使わず、この関数を経由して JSON だけを見る。
export function parseCurve(curve) {
  if (!curve || !Array.isArray(curve.Segments) || curve.Segments.length < 2) throw new Error('Segments が不正です。');
  const segments = curve.Segments;
  const points = [[segments[0], segments[1]]];
  const controlErrors = [];
  let segmentCount = 0;
  let pointCount = 1;
  let previousTime = segments[0];
  let index = 2;
  while (index < segments.length) {
    const type = segments[index];
    if (type === SEGMENT_TYPES.bezier) {
      if (index + 6 >= segments.length) throw new Error('Bezier セグメントが途中で切れています。');
      const [c1t, , c2t, , time, value] = segments.slice(index + 1, index + 7);
      if (!(previousTime - EPSILON <= c1t && c1t <= c2t && c2t <= time + EPSILON)) controlErrors.push(time);
      points.push([time, value]);
      pointCount += 3;
      segmentCount += 1;
      previousTime = time;
      index += 7;
    } else if ([SEGMENT_TYPES.linear, SEGMENT_TYPES.stepped, SEGMENT_TYPES.inverseStepped].includes(type)) {
      if (index + 2 >= segments.length) throw new Error('セグメントが途中で切れています。');
      const time = segments[index + 1];
      const value = segments[index + 2];
      points.push([time, value]);
      pointCount += 1;
      segmentCount += 1;
      previousTime = time;
      index += 3;
    } else {
      throw new Error(`未知のセグメント種別です（${type}）。`);
    }
  }
  return { points, segmentCount, pointCount, controlErrors };
}

function cubic(p0, p1, p2, p3, u) {
  const inv = 1 - u;
  return inv * inv * inv * p0 + 3 * inv * inv * u * p1 + 3 * inv * u * u * p2 + u * u * u * p3;
}

// Bezier 区間の時刻から値を求める。時刻→媒介変数は単調なので二分法で解く。
function bezierValue(time, t0, v0, c1t, c1v, c2t, c2v, t1, v1) {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 40; step += 1) {
    const mid = (low + high) / 2;
    if (cubic(t0, c1t, c2t, t1, mid) < time) low = mid;
    else high = mid;
  }
  return cubic(v0, c1v, c2v, v1, (low + high) / 2);
}

// 指定時刻の値を返す。キー間の膨らみ（範囲外への張り出し）を検証するために使う。
export function sampleCurve(curve, time) {
  const segments = curve.Segments;
  // 開始時刻ちょうどは二分法の誤差を避けて開始値をそのまま返す。
  if (!(time > segments[0])) return segments[1];
  let index = 2;
  let t0 = segments[0];
  let v0 = segments[1];
  while (index < segments.length) {
    if (segments[index] === SEGMENT_TYPES.bezier) {
      const [c1t, c1v, c2t, c2v, t1, v1] = segments.slice(index + 1, index + 7);
      if (time <= t1 + EPSILON) return bezierValue(time, t0, v0, c1t, c1v, c2t, c2v, t1, v1);
      index += 7;
      t0 = t1;
      v0 = v1;
    } else {
      const t1 = segments[index + 1];
      const v1 = segments[index + 2];
      if (time <= t1 + EPSILON) {
        if (t1 - t0 <= EPSILON) return v1;
        const ratio = Math.min(1, Math.max(0, (time - t0) / (t1 - t0)));
        return v0 + (v1 - v0) * ratio;
      }
      index += 3;
      t0 = t1;
      v0 = v1;
    }
  }
  return v0;
}

function catalogMap(parameters) {
  const map = new Map();
  for (const entry of parameters) {
    if (!entry || typeof entry.id !== 'string') continue;
    map.set(entry.id, { min: Number(entry.min), max: Number(entry.max), default: Number(entry.default) });
  }
  return map;
}

// パラメータ一覧（配列、または { parameters: [...] }）を検証し、数値へ揃える。
export function normalizeParameters(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.parameters) ? input.parameters : null;
  if (!list) throw new Error('parameters は配列か { parameters: [...] } で指定してください。');
  return list.map((entry, index) => {
    if (typeof entry?.id !== 'string' || !entry.id) throw new Error(`parameters[${index}].id を指定してください。`);
    const min = Number(entry.min);
    const max = Number(entry.max);
    const fallback = Number(entry.default);
    if (![min, max, fallback].every(Number.isFinite)) throw new Error(`${entry.id}: min/max/default は数値で指定してください。`);
    if (!(min <= fallback && fallback <= max)) throw new Error(`${entry.id}: min <= default <= max にしてください。`);
    return { id: entry.id, min, max, default: fallback };
  });
}

// 生成したモーションを、生成側とは独立に検査する。
// 1つのエラーでも ok=false にし、理由をすべて返す（最初の1件で止めない）。
export function validateMotion(motion, { parameters = [], samples = 32 } = {}) {
  const errors = [];
  const warnings = [];
  const catalog = catalogMap(normalizeParameters(parameters));
  if (!motion || motion.Version !== MOTION3_VERSION) errors.push(`Version は ${MOTION3_VERSION} にしてください。`);
  const meta = motion?.Meta;
  if (!meta || typeof meta !== 'object') return { ok: false, errors: [...errors, 'Meta がありません。'], warnings };
  const duration = meta.Duration;
  if (!(typeof duration === 'number' && duration > 0)) errors.push('Meta.Duration は0より大きい秒数にしてください。');
  const loop = meta.Loop === true;
  const curves = Array.isArray(motion.Curves) ? motion.Curves : [];
  if (curves.length === 0) errors.push('Curves が空です。');
  let totalSegments = 0;
  let totalPoints = 0;
  for (const [index, curve] of curves.entries()) {
    const label = curve?.Id || `curves[${index}]`;
    if (curve?.Target !== 'Parameter' && curve?.Target !== 'PartOpacity') {
      errors.push(`${label}: Target は Parameter または PartOpacity にしてください。`);
      continue;
    }
    let parsed;
    try {
      parsed = parseCurve(curve);
    } catch (error) {
      errors.push(`${label}: ${error.message}`);
      continue;
    }
    totalSegments += parsed.segmentCount;
    totalPoints += parsed.pointCount;
    for (const time of parsed.controlErrors) errors.push(`${label}: Bezier の制御点が区間の外にあります（t=${time}）。`);
    const times = parsed.points.map(([time]) => time);
    if (times.some((time, position) => position > 0 && !(time > times[position - 1]))) {
      errors.push(`${label}: キー時刻が昇順ではありません。`);
    }
    if (Math.abs(times[0]) > EPSILON) errors.push(`${label}: 最初のキーが t=0 ではありません。`);
    if (Math.abs(times[times.length - 1] - duration) > EPSILON) {
      errors.push(`${label}: 最後のキー（${times[times.length - 1]}）が Duration（${duration}）と一致しません。`);
    }
    const first = parsed.points[0][1];
    const last = parsed.points[parsed.points.length - 1][1];
    if (loop && Math.abs(last - first) > EPSILON) {
      errors.push(`${label}: ループの継ぎ目で値が一致しません（${first} → ${last}）。`);
    }
    if (curve.Target !== 'Parameter') continue;
    const entry = catalog.get(curve.Id);
    if (!entry) {
      errors.push(`${label}: このモデルに存在しないパラメータです。`);
      continue;
    }
    for (const [time, value] of parsed.points) {
      if (!(entry.min - EPSILON <= value && value <= entry.max + EPSILON)) {
        errors.push(`${label}: 値 ${value}（t=${time}）が範囲 [${entry.min}, ${entry.max}] の外です。`);
      }
    }
    if (!loop) {
      if (Math.abs(first - entry.default) > EPSILON) {
        errors.push(`${label}: 最初の値（${first}）が既定値（${entry.default}）に戻っていません。`);
      }
      if (Math.abs(last - entry.default) > EPSILON) {
        errors.push(`${label}: 最後の値（${last}）が既定値（${entry.default}）に戻っていません。`);
      }
    }
    // キー間の膨らみを実際の曲線で確かめる（Bezier は制御点次第で範囲を超え得る）。
    const span = times[times.length - 1] - times[0];
    const stepCount = Math.max(samples, Math.ceil(span * Number(meta.Fps || MOTION3_FPS)));
    for (let step = 0; step <= stepCount; step += 1) {
      const time = times[0] + span * (step / stepCount);
      const value = sampleCurve(curve, time);
      if (!(entry.min - 1e-3 <= value && value <= entry.max + 1e-3)) {
        errors.push(`${label}: キー間の値 ${round6(value)}（t=${round6(time)}）が範囲 [${entry.min}, ${entry.max}] の外です。`);
        break;
      }
    }
  }
  for (const [key, actual] of [['CurveCount', curves.length], ['TotalSegmentCount', totalSegments], ['TotalPointCount', totalPoints]]) {
    if (meta[key] !== actual) errors.push(`Meta.${key}=${meta[key]} ですが、実際は ${actual} です。`);
  }
  if ((meta.UserDataCount || 0) !== (Array.isArray(motion.UserData) ? motion.UserData.length : 0)) {
    errors.push('Meta.UserDataCount が UserData の件数と一致しません。');
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function defaultCatalogPath() {
  return path.join(PROJECT_ROOT, 'configs', 'live2d-parameters.json');
}

// モデルごとのパラメータ範囲を読み込む。指定が無ければ同梱のカタログを使う。
export function loadParameterCatalog(file = defaultCatalogPath()) {
  return normalizeParameters(readJson(file));
}

// PSD2Live の構造調査（structure-summary.json）から、そのモデルの
// パラメータ一覧だけを取り出してカタログにする。
export function catalogFromStructureSummary(summary) {
  const parameters = normalizeParameters((summary?.parameters || []).map((entry) => ({
    id: entry.id,
    min: entry.min,
    max: entry.max,
    default: entry.default,
  })));
  if (parameters.length === 0) throw new Error('構造調査に parameters がありません。');
  return { schemaVersion: 1, parameters };
}

// model3.json の Motions グループだけを差し替える（他のグループは保持）。
// 入力は変更せず、新しいオブジェクトを返す。
export function registerMotions(model3, entries, { group = 'Action' } = {}) {
  if (!model3 || typeof model3 !== 'object') throw new Error('model3.json の内容が不正です。');
  const next = structuredClone(model3);
  next.FileReferences ||= {};
  next.FileReferences.Motions ||= {};
  next.FileReferences.Motions[group] = entries.map((entry) => ({
    File: entry.File,
    Name: entry.Name,
    FadeInTime: entry.FadeInTime,
    FadeOutTime: entry.FadeOutTime,
  }));
  return next;
}

// 定義をまとめて .motion3.json へ書き出し、検証結果と登録用の一覧を
// manifest.json に残す。生成物は .still2rig-psd/ 配下（Git 管理外）へ置く。
export function writeMotionFiles({ definitions, parameters, outDir, fps = MOTION3_FPS, model3Path, group = 'Action' }) {
  if (!Array.isArray(definitions) || definitions.length === 0) throw new Error('モーション定義がありません。');
  const catalog = normalizeParameters(parameters);
  fs.mkdirSync(outDir, { recursive: true });
  const motions = [];
  for (const definition of definitions) {
    if (typeof definition?.name !== 'string' || !definition.name) throw new Error('各定義に name を指定してください。');
    const motion = buildMotion({
      duration: definition.duration,
      curves: definition.curves,
      loop: definition.loop === true,
      fps,
    });
    const validation = validateMotion(motion, { parameters: catalog });
    const file = `${definition.name}.motion3.json`;
    fs.writeFileSync(path.join(outDir, file), `${JSON.stringify(motion, null, 2)}\n`);
    motions.push({
      name: definition.name,
      label: definition.label || definition.name,
      file,
      description: definition.description || '',
      duration: motion.Meta.Duration,
      loop: motion.Meta.Loop,
      fadeIn: definition.fadeIn ?? 0.5,
      fadeOut: definition.fadeOut ?? 0.5,
      curveCount: motion.Meta.CurveCount,
      segmentCount: motion.Meta.TotalSegmentCount,
      pointCount: motion.Meta.TotalPointCount,
      ok: validation.ok,
      errors: validation.errors,
      warnings: validation.warnings,
    });
  }
  const valid = motions.filter((motion) => motion.ok);
  const registration = valid.map((motion) => ({
    File: motion.file,
    Name: motion.label,
    FadeInTime: motion.fadeIn,
    FadeOutTime: motion.fadeOut,
  }));
  const report = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    fps,
    outDir,
    motionCount: motions.length,
    validCount: valid.length,
    motions,
    registration,
    model3: null,
  };
  // --model3 を明示したときだけ、登録一覧を model3.json へ反映する。
  if (model3Path) {
    const next = registerMotions(readJson(model3Path), registration, { group });
    writeJson(model3Path, next);
    report.model3 = { file: model3Path, group, registered: registration.length };
  }
  writeJson(path.join(outDir, 'manifest.json'), report);
  return { ok: motions.every((motion) => motion.ok), ...report };
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

// 生成したモーションを人が確認できる形へまとめる。
// 開始値・終了値（再生前後の姿勢）と、400点サンプリングした実際の値域を返す。
export function summarizeMotion(motion, { parameters = [], samples = 400 } = {}) {
  const catalog = catalogMap(normalizeParameters(parameters));
  const validation = validateMotion(motion, { parameters });
  const meta = motion?.Meta || {};
  const duration = Number(meta.Duration || 0);
  const curves = (Array.isArray(motion?.Curves) ? motion.Curves : []).map((curve) => {
    let parsed;
    try {
      parsed = parseCurve(curve);
    } catch {
      return { id: curve?.Id ?? null, error: 'Segments を読めませんでした。' };
    }
    let sampledMin = Infinity;
    let sampledMax = -Infinity;
    for (let step = 0; step <= samples; step += 1) {
      const value = sampleCurve(curve, (duration * step) / samples);
      if (value < sampledMin) sampledMin = value;
      if (value > sampledMax) sampledMax = value;
    }
    const entry = catalog.get(curve.Id) || null;
    return {
      id: curve.Id,
      keys: parsed.points.length,
      start: round6(parsed.points[0][1]),
      end: round6(parsed.points[parsed.points.length - 1][1]),
      sampledMin: round3(sampledMin),
      sampledMax: round3(sampledMax),
      min: entry ? entry.min : null,
      max: entry ? entry.max : null,
      withinRange: entry ? entry.min - 1e-3 <= sampledMin && sampledMax <= entry.max + 1e-3 : null,
    };
  });
  return {
    duration,
    loop: meta.Loop === true,
    curveCount: curves.length,
    segmentCount: meta.TotalSegmentCount ?? 0,
    ok: validation.ok,
    errors: validation.errors,
    curves,
  };
}

// summarizeMotion の結果を、コンソールで読みやすい表にする。
export function formatMotionSummary(result) {
  const lines = [];
  for (const entry of result.files || []) {
    if (entry.error) {
      lines.push(`== ${entry.file}  (読めませんでした: ${entry.error})`);
      continue;
    }
    lines.push(
      `== ${path.basename(entry.file)}  ${entry.duration}s  Loop=${entry.loop}`
      + `  curves=${entry.curveCount}  segments=${entry.segmentCount}`,
    );
    for (const curve of entry.curves) {
      if (curve.error) {
        lines.push(`   ${curve.id ?? '(no id)'}  ${curve.error}`);
        continue;
      }
      const range = curve.min === null ? '' : `  range=[${curve.min}, ${curve.max}]${curve.withinRange ? '' : '  <- 範囲外'}`;
      lines.push(
        `   ${String(curve.id).padEnd(16)} keys=${String(curve.keys).padStart(2)}`
        + `  start=${String(curve.start).padStart(4)} end=${String(curve.end).padStart(4)}`
        + `  sampled=[${curve.sampledMin}, ${curve.sampledMax}]${range}`,
      );
    }
    if (!entry.ok) lines.push(`   ! ${entry.errors.join(' / ')}`);
  }
  return lines.join('\n');
}

// 引数はファイルでもディレクトリでもよい。ディレクトリなら直下の
// .motion3.json を全部まとめて対象にする（生成物一式を一括で確認するため）。
export function collectMotionFiles(inputs) {
  const files = [];
  for (const input of inputs) {
    let stat;
    try {
      stat = fs.statSync(input);
    } catch {
      throw new Error(`ファイルが見つかりません: ${input}`);
    }
    if (!stat.isDirectory()) {
      files.push(input);
      continue;
    }
    const found = fs.readdirSync(input)
      .filter((name) => name.endsWith('.motion3.json'))
      .sort()
      .map((name) => path.join(input, name));
    if (found.length === 0) throw new Error(`.motion3.json がありません: ${input}`);
    files.push(...found);
  }
  return files;
}

// CLI の `motion` サブコマンド。
//   catalog  : 構造調査 JSON からパラメータカタログを作る
//   build    : 定義から .motion3.json を生成して検証する
//   validate : 既存の .motion3.json を検証する
//   summary  : 検証に加えて、開始値・終了値・実際の値域を表で出す
export function motionCommand(positional = [], options = {}) {
  const [sub, ...rest] = positional;
  if (sub === 'catalog') {
    if (!rest[0] || !options.out) throw new Error('Usage: live2d4psd motion catalog STRUCTURE_SUMMARY.json --out FILE');
    const catalog = catalogFromStructureSummary(readJson(rest[0]));
    writeJson(options.out, catalog);
    return { ok: true, out: options.out, parameterCount: catalog.parameters.length };
  }
  if (sub === 'build') {
    const parameters = options.parameters ? loadParameterCatalog(options.parameters) : loadParameterCatalog();
    const definitions = options.definitions ? readJson(options.definitions) : MOTION_DEFINITIONS;
    const fps = options.fps === undefined ? MOTION3_FPS : Number(options.fps);
    if (!Number.isInteger(fps) || fps <= 0) throw new Error('--fps は正の整数で指定してください。');
    const outDir = options.out || path.join(PROJECT_ROOT, '.still2rig-psd', 'motions', timestampId());
    return writeMotionFiles({
      definitions,
      parameters,
      outDir,
      fps,
      model3Path: options.model3,
      group: options.group || 'Action',
    });
  }
  if (sub === 'validate') {
    if (rest.length === 0) throw new Error('Usage: live2d4psd motion validate FILE|DIR... [--parameters FILE]');
    const parameters = options.parameters ? loadParameterCatalog(options.parameters) : loadParameterCatalog();
    const files = collectMotionFiles(rest).map((file) => ({ file, ...validateMotion(readJson(file), { parameters }) }));
    return { ok: files.every((entry) => entry.ok), files };
  }
  if (sub === 'summary') {
    if (rest.length === 0) throw new Error('Usage: live2d4psd motion summary FILE|DIR... [--parameters FILE] [--samples 400]');
    const parameters = options.parameters ? loadParameterCatalog(options.parameters) : loadParameterCatalog();
    const samples = options.samples === undefined ? 400 : Number(options.samples);
    if (!Number.isInteger(samples) || samples < 2 || samples > 100000) {
      throw new Error('--samples は2以上100000以下の整数で指定してください。');
    }
    const files = collectMotionFiles(rest).map((file) => {
      try {
        return { file, ...summarizeMotion(readJson(file), { parameters, samples }) };
      } catch (error) {
        return { file, ok: false, error: error.message, curves: [] };
      }
    });
    return { ok: files.every((entry) => entry.ok), files };
  }
  throw new Error('Usage: live2d4psd motion catalog|build|validate|summary ...');
}
