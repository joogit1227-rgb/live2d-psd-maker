import { Application, Container, Graphics, MeshSimple, Rectangle, Sprite, Texture, TilingSprite } from 'pixi.js';
import { imagePoint, imageTransform } from './scene.mjs';
import { placeSprite } from './spritePlacement.mjs';
import { base64ToBytes, decodeImage } from '../../phase2a/project.mjs';
import { croppedPlacement, imageLocalPoint, maskBounds, renderMask, tileSize, unite } from '../../phase3a/mask.mjs';
import { maskCanvas, paintMask } from '../../phase3a/bitmap.mjs';
import { evaluateBones, orderBones } from '../../phase4/rig.mjs';
import { meshWarnings, prepareSkin, skinVertices } from '../../phase6/mesh.mjs';

function partSkin(mesh, part, rest) {
  const draw = imageTransform(part);
  return prepareSkin(mesh, vertex => imagePoint(draw, vertex.x, vertex.y), rest);
}

function meshNode(texture, skin) {
  const node = new MeshSimple({ texture, vertices: skin.positions, uvs: skin.uvs, indices: skin.indices });
  node.autoUpdate = false;
  return node;
}

function destroyNode(node) {
  const geometry = node instanceof MeshSimple ? node.geometry : null;
  node.destroy();
  geometry?.destroy();
}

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
  const maskedTextures = new Map();
  const usedMasks = new Set();
  const drawnRects = new Map();
  const drawnSkins = new Map();
  let restBones, restWorld, meshDisplay;
  const measure = new URLSearchParams(location.search).has('measure');
  let renderCount = 0;
  let tool, maskData, state, assets, selected, handles = [], space = false, overCanvas = false, gesture;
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
    if (active && (!tool || tool.mode === 'place')) {
      const asset = assets[active.assetId];
      const { x, y, width, height } = drawnRects.get(active.id) ?? { x: 0, y: 0, ...asset };
      const draw = imageTransform(active);
      const corners = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
        .map(([x, y]) => imagePoint(draw, x, y));
      const [right, top] = imagePoint(draw, x + width / 2, y);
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
    if (tool?.points?.length) {
      outline.poly(tool.points.flat(), Boolean(tool.closed))
        .stroke({ color: 0x007fa8, width: 2 / zoom });
      for (const [i, point] of tool.points.entries()) {
        outline.circle(...point, 4 / zoom).fill(i === tool.vertex ? 0xffab4c : 0xffffff)
          .stroke({ color: 0x146883, width: 1.5 / zoom });
      }
    }
    if (tool?.reviewPoint) {
      outline.circle(...tool.reviewPoint, 9 / zoom).stroke({ color: 0x253944, width: 4 / zoom });
      outline.circle(...tool.reviewPoint, 9 / zoom).stroke({ color: 0xffcf61, width: 2 / zoom });
    }
    if (tool?.brush?.length) {
      outline.poly(tool.brush.flat(), true).stroke({ color: 0x007fa8, width: 2 / zoom });
    }
    if (tool?.mode === 'rig') {
      const guide = (from, to, color, snapped = false) => {
        outline.moveTo(...from).lineTo(...to)
          .stroke({ color: 0x302938, width: (snapped ? 4 : 3) / zoom, alpha: 0.7 });
        outline.moveTo(...from).lineTo(...to)
          .stroke({ color: snapped ? 0x81efd8 : color, width: (snapped ? 2 : 1) / zoom });
      };
      if (tool.axis != null) {
        guide([tool.axis, 0], [tool.axis, height], 0xdd91f4);
      }
      if (tool.groundY != null) guide([0, tool.groundY], [width, tool.groundY], 0xe6c0ff);
      if (tool.poseLimitArc) {
        const { center: { x, y }, min, max, angle } = tool.poseLimitArc;
        const r = 32 / zoom, rad = Math.PI / 180;
        if (max - min >= 360) outline.circle(x, y, r);
        else outline.arc(x, y, r, angle + min * rad, angle + max * rad);
        outline.stroke({ color: 0xffbd81, width: 3 / zoom });
      }
      if (tool.ikGuide) {
        const { base, joint, end, inner, outer, direction } = tool.ikGuide;
        for (const radius of [inner, outer]) {
          if (radius > 0) outline.circle(...base, radius).stroke({ color: 0xf8cf89, width: 1.5 / zoom, alpha: 0.65 });
        }
        outline.moveTo(...base).lineTo(...joint).lineTo(...end)
          .stroke({ color: 0x81efd8, width: 6 / zoom, alpha: 0.7 });
        let dx = end[0] - base[0], dy = end[1] - base[1];
        if (Math.hypot(dx, dy) < 1e-6) {
          dx = joint[0] - base[0];
          dy = joint[1] - base[1];
        }
        const angle = Math.atan2(dy, dx);
        const along = [Math.cos(angle) / zoom, Math.sin(angle) / zoom];
        const normal = [along[1] * direction, -along[0] * direction];
        const tip = joint.map((value, index) => value + normal[index] * 20);
        const wing = sign => tip.map((value, index) => value - normal[index] * 6 + along[index] * sign * 4);
        outline.moveTo(...joint).lineTo(...tip).moveTo(...wing(-1)).lineTo(...tip).lineTo(...wing(1))
          .stroke({ color: 0x302938, width: 4 / zoom });
        outline.moveTo(...joint).lineTo(...tip).moveTo(...wing(-1)).lineTo(...tip).lineTo(...wing(1))
          .stroke({ color: 0x81efd8, width: 2 / zoom });
      }
      if (tool.guideY != null) {
        guide([0, tool.guideY], [width, tool.guideY], 0xf3baff, tool.snapped.y === 'opposite');
      }
      const midpointRing = (x, y, color, radius) => {
        outline.circle(x, y, radius / zoom).stroke({ color: 0x302938, width: 3 / zoom });
        outline.circle(x, y, radius / zoom).stroke({ color, width: 1.5 / zoom });
      };
      for (const [x, y] of tool.otherMidpoints) midpointRing(x, y, 0xffd48c, 9);
      if (tool.midpoint) {
        const [x, y] = tool.midpoint, { x: snapX, y: snapY } = tool.snapped;
        guide([0, y], [width, y], 0xffd48c, snapY === 'midpoint' || (snapY === 'opposite' && y === tool.guideY));
        guide([x, 0], [x, height], 0xffd48c, snapX === 'midpoint');
        midpointRing(x, y, snapX === 'midpoint' || snapY === 'midpoint' ? 0x81efd8 : 0xffd48c, 10);
      }
      if (tool.pickPoint) {
        outline.circle(...tool.pickPoint, 5 / zoom).fill(0xffd48c).stroke({ color: 0x302938, width: 1.5 / zoom });
      }
      for (const point of tool.fitPoints ?? []) {
        outline.circle(...point, 6 / zoom).fill(0xffd48c).stroke({ color: 0x302938, width: 2 / zoom });
      }
      for (const part of state.parts) {
        if (!tool.highlighted.has(part.id) || !part.visible) continue;
        const size = assets[part.assetId], rect = drawnRects.get(part.id) ?? { x: 0, y: 0, width: size.width, height: size.height };
        const matrix = imageTransform(part), { x, y, width, height } = rect;
        outline.poly([[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
          .flatMap(point => imagePoint(matrix, ...point))).stroke({ color: 0x62ccd7, width: 1 / zoom, alpha: 0.65 });
      }
      for (const line of tool.lines) {
        const selectedLine = line.bone.id === tool.selected;
        const color = line.bone.locked ? 0xb1afb6 : selectedLine ? 0xffca71 : 0x50c2e4;
        if (selectedLine && line.parent) {
          outline.moveTo(...line.parent).lineTo(...line.start).stroke({ color, alpha: tool.alpha * 0.45, width: 1 / zoom });
        }
        outline.moveTo(...line.start).lineTo(...line.end).stroke({ color, alpha: tool.alpha, width: (selectedLine ? 3 : 2) / zoom });
        if (tool.operation === 'pose') {
          outline.circle(...line.start, (selectedLine ? 5 : 3) / zoom).fill({ color, alpha: tool.alpha });
          if (selectedLine) outline.circle(...line.end, 5 / zoom).stroke({ color, alpha: tool.alpha, width: 2 / zoom });
        }
      }
      const priority = joint => joint.key === tool.activeJoint ? 2 : joint.key === tool.hovered ? 1 : 0;
      for (const joint of [...tool.joints].sort((a, b) => priority(a) - priority(b))) {
        const active = joint.key === tool.activeJoint;
        const hover = joint.key === tool.hovered;
        const snapped = active && (tool.snapped.x || tool.snapped.y);
        const color = joint.line.bone.locked ? 0xb1afb6 : active ? snapped ? 0x81efd8 : 0xffca71 :
          joint.key === tool.paired ? 0xdd91f4 : hover ? 0x81efd8 : joint.estimated ? 0xbf9bf4 : 0xe8fbff;
        outline.circle(...joint.point, (active ? 7 : hover ? 7.5 : 5.5) / zoom).fill({ color, alpha: tool.alpha })
          .stroke({ color: 0x12617b, alpha: tool.alpha, width: (hover ? 2.5 : 1.5) / zoom });
      }
      function diamond([x, y], radius, fill, stroke, width = 2) {
        const r = radius / zoom;
        outline.poly([x, y - r, x + r, y, x, y + r, x - r, y]);
        if (fill !== null) outline.fill(fill);
        outline.stroke({ color: stroke, width: width / zoom });
      }
      const solution = tool.ikDrag;
      if (solution && !solution.reachable) {
        guide(solution.reached, solution.target, 0xff9683);
        diamond(solution.target, 9, null, 0xff9683);
      }
      const handles = tool.ikHandles ?? [];
      const waist = handles.find(handle => handle.key === 'pelvis');
      if (waist && tool.waistRequest) {
        guide(waist.point, tool.waistRequest, 0xff9683);
        const [x, y] = tool.waistRequest;
        const r = 9 / zoom;
        outline.rect(x - r, y - r, 2 * r, 2 * r).stroke({ color: 0xff9683, width: 2 / zoom });
      }
      for (const handle of [...handles].sort((a, b) =>
        Number(a.key === tool.ikSelection) - Number(b.key === tool.ikSelection))) {
        const active = handle.key === tool.ikSelection;
        const hovered = handle.key === tool.ikHover;
        const color = handle.reason ? 0xa7a1af : active && tool.ikDragging ? 0x81efd8 :
          active ? 0xffca71 : hovered ? 0x81efd8 : 0x50c2e4;
        const [x, y] = handle.point;
        if (handle.key === 'pelvis') {
          const r = (hovered ? 11 : 9) / zoom;
          outline.rect(x - r, y - r, 2 * r, 2 * r).fill(handle.reason ? 0xa7a1af : 0xffca71)
            .stroke({ color: 0x302938, width: 2 / zoom });
          outline.moveTo(x - 4 / zoom, y).lineTo(x + 4 / zoom, y)
            .moveTo(x, y - 4 / zoom).lineTo(x, y + 4 / zoom).stroke({ color: 0x302938, width: 1.5 / zoom });
        } else diamond(handle.point, active || hovered ? 9 : 7, color, 0x302938, active ? 3 : 2);
        if (handle.pinned) outline.circle(x, y, 12 / zoom).stroke({ color: 0x302938, width: 2 / zoom });
        if (handle.anglePinned) {
          outline.moveTo(x - 4 / zoom, y - 3 / zoom).lineTo(x - 4 / zoom, y + 3 / zoom)
            .lineTo(x + 3 / zoom, y + 3 / zoom).stroke({ color: 0x302938, width: 2 / zoom });
        }
        if (handle.reason) {
          outline.moveTo(x - 3 / zoom, y - 3 / zoom).lineTo(x + 3 / zoom, y + 3 / zoom)
            .stroke({ color: 0x302938, width: 1.5 / zoom });
        }
      }
    }
    drawMeshGuides();
    if (measure) {
      app.canvas.dataset.midpointMarkers = (tool?.otherMidpoints?.length ?? 0) + Number(Boolean(tool?.midpoint));
      app.canvas.dataset.ikHandles = JSON.stringify((tool?.ikHandles ?? []).map(({ key, point, reason, pinned, anglePinned }) =>
        ({ key, point, reason, pinned, anglePinned, screen: [point[0] * zoom + panX, point[1] * zoom + panY] })));
      app.canvas.dataset.ikReachable = tool?.ikDrag ? String(tool.ikDrag.reachable) : '';
      app.canvas.dataset.ikGuide = String(Boolean(tool?.ikGuide));
      app.canvas.dataset.ikSolveMs = tool?.ikSolveMs ?? '';
      app.canvas.dataset.ikBlocked = String(Boolean(tool?.ikBlocked));
      app.canvas.dataset.groundY = tool?.groundY ?? '';
      app.canvas.dataset.poseLimitArc = String(Boolean(tool?.poseLimitArc));
    }
    const drawStart = measure ? performance.now() : 0;
    app.render();
    if (measure) {
      app.canvas.dataset.meshDrawMs = performance.now() - drawStart;
      app.canvas.dataset.renderCount = ++renderCount;
    }
    callbacks.zoom(zoom);
  }

  function drawMeshGuides() {
    const report = { flipped: 0, collapsed: 0 };
    const drawTriangles = (points, indices, faces, color, alpha, fill = false) => {
      for (const face of faces) {
        const a = indices[face * 3] * 2, b = indices[face * 3 + 1] * 2, c = indices[face * 3 + 2] * 2;
        outline.moveTo(points[a], points[a + 1]).lineTo(points[b], points[b + 1])
          .lineTo(points[c], points[c + 1]).closePath();
      }
      if (fill) outline.fill({ color, alpha: 0.24 });
      outline.stroke({ color, width: (fill ? 1.8 : 1) / zoom, alpha });
    };
    for (const [id, data] of drawnSkins) {
      const { skin, mesh, warnings } = data;
      const active = id === selected;
      if (active && meshDisplay?.wire) {
        drawTriangles(skin.positions, skin.indices, skin.areas.keys(), 0x34deff, 0.8);
      }
      report.flipped += warnings.flipped.length;
      report.collapsed += warnings.collapsed.length;
      if (!meshDisplay?.hideTriangleOverlay) {
        if (warnings.flipped.length) drawTriangles(skin.positions, skin.indices, warnings.flipped, 0xff512e, 0.95, true);
        if (warnings.collapsed.length) drawTriangles(skin.positions, skin.indices, warnings.collapsed, 0xffce57, 0.95);
      }
      if (active && (meshDisplay?.pick || meshDisplay?.heat)) {
        for (const [i, vertex] of mesh.vertices.entries()) {
          const picked = meshDisplay.selected.has(i);
          const heat = vertex.weights.find(weight => weight.boneId === meshDisplay.heat)?.value ?? 0;
          const color = meshDisplay.heat ? 0x332086 + Math.round(heat * 204) * 65536 : 0xffffff;
          outline.circle(skin.positions[2 * i], skin.positions[2 * i + 1], (picked ? 5 : 3) / zoom)
            .fill(picked ? 0xffca71 : color).stroke({ color: 0x24424e, width: 1 / zoom });
        }
      }
    }
    const grid = meshDisplay?.grid;
    const part = grid && state.parts.find(item => item.id === selected && item.visible);
    if (part) {
      const draw = imageTransform(part);
      drawTriangles(grid.vertices.flatMap(vertex => imagePoint(draw, vertex.x, vertex.y)), grid.triangles.flat(),
        grid.triangles.keys(), 0xf2b8ff, 0.8);
    }
    callbacks.meshWarnings(report);
    if (measure) {
      app.canvas.dataset.meshFlipped = report.flipped;
      app.canvas.dataset.meshCollapsed = report.collapsed;
      app.canvas.dataset.meshVertices = [...drawnSkins.values()].reduce((sum, entry) => sum + entry.mesh.vertices.length, 0);
      const active = drawnSkins.get(selected)?.skin;
      app.canvas.dataset.meshOrigin = active ? JSON.stringify([active.positions[0] * zoom + panX,
        active.positions[1] * zoom + panY]) : '';
    }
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

  function masked(layer, entry, fullSize = false) {
    const mask = maskData.masks?.[layer.cutout?.maskId];
    const draft = tool?.stroke?.partId === layer.id ? tool.stroke : null;
    if (!mask && !draft && !layer.maskColor) return entry;
    const id = layer.id + ':' + (draft?.id ?? layer.cutout?.maskId ?? 'full') + ':' +
      (layer.maskColor ?? '') + ':' + Boolean(layer.coverageOnly) + ':' + fullSize;
    usedMasks.add(id);
    const cached = maskedTextures.get(id);
    const size = assets[layer.assetId];
    if (cached && (!draft?.dirty || encloses(cached.rect, draft.dirty))) {
      if (draft?.dirty) {
        paintMask(cached.context, entry.image, draft.values, size, draft.dirty, cached.rect, layer.maskColor, layer.coverageOnly);
        cached.texture.source.update();
      }
      return cached;
    }
    const values = draft?.values ?? renderMask(mask, maskData.tiles ?? {}, size);
    const region = fullSize ? { x: 0, y: 0, width: size.width, height: size.height }
      : draft ? brushRect(unite(cached?.rect ?? maskBounds(values, size), draft.dirty), size) : undefined;
    const { canvas, rect } = maskCanvas(entry.image, values, size, { region, color: layer.maskColor, coverageOnly: layer.coverageOnly });
    const texture = Texture.from(canvas);
    texture.source.scaleMode = 'nearest';
    const hitRect = fullSize ? maskBounds(values, size) ?? { x: 0, y: 0, width: 1, height: 1 } : rect;
    const result = { texture, rect, hitRect, context: draft ? canvas.getContext('2d') : null };
    if (cached) cached.texture.destroy(true);
    maskedTextures.set(id, result);
    return result;
  }

  function encloses(a, b) {
    return a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
  }

  function brushRect(rect, size) {
    if (!rect) return undefined;
    const x = Math.floor(rect.x / tileSize) * tileSize;
    const y = Math.floor(rect.y / tileSize) * tileSize;
    const right = Math.min(size.width, Math.ceil((rect.x + rect.width) / tileSize) * tileSize);
    const bottom = Math.min(size.height, Math.ceil((rect.y + rect.height) / tileSize) * tileSize);
    return { x, y, width: right - x, height: bottom - y };
  }

  function render(next, projectAssets, selection, editing, projectMasks, meshPose, display) {
    const started = measure ? performance.now() : 0;
    state = next;
    assets = projectAssets;
    selected = selection;
    tool = editing;
    maskData = projectMasks;
    meshDisplay = display;
    const original = next.original?.visible && { ...next.original, id: 'original' };
    let layers = next.parts.filter(part => part.visible && part.opacity > 0);
    if (original) layers[original.layer === 'back' ? 'unshift' : 'push'](original);
    const focus = next.parts.find(part => part.id === selection);
    if (tool?.view === 'source' && tool.source) layers = [{ ...tool.source, cutout: null, opacity: 1 }];
    if (focus && tool?.view === 'mask') layers = [{ ...focus, opacity: 1, maskColor: tool.color, coverageOnly: true }];
    if (focus && tool?.view === 'overlay') {
      layers = [{ ...focus, cutout: null, id: 'source-display', opacity: 1 },
        { ...focus, opacity: tool.overlayOpacity, maskColor: tool.color }];
    }
    if (focus && tool?.mode === 'overlap' && tool.view === 'composite') {
      layers = tool.solo ? [focus] : layers.map(layer => layer.id === focus.id ? layer : { ...layer, opacity: layer.opacity * 0.4 });
    }
    if (tool?.reference?.visible && tool.reference.opacity > 0) {
      layers.push({ ...tool.reference, id: 'rig-reference' });
    }
    usedMasks.clear();
    drawnRects.clear();
    const previousSkins = new Map(drawnSkins);
    drawnSkins.clear();
    const useMesh = ['place', 'rig', 'pose-preview', undefined].includes(tool?.mode);
    if (useMesh && !meshPose && projectMasks.meshRecords && restBones !== next.bones) {
      restBones = next.bones;
      restWorld = evaluateBones(orderBones(restBones ?? [], true));
    }
    const baseParts = meshPose && new Map(meshPose.parts.map(part => [part.id, part]));
    let skinMs = 0, bufferMs = 0;
    const wanted = new Set(layers.map(layer => layer.id));
    for (const [id, sprite] of nodes) {
      if (!wanted.has(id)) { destroyNode(sprite); nodes.delete(id); }
    }
    layers.forEach((layer, index) => {
      const source = textures.get(layer.assetId);
      if (!source) return;
      const mesh = useMesh && (layer.id !== selected || !meshDisplay?.compare) &&
        projectMasks.meshRecords?.[layer.meshId];
      const entry = masked(layer, source, Boolean(mesh));
      if (entry.hitRect) drawnRects.set(layer.id, entry.hitRect);
      let sprite = nodes.get(layer.id);
      if (mesh) {
        const base = baseParts?.get(layer.id) ?? layer, rest = meshPose?.rest ?? restWorld;
        const world = meshPose?.world;
        let data = previousSkins.get(layer.id);
        const key = [base.x, base.y, base.pivotX, base.pivotY, base.transform.rotationDeg,
          base.transform.scaleX, base.transform.scaleY, base.transform.flipX].join(':');
        const build = data?.mesh !== mesh || data.rest !== rest || data.key !== key;
        const skinStart = measure ? performance.now() : 0;
        if (build) data = { mesh, rest, key, skin: partSkin(mesh, base, rest) };
        const moved = build || data.world !== world;
        if (moved) {
          data.world = world;
          skinVertices(data.skin, world);
          data.warnings = meshWarnings(data.skin);
        }
        if (measure) skinMs += performance.now() - skinStart;
        drawnSkins.set(layer.id, data);
        const bufferStart = measure ? performance.now() : 0;
        if (build || !(sprite instanceof MeshSimple)) {
          if (sprite) destroyNode(sprite);
          sprite = meshNode(entry.texture, data.skin);
          nodes.set(layer.id, sprite);
          content.addChild(sprite);
        } else if (moved) sprite.geometry.getBuffer('aPosition').update();
        if (measure) bufferMs += performance.now() - bufferStart;
        sprite.texture = entry.texture;
        sprite.alpha = layer.opacity;
        sprite.blendMode = layer.blend ?? 'normal';
        content.setChildIndex(sprite, Math.min(index, content.children.length - 1));
        return;
      }
      if (sprite instanceof MeshSimple) { destroyNode(sprite); sprite = null; }
      if (!sprite) {
        sprite = new Sprite(entry.texture);
        nodes.set(layer.id, sprite);
        content.addChild(sprite);
      }
      sprite.texture = entry.texture;
      sprite.blendMode = layer.blend ?? 'normal';
      const transform = layer.id === 'rig-reference'
        ? { pose: { x: layer.x, y: layer.y, angle: 0 }, scaleX: layer.scale, scaleY: layer.scale }
        : layer.id === 'original'
        ? { pose: { x: 0, y: 0, angle: 0 }, scaleX: 1, scaleY: 1 }
        : imageTransform(entry.rect ? croppedPlacement(layer, entry.rect) : layer);
      placeSprite(sprite, { ...transform, opacity: layer.opacity });
      content.setChildIndex(sprite, Math.min(index, content.children.length - 1));
    });
    for (const [id, entry] of maskedTextures) {
      if (!usedMasks.has(id)) { entry.texture.destroy(true); maskedTextures.delete(id); }
    }
    for (const [id, entry] of textures) {
      if (!Object.hasOwn(projectAssets, id)) {
        entry.texture.destroy(true);
        entry.image.close();
        textures.delete(id);
      }
    }
    if (tool?.stroke) tool.stroke.dirty = null;
    if (measure) {
      app.canvas.dataset.meshSkinMs = skinMs;
      app.canvas.dataset.meshBufferMs = bufferMs;
      app.canvas.dataset.meshBuffers = drawnSkins.size;
      app.canvas.dataset.sourceTextures = textures.size;
      app.canvas.dataset.maskedTextures = maskedTextures.size;
      app.canvas.dataset.maskedPixels = [...maskedTextures.values()].reduce((sum, entry) =>
        sum + entry.rect.width * entry.rect.height, 0);
    }
    redraw();
    if (measure) app.canvas.dataset.renderMs = performance.now() - started;
  }

  function poseThumbnail(frame) {
    const target = new Container(), { width, height } = frame.canvas;
    const base = new Map(frame.meshPose?.parts.map(part => [part.id, part]));
    try {
      for (const part of frame.parts) {
        const entry = textures.get(part.assetId);
        if (!entry || !part.visible || part.opacity <= 0) continue;
        const mesh = maskData.meshRecords?.[part.meshId];
        const cropped = masked(part, entry, Boolean(mesh));
        if (mesh) {
          const skin = partSkin(mesh, base.get(part.id), frame.meshPose.rest);
          skinVertices(skin, frame.meshPose.world);
          const sprite = meshNode(cropped.texture, skin);
          sprite.alpha = part.opacity;
          sprite.blendMode = part.blend ?? 'normal';
          target.addChild(sprite);
          continue;
        }
        const sprite = new Sprite(cropped.texture);
        sprite.blendMode = part.blend ?? 'normal';
        const transform = imageTransform(cropped.rect ? croppedPlacement(part, cropped.rect) : part);
        placeSprite(sprite, { ...transform, opacity: part.opacity });
        target.addChild(sprite);
      }
      const result = app.renderer.extract.canvas({ target, frame: new Rectangle(0, 0, width, height),
        resolution: Math.min(1, 192 / Math.max(width, height)), clearColor: [0, 0, 0, 0] });
      return result.toDataURL('image/png');
    } finally {
      for (const node of [...target.children]) destroyNode(node);
      target.destroy();
    }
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

  function position(event) {
    const box = app.canvas.getBoundingClientRect();
    return [(event.clientX - box.left) * app.screen.width / box.width,
      (event.clientY - box.top) * app.screen.height / box.height];
  }
  const toArt = ([x, y]) => [(x - panX) / zoom, (y - panY) / zoom];
  function artScreenScale() {
    const box = app.canvas.getBoundingClientRect();
    return [box.width / app.screen.width * zoom, box.height / app.screen.height * zoom];
  }

  app.canvas.addEventListener('wheel', event => {
    event.preventDefault();
    if (gesture?.kind === 'tool') return;
    const screen = position(event);
    const point = toArt(screen);
    zoom = Math.max(0.005, Math.min(16, zoom * Math.exp(-event.deltaY * 0.0015)));
    panX = screen[0] - point[0] * zoom;
    panY = screen[1] - point[1] * zoom;
    redraw();
  }, { passive: false });

  window.addEventListener('keydown', event => {
    if (event.code === 'Space' && !event.target.closest?.('input,select,textarea,dialog,[contenteditable]') &&
        (overCanvas || !event.target.closest?.('button'))) {
      event.preventDefault();
      space = true;
      app.canvas.style.cursor = 'grab';
    }
  });
  app.canvas.addEventListener('pointerenter', () => { overCanvas = true; });
  app.canvas.addEventListener('pointerleave', () => {
    overCanvas = false;
    if (tool?.mode === 'rig' && !gesture) {
      callbacks.rigHover?.(null, zoom);
      if (!space) app.canvas.style.cursor = '';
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
    } else if (meshDisplay?.pick && drawnSkins.has(selected)) {
      const { positions } = drawnSkins.get(selected).skin;
      let nearest = -1, distance = 9 / zoom;
      for (let i = 0; i < positions.length; i += 2) {
        const gap = Math.hypot(positions[i] - point[0], positions[i + 1] - point[1]);
        if (gap < distance) { nearest = i / 2; distance = gap; }
      }
      callbacks.selectVertex(nearest, event.shiftKey);
      return;
    } else if (tool && tool.mode !== 'place') {
      if (!callbacks.toolStart(point, zoom, event.timeStamp, artScreenScale())) return;
      gesture = { kind: 'tool', id: event.pointerId };
    } else {
      const handle = handles.find(item => Math.hypot(item.point[0] - point[0], item.point[1] - point[1]) <= 8 / zoom);
      const hit = handle ? state.parts.find(part => part.id === selected) : state.parts.findLast(part => {
        if (part.locked || !part.visible || !part.opacity) return false;
        const [x, y] = imageLocalPoint(part, ...point);
        const asset = assets[part.assetId];
        const rect = drawnRects.get(part.id) ?? { x: 0, y: 0, width: asset.width, height: asset.height };
        return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
      });
      callbacks.select(hit?.id ?? null);
      if (!hit) return;
      gesture = { kind: handle?.kind ?? 'move', id: event.pointerId, hit, point };
    }
    app.canvas.setPointerCapture(event.pointerId);
  });

  app.canvas.addEventListener('pointermove', event => {
    if (tool?.mode === 'mask' && !gesture) callbacks.toolHover(toArt(position(event)));
    if (tool?.mode === 'rig' && !gesture && !space) {
      app.canvas.style.cursor = callbacks.rigHover?.(toArt(position(event)), zoom, artScreenScale()) ?? '';
    }
    if (gesture?.id !== event.pointerId) return;
    const screen = position(event);
    if (gesture.kind === 'pan') {
      panX = gesture.panX + screen[0] - gesture.screen[0];
      panY = gesture.panY + screen[1] - gesture.screen[1];
      redraw();
      return;
    }
    const [x, y] = toArt(screen);
    if (gesture.kind === 'tool') { callbacks.toolMove([x, y], event.timeStamp, event.altKey); return; }
    const { hit, point, kind } = gesture;
    let change;
    if (kind === 'move') change = { x: hit.x + x - point[0], y: hit.y + y - point[1] };
    if (kind === 'pivot') {
      const [pivotX, pivotY] = imageLocalPoint(hit, ...localTarget(point, hit, x, y));
      change = { pivotX, pivotY };
    }
    if (kind === 'rotation') {
      const delta = Math.atan2(y - hit.y, x - hit.x) - Math.atan2(point[1] - hit.y, point[0] - hit.x);
      change = { rotationDeg: ((hit.transform.rotationDeg + delta * 180 / Math.PI + 540) % 360) - 180 };
    }
    if (kind === 'scale') {
      const [ax, ay] = imageLocalPoint(hit, ...point);
      const [bx, by] = imageLocalPoint(hit, x, y);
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
    const isTool = gesture.kind === 'tool';
    gesture = null;
    if (isTool) callbacks.toolEnd(completed);
    else callbacks.finish(completed);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) app.canvas.addEventListener(type, end);
  new ResizeObserver(() => {
    app.renderer.resize(viewport.clientWidth, viewport.clientHeight);
    redraw();
  }).observe(viewport);
  function cancelTool() {
    if (gesture?.kind !== 'tool') return;
    const id = gesture.id;
    gesture = null;
    if (app.canvas.hasPointerCapture(id)) app.canvas.releasePointerCapture(id);
  }
  function clearMasks() {
    for (const { texture } of maskedTextures.values()) texture.destroy(true);
    maskedTextures.clear();
  }
  return { prepare, render, fit, cancelTool, clearMasks, poseThumbnail, sourceImage: id => textures.get(id)?.image,
    actual: () => center(1) };
}
