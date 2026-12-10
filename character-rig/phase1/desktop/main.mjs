import { Application, Assets, MeshSimple, Sprite } from 'pixi.js';
import character from '../../fixtures/phase1/character.json';
import vectors from '../../fixtures/phase1/vectors.json';
import { createScene } from './scene.mjs';

const viewport = document.querySelector('#viewport');
const controls = document.querySelector('#controls');
const rotation = document.querySelector('#rotation');
const angle = document.querySelector('#angle');
const blink = document.querySelector('#blink');
const deform = document.querySelector('#deform');
const notice = document.querySelector('#notice');

async function start() {
  const assetUrls = import.meta.glob('../../fixtures/phase1/assets/*.png',
    { eager: true, query: '?url&no-inline', import: 'default' });
  const textures = new Map(await Promise.all(character.assets.map(async asset => {
    const texture = await Assets.load(assetUrls['../../fixtures/phase1/' + asset.path]);
    texture.source.scaleMode = 'nearest';
    return [asset.id, texture];
  })));

  const app = new Application();
  const scale = 8;
  await app.init({
    width: character.canvas.width * scale,
    height: character.canvas.height * scale,
    preference: 'webgl',
    backgroundAlpha: 0,
    antialias: false,
    autoStart: false,
  });
  app.stage.scale.set(scale);
  app.canvas.setAttribute('aria-label', '関節と表情のプレビュー');
  const scene = createScene(character);
  const nodes = new Map();

  function render(input) {
    const { draws } = scene.evaluate(input);
    for (const part of draws) {
      const texture = textures.get(part.assetId);
      let entry = nodes.get(part.id);
      if (!entry) {
        const sprite = new Sprite(texture);
        const mesh = part.mesh && new MeshSimple({
          texture,
          vertices: new Float32Array(part.mesh.positions.flat()),
          uvs: new Float32Array(part.mesh.uvs.flat()),
          indices: new Uint32Array(part.mesh.indices),
        });
        app.stage.addChild(sprite);
        if (mesh) {
          mesh.autoUpdate = false;
          app.stage.addChild(mesh);
        }
        entry = { sprite, mesh };
        nodes.set(part.id, entry);
      }
      const useMesh = Boolean(entry.mesh && deform.checked);
      entry.sprite.visible = !useMesh;
      entry.sprite.texture = texture;
      entry.sprite.alpha = part.opacity;
      entry.sprite.position.set(part.pose.x, part.pose.y);
      entry.sprite.rotation = part.pose.angle;
      if (entry.mesh) {
        entry.mesh.visible = useMesh;
        if (useMesh) {
          entry.mesh.texture = texture;
          entry.mesh.alpha = part.opacity;
          entry.mesh.vertices = new Float32Array(part.mesh.positions.flat());
        }
      }
    }
    app.render();
  }

  let input;
  const presets = vectors.samples.map(sample => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = sample.timeMs + ' ms';
    button.addEventListener('click', () => select(sample.input));
    document.querySelector('#presets').append(button);
    return { button, sample };
  });

  function select(next) {
    input = next;
    for (const { button, sample } of presets) {
      button.setAttribute('aria-pressed', String(
        next.rotationDeg === sample.input.rotationDeg && next.variantId === sample.input.variantId));
    }
    rotation.value = String(next.rotationDeg);
    angle.value = next.rotationDeg + '°';
    blink.checked = next.variantId === 'closed';
    render(next);
  }
  rotation.addEventListener('input', () => select({ ...input, rotationDeg: rotation.valueAsNumber }));
  blink.addEventListener('change', () => select({ ...input, variantId: blink.checked ? 'closed' : 'open' }));
  deform.addEventListener('change', () => render(input));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) render(input);
  });
  viewport.replaceChildren(app.canvas);
  select(vectors.samples[0].input);
  viewport.setAttribute('aria-busy', 'false');
  controls.disabled = false;
}

start().catch(error => {
  notice.textContent = 'プレビューを開けませんでした。WebGLが使える環境で再読み込みしてください。';
  if (!notice.isConnected) viewport.replaceChildren(notice);
  viewport.setAttribute('aria-busy', 'false');
  console.error(error);
});
