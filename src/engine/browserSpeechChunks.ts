/** Split by sentence to avoid Chrome truncating long utterances. */
export function splitBrowserSpeech(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  for (const ch of text) {
    // Check the UTF-16 budget before adding a whole code point.
    if (buf.length + ch.length > 110) {
      // Keep a trailing word intact. Han and kana can break without a space.
      const lastWordEnd = buf.search(/\S\s+[^\s\u3040-\u30ff\u3400-\u9fff]*$/);
      const cut = lastWordEnd < 0 ? buf.length : lastWordEnd + 2;
      out.push(buf.slice(0, cut));
      buf = buf.slice(cut);
    }
    buf += ch;
    if ('。！？!?;；\n'.includes(ch)) {
      out.push(buf);
      buf = '';
    }
  }
  if (buf) out.push(buf);
  return out.filter((s) => s.trim().length > 0);
}
