'use strict';

function isAllowedLocalOrigin(urlString, allowedOrigin) {
  if (typeof urlString !== 'string' || !urlString) return false;
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (typeof allowedOrigin === 'string' && allowedOrigin) {
    try {
      const allowed = new URL(allowedOrigin);
      if (
        (allowed.protocol === 'http:' || allowed.protocol === 'https:') &&
        parsed.origin === allowed.origin
      ) {
        return true;
      }
    } catch {
      // Ignore malformed allowedOrigin and fall back to loopback host check
    }
  }
  return (
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '::1' ||
    parsed.hostname === '[::1]'
  );
}

module.exports = {
  isAllowedLocalOrigin,
};
