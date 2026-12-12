import type { Live2DPartMeta } from '../types/live2d';

/** Use identical edge sampling for individual PNGs and packed layer bitmaps. */
export function bindLayerTexture(gl: WebGL2RenderingContext, texture: WebGLTexture) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
}

export async function readPackedLayers(
  gl: WebGL2RenderingContext, files: string[], parts: Live2DPartMeta[],
  signal: AbortSignal, onBind: () => void
) {
  const indices = new Map(parts.map(({src}, i) => [src, i]));
  if (signal.aborted || indices.size !== parts.length) return;
  const textures = new Array<WebGLTexture>(parts.length);
  const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const controller = new AbortController();
  let pixels = 0, cancelled = false;
  const release = () => {
    if (cancelled) return;
    cancelled = true;
    controller.abort();
    for (const texture of textures) if (texture) gl.deleteTexture(texture);
  };
  async function decode(src: string, bytes: Blob) {
    const i = indices.get(src);
    if (i === undefined) throw new Error('Layer index mismatch: ' + src);
    indices.delete(src);
    const bitmap = await createImageBitmap(bytes, { premultiplyAlpha: 'premultiply' });
    try {
      if (cancelled) return;
      const {width, height} = bitmap;
      const longest = Math.max(width, height);
      if (longest > maximum) throw new Error('Oversized texture: ' + src);
      const tex = gl.createTexture();
      if (!tex) throw new Error('Cannot allocate texture: ' + src);
      textures[i] = tex;
      pixels += width * height;
      bindLayerTexture(gl, tex);
      onBind();
      gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(longest)), gl.RGBA8, width, height);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
    } finally {
      bitmap.close();
    }
  }
  async function unpack(file: string) {
    const response = await fetch(file, {signal: controller.signal});
    if (!response.ok) throw new Error(file + ': ' + response.status);
    const payload = await response.blob();
    if (cancelled) return;
    let offset = 4 + new DataView(await payload.slice(0, 4).arrayBuffer()).getUint32(0, true);
    if (offset > payload.size || offset > 1048576) throw new Error('Invalid layer header');
    const index: [string, number][] = JSON.parse(await payload.slice(4, offset).text());
    const images = index.map(([src, len]) => {
      if (!Number.isSafeInteger(len) || len <= 0 || offset + len > payload.size) throw new Error('Invalid layer length');
      const data = payload.slice(offset, offset + len, 'image/png');
      offset += len;
      return [src, data] as const;
    });
    if (offset !== payload.size) throw new Error('Layer payload size mismatch');
    if (!cancelled) await Promise.all(images.map(([src, data]) => decode(src, data)));
  }
  signal.addEventListener('abort', release, { once: true });
  try {
    await Promise.all(files.map(unpack));
    if (cancelled) return;
    if (indices.size) throw new Error('Incomplete layer set');
    return { textures, pixels, release };
  } catch (error) {
    release();
    if (!signal.aborted) console.warn('Loading original layer files after bundle error', error);
    return;
  } finally {
    signal.removeEventListener('abort', release);
  }
}
