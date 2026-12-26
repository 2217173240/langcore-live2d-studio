/** Return the complete error without resetting an HTTP/1 sender still writing the request. */
export function rejectOversizedBody(req, res, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = 413;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.httpVersionMajor !== 2) res.setHeader('Connection', 'close');
  if (req.complete || req.httpVersionMajor === 2) {
    req.resume();
    res.end(body);
    return;
  }

  // Content-Length lets the client read the error before it has finished uploading.
  // A response 'finish' callback only means Node handed the bytes to the OS.
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.write(body);
  const finish = () => {
    if (!res.writableEnded && !res.destroyed) res.end();
  };
  req.once('end', finish);
  res.setTimeout(5_000, finish); // Also release a peer that stops sending but leaves the connection open.
  req.resume();
}
