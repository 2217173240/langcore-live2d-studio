const MAX_UNITS = 110;

/** Split by sentence to avoid Chrome truncating long utterances. */
export function splitBrowserSpeech(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  let ended = false;
  function emit(piece: string) {
    if (piece.trim()) out.push(piece);
    // Keep a separator after punctuation without speaking it on its own.
    else if (out.length && out[out.length - 1].length + piece.length <= MAX_UNITS) {
      out[out.length - 1] += piece;
    }
  }
  for (const ch of text) {
    // Avoid speaking a closing quote or a repeated mark as its own utterance.
    if (ended && !/[\p{Po}\p{Pe}\p{Pf}~～]/u.test(ch)) {
      emit(buf);
      buf = '';
      ended = false;
    }
    // Check the UTF-16 budget before adding a whole code point.
    if (buf.length + ch.length > MAX_UNITS) {
      // Keep a trailing word intact. Han and kana can break without a space.
      const word = buf.match(/\s+([^\s\u3040-\u30ff\u3400-\u9fff]+)$/)?.[1] ?? '';
      const cut = word.length + ch.length <= MAX_UNITS ? buf.length - word.length : buf.length;
      emit(buf.slice(0, cut));
      buf = buf.slice(cut);
    }
    buf += ch;
    if (ch === '\n') {
      emit(buf);
      buf = '';
    } else if ('。！？!?;；'.includes(ch)) ended = true;
  }
  if (buf) emit(buf);
  return out;
}
