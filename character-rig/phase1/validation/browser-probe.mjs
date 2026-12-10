import { Application, Assets, MeshSimple, Sprite } from 'pixi.js';
import { createScene } from '../desktop/scene.mjs';

export async function createProbe(name, host) {
  const data = await (await fetch('/audit-assets/' + name + '.json')).json();
  const textures = new Map(await Promise.all(data.assets.map(async asset => {
    const texture = await Assets.load('/audit-assets/' + asset.path);
    texture.source.scaleMode = 'nearest';
    return [asset.id, texture];
  })));
  const scene = createScene(data);
  const app = new Application();
  await app.init({ width: 512, height: 512, preference: 'webgl',
    background: 0xf4f5f8, antialias: false, autoStart: false });
  app.stage.scale.set(512 / data.canvas.width);
  host.replaceChildren(app.canvas);
  const nodes = new Map();
  let renders = 0;

  function draw(rotationDeg, variantId) {
    const { draws } = scene.evaluate({
      boneId: name === 'load' ? 'sway' : 'hinge', rotationDeg,
      expressionId: 'blink', variantId,
    });
    for (const part of draws) {
      const texture = textures.get(part.assetId);
      let node = nodes.get(part.id);
      if (!node) {
        node = part.mesh
          ? new MeshSimple({
            texture, vertices: new Float32Array(part.mesh.positions.flat()),
            uvs: new Float32Array(part.mesh.uvs.flat()), indices: new Uint32Array(part.mesh.indices),
          })
          : new Sprite(texture);
        if (part.mesh) node.autoUpdate = false;
        nodes.set(part.id, node);
        app.stage.addChild(node);
      }
      node.texture = texture;
      node.alpha = part.opacity;
      if (part.mesh) node.vertices = new Float32Array(part.mesh.positions.flat());
      else {
        node.position.set(part.pose.x, part.pose.y);
        node.rotation = part.pose.angle;
      }
    }
    app.render();
    renders++;
  }
  draw(0, 'open');

  function play(duration) {
    const start = performance.now();
    const intervalMs = [], drawCpuMs = [];
    let first, previous;
    return new Promise(resolve => {
      function next(t) {
        first ??= performance.now() - start;
        if (previous !== undefined) intervalMs.push(t - previous);
        previous = t;
        const elapsed = performance.now() - start;
        const renderStart = performance.now();
        draw(8 * Math.sin(elapsed / 420), Math.floor(elapsed / 500) % 2 ? 'closed' : 'open');
        drawCpuMs.push(performance.now() - renderStart);
        if (elapsed >= duration) resolve({ intervalMs, drawCpuMs, firstTickMs: first });
        else requestAnimationFrame(next);
      }
      requestAnimationFrame(next);
    });
  }

  const gl = app.renderer.gl;
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: gl.getParameter(extension?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
    draw, play, renders: () => renders,
    close: () => app.destroy({ removeView: true }, { children: true }),
  };
}
