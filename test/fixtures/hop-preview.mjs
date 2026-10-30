import fs from 'node:fs';
import path from 'node:path';

// 「動きの確認」ページのテスト用データ。画像の中身は使わないので 4x4 の単色 PNG を置く。
const FRAME_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR4nGM8oWHznwEJMCFziBMAAI74AjNFCRHOAAAAAElFTkSuQmCC',
  'base64',
);

export const HOP_PREVIEW_RECT = { mode: 'canvas_rect', left: -48, top: -96, width: 1376, height: 1442.8 };

// frames.json と rig/ のフレーム画像を持つセットを1つ作る。
export function hopPreviewFixture(root, {
  setId = 'hop',
  label = 'その場で弾む',
  floorCanvasY = 1259,
  frames = [
    { time: 0, name: 't0_00.png', offsetPx: 0, airPx: 0 },
    { time: 0.3, name: 't0_30.png', offsetPx: 72.5, airPx: 70 },
    { time: 1.15, name: 't1_15.png', offsetPx: 0, airPx: 0 },
  ],
  writeFrames = true,
} = {}) {
  const setDir = path.join(root, setId);
  fs.mkdirSync(path.join(setDir, 'rig'), { recursive: true });
  if (writeFrames) {
    for (const frame of frames) fs.writeFileSync(path.join(setDir, 'rig', frame.name), FRAME_PNG);
  }
  fs.writeFileSync(path.join(setDir, 'frames.json'), JSON.stringify({
    schemaVersion: 1,
    label,
    motion: 'hop',
    duration: frames[frames.length - 1]?.time ?? 0,
    modelCanvasSize: 1280,
    floorCanvasY,
    viewport: { headroom: 96, margin: 48, restRect: HOP_PREVIEW_RECT },
    frames,
  }, null, 2), 'utf8');
  return setDir;
}
