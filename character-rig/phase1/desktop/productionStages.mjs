export const productionStages = [
  { id: 'materials', work: 'materials', name: '原画・素材取り込み', level: 'required',
    purpose: '制作に使う絵を読み込みます。全体の絵は下絵に、分割済みの画像はパーツとして使えます。',
    before: 'キャンバスに絵がありません。', after: '制作に使う絵を確認できます。' },
  { id: 'parts', work: 'materials', name: 'パーツ作成', level: 'required',
    purpose: '腕や脚など、別々に動かす部分を独立した絵にします。分割済みなら、取り込んだパーツを使えます。',
    before: '全体が1枚の下絵です。', after: '腕や脚を左の一覧から別々に選べます。' },
  { id: 'bones', work: 'bones', name: '骨格設定', level: 'rig',
    purpose: '肩・肘・膝など、どこを中心に曲げるかを絵に合わせて決めます。',
    before: '絵の上に関節がありません。', after: '肩や肘の位置に、動かすための目印が付きます。' },
  { id: 'binding', work: 'binding', name: 'パーツとボーンの割り当て', level: 'rig',
    purpose: 'どの絵がどの骨について動くかを決めます。たとえば前腕の絵を、前腕の骨につなぎます。',
    before: '骨を回しても、つないでいない絵はその場に残ります。', after: '骨を回すと、つないだ絵も一緒に動きます。' },
  { id: 'ik', work: 'pose', name: 'IK設定', level: 'recommended',
    purpose: '手首や足首をつかんで動かすと、腕や脚の途中の関節も一緒に曲がります。',
    before: '上腕・前腕などの骨を1本ずつ回します。', after: '手首を動かして肘の曲がり方を試せます。' },
  { id: 'mesh', work: 'mesh', name: 'メッシュ・ウェイト設定', level: 'optional',
    purpose: '1枚の袖や脚の絵を、肘や膝の周りでなめらかに曲げられるようにします。',
    before: '絵がまとまった形のまま動きます。', after: '同じ絵の中で、関節の周りだけを曲げられます。' },
  { id: 'poses', work: 'pose', name: 'ポーズ作成', level: 'recommended',
    purpose: '立ち姿や手を上げた姿勢を作り、後から選んで使えるようにします。',
    before: '基準の立ち姿だけがあります。', after: 'よく使う姿勢を選んで呼び出せます。' },
  { id: 'hair', name: '髪の揺れ設定', level: 'optional', future: true, purpose: '体の動きに合わせて髪を揺らします。' },
  { id: 'expression', name: '表情設定', level: 'optional', future: true, purpose: '目や口の見え方を変え、表情を作ります。' },
  { id: 'motion', name: 'モーション作成', level: 'optional', future: true,
    purpose: '姿勢を時間に沿って並べ、手を振るような一連の動きを作ります。' },
  { id: 'export', work: 'export', name: 'Flutter用書き出し', level: 'required',
    purpose: '作ったキャラクターをFlutter試験アプリで表示するためのファイルを作ります。',
    before: '編集中のプロジェクトがあります。', after: '試験アプリで開くためのファイルが作られます。' },
];

