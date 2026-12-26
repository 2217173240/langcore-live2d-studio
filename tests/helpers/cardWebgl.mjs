import assert from 'node:assert/strict';

// Exercise the browser's actual context loss and restoration events, including preventDefault.
export async function restoreContext(canvas, api, whileLost) {
  const lost = await canvas.evaluateHandle(async (node, api) => {
    const gl = node.getContext(api);
    const ext = gl.getExtension('WEBGL_lose_context');
    const event = new Promise(resolve => node.addEventListener('webglcontextlost', resolve, { once: true }));
    ext.loseContext();
    if (!(await event).defaultPrevented || !gl.isContextLost()) throw Error('Context cannot be restored');
    return { node, gl, ext };
  }, api);
  try {
    await whileLost?.();
    assert.equal(await lost.evaluate(async ({ node, gl, ext }) => {
      const event = new Promise(resolve => node.addEventListener('webglcontextrestored', resolve, { once: true }));
      requestAnimationFrame(() => ext.restoreContext());
      await event;
      return gl.isContextLost();
    }), false);
  } finally {
    await lost.dispose();
  }
}

export async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const stream = await file.createReadStream();
  return { name: file.suggestedFilename(), data: Buffer.concat(await Array.fromAsync(stream)) };
}
