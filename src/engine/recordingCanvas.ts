import type { ParsedRigManifest } from '../characters/types.ts';

/**
 * A first WebGL draw can still be in the GPU queue when a short clip ends.
 * Check only at recording time, using the driver's cancellable frame wait.
 */
export function createRecordingCanvas() {
  let current: { rig: ParsedRigManifest; gl: WebGL2RenderingContext; fence: WebGLSync | null } | undefined;
  function clear() {
    if (current?.fence) current.gl.deleteSync(current.fence);
    current = undefined;
  }
  function read(canvas: HTMLCanvasElement, rig: ParsedRigManifest) {
    const gl = canvas.getContext('webgl2');
    if (!gl || gl.isContextLost()) {
      clear();
      return null;
    }
    if (current?.rig !== rig || current.gl !== gl) {
      clear();
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) return null;
      current = { rig, gl, fence };
      gl.flush();
      return undefined;
    }
    if (current.fence) {
      const result = gl.clientWaitSync(current.fence, 0, 0);
      if (result === gl.TIMEOUT_EXPIRED) return undefined;
      if (result === gl.WAIT_FAILED) {
        clear();
        return null;
      }
      gl.deleteSync(current.fence);
      current.fence = null;
    }
    return canvas;
  }
  return { clear, read };
}
