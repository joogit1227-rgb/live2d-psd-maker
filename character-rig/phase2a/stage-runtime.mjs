import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { validateAssetBytes, validateCharacter } from '../contract/validateCharacter.mjs';
import { base64ToBytes, imageType, maxFileBytes, runtimeKind } from './project.mjs';

const evidence = new URL('../../.still2rig-psd/phase2a-runtime/', import.meta.url);

export async function readRuntime(path) {
  if ((await stat(path)).size > maxFileBytes) throw new Error('Runtime file exceeds 256 MiB');
  const payload = JSON.parse(await readFile(path, 'utf8'));
  if (payload?.kind !== runtimeKind || payload.version !== 1) throw new Error('Unsupported runtime file');
  const errors = validateCharacter(payload.character);
  if (errors.length) throw new Error(errors.join('\n'));
  const expected = payload.character.assets.map(asset => asset.path).sort();
  if (JSON.stringify(Object.keys(payload.images ?? {}).sort()) !== JSON.stringify(expected)) {
    throw new Error('Missing or unexpected runtime images');
  }
  const images = new Map();
  for (const asset of payload.character.assets) {
    const bytes = base64ToBytes(payload.images[asset.path]);
    const problems = validateAssetBytes(asset, bytes);
    if (problems.length || imageType(bytes) !== 'image/png') throw new Error('Invalid PNG: ' + asset.id);
    images.set(asset.path, bytes);
  }
  return { character: payload.character, images };
}

async function main() {
  const { character, images } = await readRuntime(process.argv[2]);
  for (const [name, bytes] of images) {
    const path = new URL(name, evidence);
    await mkdir(new URL('.', path), { recursive: true });
    await writeFile(path, bytes);
  }
  await mkdir(new URL('./assets/', evidence), { recursive: true });
  await writeFile(new URL('character.json', evidence), JSON.stringify(character));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
