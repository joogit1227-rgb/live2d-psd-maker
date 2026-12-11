import { Application, Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import { imagePoint, imageTransform } from './scene.mjs';
import { placeSprite } from './spritePlacement.mjs';
import { base64ToBytes, decodeImage } from '../../phase2a/project.mjs';

export async function createEditorCanvas(viewport, callbacks) {
  const app = new Application();
  await app.init({ preference: 'webgl', backgroundAlpha: 0, antialias: true, autoStart: false,
    width: viewport.clientWidth, height: viewport.clientHeight });
  viewport.append(app.canvas);
  app.canvas.setAttribute('aria-label', 'パーツを直接操作するキャンバス');
  const artwork = new Container();
  const content = new Container();
  const clip = new Graphics();
  const outline = new Graphics();
  const tile = document.createElement('canvas');
  tile.width = tile.height = 24;
  const context = tile.getContext('2d');
  context.fillStyle = '#e4e8eb';
  context.fillRect(0, 0, 24, 24);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 12, 12);
  context.fillRect(12, 12, 12, 12);
  const checker = new TilingSprite({ texture: Texture.from(tile), width: 1, height: 1 });
  artwork.addChild(checker, content, clip, outline);
  content.mask = clip;
  app.stage.addChild(artwork);
  const textures = new Map();
  const nodes = new Map();
  let state, assets, selected, handles = [], space = false, gesture;
  let zoom = 1, panX = 0, panY = 0;

  function redraw() {
    if (!state) return;
    const { width, height } = state.canvas;
    artwork.position.set(panX, panY);
    artwork.scale.set(zoom);
    checker.width = width;
    checker.height = height;
    checker.tileScale.set(1 / zoom);
    clip.clear().rect(0, 0, width, height).fill(0xffffff);
    outline.clear();
    const active = state.parts.find(part => part.id === selected && part.visible && !part.locked);
    handles = [];
    if (active) {
      const asset = assets[active.assetId];
      const draw = imageTransform(active);
      const corners = [[0, 0], [asset.width, 0], [asset.width, asset.height], [0, asset.height]]
        .map(([x, y]) => imagePoint(draw, x, y));
      const [right, top] = imagePoint(draw, asset.width / 2, 0);
      const rotation = [right + Math.sin(draw.pose.angle) * 24 / zoom, top - Math.cos(draw.pose.angle) * 24 / zoom];
      outline.poly(corners.flat()).stroke({ color: 0x267da2, width: 1.5 / zoom });
      outline.moveTo(right, top).lineTo(...rotation).stroke({ color: 0x267da2, width: 1.5 / zoom });
      handles = [{ kind: 'scale', point: corners[2] }, { kind: 'rotation', point: rotation },
        { kind: 'pivot', point: [active.x, active.y] }];
      for (const { kind, point } of handles) {
        outline.circle(...point, 5 / zoom).fill(kind === 'pivot' ? 0xe79b36 : 0xffffff)
          .stroke({ color: 0x15556d, width: 1.5 / zoom });
      }
    }
    app.render();
    callbacks.zoom(zoom);
  }

  async function prepare(images) {
    const decoded = [];
    try {
      for (const asset of images) {
        if (textures.get(asset.id)?.sha256 === asset.sha256) continue;
        const image = await decodeImage(base64ToBytes(asset.data), asset.mime);
        decoded.push([asset.id, { image, texture: Texture.from(image), sha256: asset.sha256 }]);
      }
      for (const [id, entry] of decoded) {
        const previous = textures.get(id);
        if (previous) { previous.texture.destroy(true); previous.image.close(); }
        textures.set(id, entry);
      }
    } catch (error) {
      for (const [, entry] of decoded) { entry.texture.destroy(true); entry.image.close(); }
      throw error;
    }
  }

  function render(next, projectAssets, selection) {
    state = next;
    assets = projectAssets;
    selected = selection;
    const original = next.original?.visible && { ...next.original, id: 'original' };
    const layers = next.parts.filter(part => part.visible && part.opacity > 0);
    if (original) layers[original.layer === 'back' ? 'unshift' : 'push'](original);
    const wanted = new Set(layers.map(layer => layer.id));
    for (const [id, sprite] of nodes) {
      if (!wanted.has(id)) { sprite.destroy(); nodes.delete(id); }
    }
    layers.forEach((layer, index) => {
      const entry = textures.get(layer.assetId);
      if (!entry) return;
      let sprite = nodes.get(layer.id);
      if (!sprite) {
        sprite = new Sprite(entry.texture);
        nodes.set(layer.id, sprite);
        content.addChild(sprite);
      }
      sprite.texture = entry.texture;
      const transform = layer.id === 'original'
        ? { pose: { x: 0, y: 0, angle: 0 }, scaleX: 1, scaleY: 1 }
        : imageTransform(layer);
      placeSprite(sprite, { ...transform, opacity: layer.opacity });
      content.setChildIndex(sprite, Math.min(index, content.children.length - 1));
    });
    for (const [id, entry] of textures) {
      if (!Object.hasOwn(projectAssets, id)) {
        entry.texture.destroy(true);
        entry.image.close();
        textures.delete(id);
      }
    }
    redraw();
  }

  function center(nextZoom) {
    if (!state) return;
    zoom = nextZoom;
    panX = (app.screen.width - state.canvas.width * zoom) / 2;
    panY = (app.screen.height - state.canvas.height * zoom) / 2;
    redraw();
  }
  function fit() {
    if (state) center(Math.max(0.005, Math.min((app.screen.width - 36) / state.canvas.width,
      (app.screen.height - 36) / state.canvas.height, 8)));
  }

  function localPoint(part, x, y) {
    const { pose, scaleX, scaleY } = imageTransform(part);
    const dx = x - pose.x, dy = y - pose.y;
    const c = Math.cos(pose.angle), s = Math.sin(pose.angle);
    return [(dx * c + dy * s) / scaleX, (-dx * s + dy * c) / scaleY];
  }

  function position(event) {
    const box = app.canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }
  const toArt = ([x, y]) => [(x - panX) / zoom, (y - panY) / zoom];

  app.canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const screen = position(event);
    const point = toArt(screen);
    zoom = Math.max(0.005, Math.min(16, zoom * Math.exp(-event.deltaY * 0.0015)));
    panX = screen[0] - point[0] * zoom;
    panY = screen[1] - point[1] * zoom;
    redraw();
  }, { passive: false });

  window.addEventListener('keydown', event => {
    if (event.code === 'Space' && !event.target.closest?.('button,input,select,textarea,dialog,[contenteditable]')) {
      event.preventDefault();
      space = true;
      app.canvas.style.cursor = 'grab';
    }
  });
  function releaseSpace() { space = false; app.canvas.style.cursor = ''; }
  window.addEventListener('keyup', event => { if (event.code === 'Space') releaseSpace(); });
  window.addEventListener('blur', releaseSpace);

  app.canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !state || gesture || callbacks.busy()) return;
    const screen = position(event);
    const point = toArt(screen);
    if (space) {
      gesture = { kind: 'pan', id: event.pointerId, screen, panX, panY };
    } else {
      const handle = handles.find(item => Math.hypot(item.point[0] - point[0], item.point[1] - point[1]) <= 8 / zoom);
      const hit = handle ? state.parts.find(part => part.id === selected) : state.parts.findLast(part => {
        if (part.locked || !part.visible || !part.opacity) return false;
        const [x, y] = localPoint(part, ...point);
        const asset = assets[part.assetId];
        return x >= 0 && y >= 0 && x < asset.width && y < asset.height;
      });
      callbacks.select(hit?.id ?? null);
      if (!hit) return;
      gesture = { kind: handle?.kind ?? 'move', id: event.pointerId, hit, point };
    }
    app.canvas.setPointerCapture(event.pointerId);
  });

  app.canvas.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    const screen = position(event);
    if (gesture.kind === 'pan') {
      panX = gesture.panX + screen[0] - gesture.screen[0];
      panY = gesture.panY + screen[1] - gesture.screen[1];
      redraw();
      return;
    }
    const [x, y] = toArt(screen);
    const { hit, point, kind } = gesture;
    let change;
    if (kind === 'move') change = { x: hit.x + x - point[0], y: hit.y + y - point[1] };
    if (kind === 'pivot') {
      const [pivotX, pivotY] = localPoint(hit, ...localTarget(point, hit, x, y));
      change = { pivotX, pivotY };
    }
    if (kind === 'rotation') {
      const delta = Math.atan2(y - hit.y, x - hit.x) - Math.atan2(point[1] - hit.y, point[0] - hit.x);
      change = { rotationDeg: ((hit.transform.rotationDeg + delta * 180 / Math.PI + 540) % 360) - 180 };
    }
    if (kind === 'scale') {
      const [ax, ay] = localPoint(hit, ...point);
      const [bx, by] = localPoint(hit, x, y);
      const clamp = value => Math.min(10000, Math.max(1e-6, value));
      change = {
        scaleX: ax === hit.pivotX ? hit.transform.scaleX : clamp(hit.transform.scaleX * (bx - hit.pivotX) / (ax - hit.pivotX)),
        scaleY: ay === hit.pivotY ? hit.transform.scaleY : clamp(hit.transform.scaleY * (by - hit.pivotY) / (ay - hit.pivotY)),
      };
    }
    callbacks.preview(hit, change);
  });

  function localTarget(start, hit, x, y) { return [hit.x + x - start[0], hit.y + y - start[1]]; }
  function end(event) {
    if (gesture?.id !== event.pointerId) return;
    const completed = gesture.kind !== 'pan' && event.type === 'pointerup';
    gesture = null;
    callbacks.finish(completed);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) app.canvas.addEventListener(type, end);
  new ResizeObserver(() => {
    app.renderer.resize(viewport.clientWidth, viewport.clientHeight);
    redraw();
  }).observe(viewport);
  return { prepare, render, fit, actual: () => center(1) };
}
