import { Application, MeshSimple, Sprite, Texture } from 'pixi.js';

function syntheticTexture(color) {
  const image = document.createElement('canvas');
  image.width = image.height = 1024;
  const paint = image.getContext('2d');
  paint.fillStyle = color;
  paint.beginPath();
  paint.ellipse(512, 512, 465, 385, 0, 0, 2 * Math.PI);
  paint.fill();
  return Texture.from(image);
}

export async function measureRendering() {
  const app = new Application();
  await app.init({ width: 512, height: 512, preference: 'webgl', autoStart: false, antialias: false });
  document.body.append(app.canvas);
  const textures = ['rgba(72,135,211,0.72)', 'rgba(237,118,77,0.7)', 'rgba(59,166,134,0.7)']
    .map(syntheticTexture);
  const uvs = new Float32Array(200);
  const indices = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 10; col++) {
      const point = row * 10 + col;
      uvs[point * 2] = col / 9;
      uvs[point * 2 + 1] = row / 9;
      if (row < 9 && col < 9) indices.push(point, point + 1, point + 10, point + 1, point + 11, point + 10);
    }
  }
  const meshIndices = new Uint32Array(indices);
  const meshes = [];
  const sprites = [];
  for (let index = 0; index < 30; index++) {
    const texture = textures[index % textures.length];
    const part = index < 20
      ? new MeshSimple({ texture, vertices: new Float32Array(200), uvs, indices: meshIndices })
      : new Sprite(texture);
    part.position.set((index % 6) * 76 + 36, Math.floor(index / 6) * 92 + 48);
    if (index < 20) {
      part.autoUpdate = false;
      meshes.push(part);
    } else {
      part.anchor.set(0.5);
      part.width = part.height = 82;
      sprites.push(part);
    }
    app.stage.addChild(part);
  }

  const frames = [];
  const draws = [];
  let previous;
  const gl = app.renderer.gl;
  const rendererInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = gl.getParameter(rendererInfo?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  try {
    for (let frame = 0; frame < 180; frame++) {
      const now = await new Promise(resolve => requestAnimationFrame(resolve));
      const start = performance.now();
      const phase = Math.sin(now / 420);
      for (const mesh of meshes) {
        const vertices = mesh.vertices;
        for (let point = 0; point < 100; point++) {
          vertices[2 * point] = 86 * (uvs[2 * point] - 0.5) + 14 * phase * uvs[2 * point + 1];
          vertices[2 * point + 1] = 86 * (uvs[2 * point + 1] - 0.5);
        }
        mesh.geometry.getBuffer('aPosition').update();
      }
      for (const sprite of sprites) sprite.rotation = phase * 0.4;
      sprites[0].texture = textures[Math.floor(frame / 30) % textures.length];
      app.render();
      if (frame >= 30) {
        frames.push(now - previous);
        draws.push(performance.now() - start);
      }
      previous = now;
    }
  } finally {
    app.destroy({ removeView: true }, { children: true });
    textures.forEach(texture => texture.destroy(true));
  }
  const percentile = (samples, fraction) => samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * fraction) - 1];
  return {
    renderer,
    parts: 30,
    meshVertices: 2000,
    samples: frames.length,
    fps: 1000 * frames.length / frames.reduce((sum, interval) => sum + interval, 0),
    frameMs: [0.5, 0.95, 0.99].map(fraction => percentile(frames, fraction)),
    drawCpuMs: [0.5, 0.95, 0.99].map(fraction => percentile(draws, fraction)),
  };
}
