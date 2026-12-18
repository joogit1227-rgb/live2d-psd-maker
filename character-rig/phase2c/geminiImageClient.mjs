import { createHash } from 'node:crypto';
import { encodePngRgba } from '../../src/psd.mjs';
import { decodePngRgba } from '../phase2b/png.mjs';
import { generation, imageFormat, modelId } from './partPrompts.mjs';

const host = 'https://generativelanguage.googleapis.com/v1beta/';
export const apiRevision = '2026-05-20';
export const maxImageBytes = 16 * 1024 * 1024;
const maxPixels = 4096 * 4096;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const safeInt = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export async function readLimited(stream, limit) {
  let length = 0;
  const chunks = [];
  for await (const chunk of stream ?? []) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('画像データの容量が上限を超えました。'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export function checkedPng(data) {
  if (typeof data !== 'string' || data.length > 4 * Math.ceil(maxImageBytes / 3)) throw new Error('PNGの容量が上限を超えました。');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > maxImageBytes || bytes.toString('base64') !== data) throw new Error('画像データを読み込めません。');
  const image = decodePngRgba(bytes, { maxPixels, verifyCrc: true });
  if (image.width > 8192 || image.height > 8192) throw new Error('画像の幅または高さが上限を超えました。');
  return { ...image, sha256: digest(bytes) };
}

function requestError(status) {
  const messages = {
    400: 'モデルが画像または生成条件を受け付けませんでした。',
    401: 'APIキーを確認してください。',
    403: 'APIキー、モデルの権限、または請求設定を確認してください。',
    404: 'このキーで使用するモデルを確認できません。',
    429: 'Geminiの利用枠に達しました。',
  };
  return Object.assign(new Error(messages[status] ?? 'Geminiから結果を受け取れませんでした。'), { status });
}

function finalOutput(steps) {
  return (Array.isArray(steps) ? steps : []).flatMap(step =>
    step?.type === 'model_output' && Array.isArray(step.content) ? step.content : []);
}

function keepUnmasked(image, base, mask) {
  const { width, height, data } = base;
  const rgba = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      if (mask.data[index] === 0) continue;
      const sx = Math.floor((x + 0.5) * image.width / width);
      const sy = Math.floor((y + 0.5) * image.height / height);
      const source = (sy * image.width + sx) * 4;
      rgba.set(image.data.subarray(source, source + 4), index);
    }
  }
  const bytes = encodePngRgba({ width, height, data: rgba });
  return { width, height, data: rgba, sha256: digest(bytes), encoded: bytes.toString('base64') };
}

export function usageFrom(usage) {
  if (!usage || typeof usage !== 'object') return null;
  function modality(name) {
    const value = usage.output_tokens_by_modality?.find?.(item => item.modality === name);
    return safeInt(value?.tokens);
  }
  return { input: safeInt(usage.total_input_tokens), output: safeInt(usage.total_output_tokens),
    image: modality('image'), text: modality('text'), thought: safeInt(usage.total_thought_tokens) };
}

export function createGeminiImageClient(key, fetcher = globalThis.fetch) {
  async function request(route, init = {}, limit = 256 * 1024) {
    const response = await fetcher(host + route, {
      ...init, redirect: 'error', headers: { 'x-goog-api-key': key, ...init.headers },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw requestError(response.status);
    }
    return JSON.parse((await readLimited(response.body, limit)).toString('utf8'));
  }
  return {
    async check(signal) {
      const result = await request('models/' + modelId, { signal });
      return result.name === 'models/' + modelId;
    },
    async generate(job, task, signal) {
      const base = { type: 'image', mime_type: 'image/png', data: job.image };
      const input = [base];
      if (task.method === 'repair') {
        base.annotations = [{ type: 'image_metadata', reference_type: 'base_image' }];
        input.push({ type: 'image', mime_type: 'image/png', data: job.mask,
          annotations: [{ type: 'image_metadata', reference_type: 'mask' }] });
      }
      if (job.reference) {
        input.push({ type: 'image', mime_type: 'image/png', data: job.reference });
        input.push({ type: 'text', text: job.stage === 'split'
          ? '最初は完成原画、2枚目は分割してよい範囲を示す元パーツです。2枚目の透過範囲へ描き足さないでください。'
          : '最後の参照画像は部位の見た目を合わせるために使います。最初の画像の座標と姿勢に合わせます。' });
      }
      input.push({ type: 'text', text: task.prompt });
      const response = await request('interactions', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'Api-Revision': apiRevision },
        body: JSON.stringify({ model: modelId, store: false, input, generation_config: generation,
          response_format: { ...imageFormat, image_size: job.resolution,
            aspect_ratio: job.aspectRatio, background: task.method === 'decompose' ? 'auto' : 'transparent' } }),
      }, 52 * 1024 * 1024);
      const output = finalOutput(response.steps);
      const images = output.filter(item => item?.type === 'image'), usage = usageFrom(response.usage);
      if (response.status !== 'completed' || !images.length) {
        const message = output.filter(item => item?.type === 'text' && typeof item.text === 'string')
          .map(item => item.text).join(' ').replace(/\s+/gu, ' ').trim();
        const excerpt = message.length > 180 ? message.slice(0, 180) + '…' : message;
        return { images: [], usage, error: '画像が返りませんでした。' +
          (excerpt ? 'Geminiの回答：' + excerpt : '生成条件を確認してください。') };
      }
      const candidates = [];
      let rejected = 0;
      for (const [index, image] of images.entries()) {
        if ((task.method === 'decompose' && index >= 6) || image.mime_type !== 'image/png') { rejected++; continue; }
        try {
          let png = checkedPng(image.data);
          const expected = job.imageWidth / job.imageHeight;
          if (Math.abs(png.width / png.height / expected - 1) > 0.035) { rejected++; continue; }
          if (task.method === 'repair') png = keepUnmasked(png, checkedPng(job.image), checkedPng(job.mask));
          const { width, height, sha256, data } = png;
          let transparent = false, minX = width, minY = height, maxX = -1, maxY = -1;
          for (let i = 3; i < data.length; i += 4) {
            transparent ||= data[i] < 255;
            if (data[i] === 0) continue;
            const pixel = (i - 3) / 4, x = pixel % width, y = Math.floor(pixel / width);
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
          const alphaBounds = { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
          const background = task.method === 'decompose' && index === 0;
          if (maxX < 0 || (!transparent && !background)) { rejected++; continue; }
          candidates.push({ index, width, height, background, alphaBounds, data: png.encoded ?? image.data,
            source: { kind: 'gemini', model: modelId, template: task.template, sha256, inputSha256: job.inputSha256,
              requestImageSha256: digest(Buffer.from(job.image, 'base64')) } });
        } catch { rejected++; }
      }
      const incomplete = task.method === 'decompose' && images.length < 3;
      return { images: candidates, returned: images.length, usage, error: rejected || incomplete
        ? '一部の画像が透過・寸法・枚数の条件を満たしませんでした。' : null };
    },
  };
}
