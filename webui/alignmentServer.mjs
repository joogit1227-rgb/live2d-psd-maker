import fs from 'node:fs';
import path from 'node:path';
import { ALIGNMENTS_ROOT, alignmentImage, createAlignment, listAlignments, loadAlignment, saveAlignment } from '../src/expressionAlignment.mjs';
import { exportExpressionPsd, expressionExportFile } from '../src/expressionPsd.mjs';

const root = process.env.LIVE2D4PSD_ALIGNMENTS_ROOT
  ? path.resolve(process.env.LIVE2D4PSD_ALIGNMENTS_ROOT) : ALIGNMENTS_ROOT;

function json(response, value, status = 200) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(value));
}

async function body(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk.toString('utf8');
    if (Buffer.byteLength(text) > 65536) throw new Error('保存データが大きすぎます。');
  }
  return JSON.parse(text || '{}');
}

export async function alignmentMiddleware(request, response, next) {
  const url = new URL(request.url || '/', 'http://localhost');
  if (!url.pathname.startsWith('/api/alignments')) return next();
  try {
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (segments[1] !== 'alignments') return next();
    if (request.method === 'POST') {
      // Mutations require the same origin and an explicit JSON request, also without Origin.
      const origin = request.headers.origin;
      if ((origin && new URL(origin).host !== request.headers.host)
          || !request.headers['content-type']?.startsWith('application/json')) {
        return json(response, { error: '同じ画面から保存してください。' }, 403);
      }
      const patch = await body(request);
      if (segments.length === 2) return json(response, createAlignment({ root }), 201);
      if (segments.length === 3) return json(response, saveAlignment(segments[2], patch, { root }));
      if (segments.length === 4 && segments[3] === 'exports') {
        if (!Number.isInteger(patch.expectedRevision) || patch.expectedRevision < 0) throw new Error('保存済みの調整値を再読込してください。');
        const result = exportExpressionPsd(segments[2], { root, expectedRevision: patch.expectedRevision });
        if (!result.ok) return json(response, { error: result.error }, 400);
        return json(response, { exportId: result.exportId, revision: result.revision, layerCount: result.layerCount, sha256: result.sha256 }, 201);
      }
    }
    if (request.method === 'GET') {
      if (segments.length === 2) return json(response, listAlignments({ root }));
      if (segments.length === 3) return json(response, loadAlignment(segments[2], { root }));
      if (segments[3] === 'exports' && segments.length === 6) {
        const resource = segments[5];
        const file = expressionExportFile(segments[2], segments[4], { root,
          ...(resource === 'psd' ? {} : { artifact: resource }) });
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Type', resource === 'psd' ? 'application/octet-stream' : file.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
        if (resource === 'psd') response.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`);
        const stream = fs.createReadStream(file);
        stream.on('error', () => response.destroy());
        stream.pipe(response);
        return;
      }
      if (segments[3] === 'image' && segments.length > 4) {
        const file = alignmentImage(segments[2], segments.slice(4).join('/'), { root });
        response.setHeader('Content-Type', file.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
        response.setHeader('Cache-Control', 'no-store');
        const stream = fs.createReadStream(file);
        stream.on('error', () => { response.destroy(); });
        stream.pipe(response);
        return;
      }
    }
    json(response, { error: '対応していない操作です。' }, 404);
  } catch (error) {
    json(response, { error: error instanceof Error ? error.message : '処理に失敗しました。' }, 400);
  }
}