export function productionProgress(data, { invalidPoses, exportMatches, notices }) {
  const { original, parts, bones, assigned, unassigned, meshCount, weightedCount, chains, poses, canExport } = data;
  const hasArt = Boolean(original || parts.length), hasParts = parts.length > 0, hasBones = bones.length > 0;
  const usable = chains.filter(chain => !chain.reason && chain.b?.visible).length;
  const count = (value, unit) => value + unit;
  const status = (kind, summary, detail, prerequisite) => ({ kind, summary, detail, prerequisite });
  const setup = (ready, summary, detail, prerequisite) => status(ready ? 'done' : 'unset', summary, detail, prerequisite);
  const partial = (review, ready, summary, detail, prerequisite) =>
    status(review ? 'review' : ready ? 'done' : 'unset', summary, detail, prerequisite);

  return {
    materials: setup(hasArt, hasParts ? count(parts.length, '枚のパーツ') : original ? '下絵のみ' : '未取り込み',
      hasArt ? original ? hasParts ? '原画とパーツを読み込み済みです。' : '下絵があります。動かす絵は「パーツ作成」で用意します。'
        : '分割済みの画像を使えます。' : '原画か、分割済みのPNG・WebP画像を読み込みます。'),
    parts: setup(hasParts, hasParts ? count(parts.length, '枚のパーツ') : '未設定',
      hasParts ? parts.length + '枚のパーツをレイヤー一覧から選べます。'
        : original ? '原画から動かしたい部分を切り出してください。' : '原画を開くか、分割済みの画像を追加してください。',
      !hasArt ? 'materials' : undefined),
    bones: setup(hasBones, hasBones ? count(bones.length, '本のボーン') : '未設定',
      hasBones ? bones.length + '本のボーンが入っています。必要に応じて位置を調整できます。'
        : '骨格を置くと、腕や脚を動かすための関節を用意できます。'),
    binding: partial(Boolean(assigned && unassigned), hasParts && hasBones && unassigned === 0,
      !hasParts || !hasBones ? '前提不足' : assigned ? assigned + '枚設定済み・未設定 ' + unassigned + '枚'
        : unassigned ? '未割り当て ' + unassigned + '枚' : '割り当て対象外',
      !hasParts ? '動かせるパーツを用意してください。' : !hasBones ? '絵をつなぐ先の骨格を置いてください。'
        : unassigned ? 'まだ骨について動く設定のないパーツが' + unassigned + '枚あります。'
          : assigned ? '選んだ絵を骨について動かせる状態です。' : '固定したまま使う絵だけが選ばれています。',
      !hasParts ? 'parts' : !hasBones ? 'bones' : undefined),
    ik: partial(hasBones && usable > 0 && usable < chains.length, usable > 0,
      hasBones ? 'IK ' + usable + 'か所' : '骨格が必要',
      usable ? '手足をつかんで動かせる場所が' + usable + 'か所あります。' : '手足の操作には対応する骨のつながりが必要です。',
      usable === 0 ? 'bones' : undefined),
    mesh: partial((meshCount > weightedCount) || notices.some(notice => notice.task === 'mesh'), weightedCount > 0,
      !hasParts || !hasBones ? '前提不足' : meshCount ? meshCount + '枚設定・複数ボーン ' + weightedCount + '枚'
        : '未設定（必要な場合）',
      !hasParts ? 'まず曲げたいパーツを用意してください。' : !hasBones ? '曲げるための骨格を用意してください。'
        : meshCount > weightedCount ? (meshCount - weightedCount) + '枚は格子を作成済みです。曲げる場合は骨の影響を配分します。'
          : weightedCount ? weightedCount + '枚で複数の骨に影響を配分済みです。'
            : '袖や脚を1枚の絵のまま曲げたい場合に設定します。',
      !hasParts ? 'parts' : !hasBones ? 'bones' : undefined),
    poses: partial(poses > 0 && (!invalidPoses || invalidPoses.length > 0), poses > 0 && hasBones,
      hasBones ? 'ポーズ ' + poses + '件' : '骨格が必要',
      !hasBones ? '姿勢を付ける骨格を置いてください。'
        : invalidPoses?.length ? '今の骨格と合わない保存ポーズが' + invalidPoses.length + '件あります。'
          : poses && !invalidPoses ? '保存ポーズが今の骨格と合っているか確認しています。'
            : poses ? poses + '件の姿勢を使えます。' : '動きを試し、残したい姿勢ができたら名前を付けて保存できます。',
      !hasBones ? 'bones' : undefined),
    export: setup(exportMatches, exportMatches ? '現内容の出力を開始済み' : canExport ? '書き出し可' : '編集用の保存可',
      exportMatches ? '現在の内容でダウンロードを開始しました。' : canExport ? 'Flutter用のファイルを作れます。'
        : 'Flutter用に書き出す絵を用意してください。', !canExport ? 'parts' : undefined),
  };
}

export function stageLevel(stage, goal) {
  if (stage.level === 'rig') return goal === 'rig' ? 'required' : 'optional';
  if (stage.level === 'recommended' && goal !== 'rig') return 'optional';
  return stage.level;
}

export function nextProductionStage(progress, goal) {
  const unfinished = productionStages.find(stage => stage.id !== 'export' && stageLevel(stage, goal) === 'required' &&
    progress[stage.id].kind !== 'done');
  if (unfinished) return unfinished.id;
  if (goal === 'rig' && progress.poses.kind === 'unset') return 'poses';
  return progress.export.kind !== 'done' ? 'export' : null;
}

export function stageEntry(progress, id) {
  while (progress[id].prerequisite) id = progress[id].prerequisite;
  return id;
}
