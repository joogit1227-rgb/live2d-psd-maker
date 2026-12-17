import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localEnvironment } from '../../src/local.mjs';

const endpoint = '/api/character-rig/pose';
const maxBytes = 32 * 1024 * 1024;
const worker = fileURLToPath(new URL('../../scripts/rig_pose_landmarks.py', import.meta.url));
const model = fileURLToPath(new URL('../../.still2rig-psd/models/dw-ll_ucoco_384.onnx', import.meta.url));

function reply(response, code, body) {
  if (response.destroyed) return;
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

export function localPoseEndpoint() {
  let active = false;
  const install = server => {
    server.middlewares.use(async (request, response, next) => {
      if (request.url !== endpoint) return next();
      const host = request.headers.host ?? '';
      const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
      const origin = request.headers.origin;
      if (!local || !loopback || (origin !== 'http://' + host && !(request.method === 'GET' && !origin))) {
        return reply(response, 403, { status: 'unavailable' });
      }
      if (request.method === 'GET') {
        return reply(response, 200, { available: existsSync(localEnvironment().python) && existsSync(model) });
      }
      if (request.method !== 'POST' || !['image/png', 'image/webp'].includes(request.headers['content-type'])) {
        return reply(response, 415, { status: 'unsupported' });
      }
      if (Number(request.headers['content-length']) > maxBytes) return reply(response, 413, { status: 'unsupported' });
      const { python } = localEnvironment();
      if (!existsSync(python) || !existsSync(model)) return reply(response, 503, { status: 'unavailable' });
      if (active) return reply(response, 429, { status: 'busy' });
      active = true;
      try {
        const chunks = [];
        let length = 0;
        for await (const chunk of request) {
          length += chunk.length;
          if (length > maxBytes) return reply(response, 413, { status: 'unsupported' });
          chunks.push(chunk);
        }
        const result = await new Promise((resolve, reject) => {
          const child = execFile(python, ['-B', worker], { timeout: 20000, maxBuffer: 64 * 1024, windowsHide: true },
            (error, stdout) => error ? reject(error) : resolve(stdout));
          // Completion is reported by execFile, including an early worker exit.
          child.stdin.on('error', () => {});
          child.stdin.end(Buffer.concat(chunks, length));
        });
        reply(response, 200, JSON.parse(result));
      } catch {
        reply(response, 422, { status: 'undetected' });
      } finally {
        active = false;
      }
    });
  };
  return { name: 'local-character-rig-pose', configureServer: install, configurePreviewServer: install };
}
