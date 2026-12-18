import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('./windowsGeminiCredentials.ps1', import.meta.url));

export function windowsGeminiCredentials() {
  if (process.platform !== 'win32') return null;
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  async function invoke(action) {
    try {
      const label = action === 'register' ? ['-Caption', 'Live2D4PSD — Gemini APIキー',
        '-Message', 'パスワード欄へGemini APIキーを貼り付けてください。このPCのWindows資格情報に保存します。'] : [];
      const { stdout } = await execute(shell, ['-NoProfile', '-NonInteractive', '-File', script, action, ...label], {
        encoding: 'utf8', windowsHide: true, timeout: action === 'register' ? 180000 : 15000, maxBuffer: 4096,
      });
      return stdout.trim();
    } catch {
      throw Object.assign(new Error('Windowsの資格情報を操作できませんでした。'), { status: 503 });
    }
  }
  return {
    async read() { return (await invoke('read')) || null; },
    async register() {
      const result = await invoke('register');
      if (result === 'invalid') throw Object.assign(new Error('貼り付けたAPIキーの形式を確認してください。'), { status: 400 });
      return result === 'saved';
    },
    async remove() { await invoke('remove'); },
  };
}
