/** Unknown flags hide the entry in Studio but never authorize removing its files. */
export function packVisibility(
  pack: { id: string; disabled?: boolean },
  showDafeiyu: string | boolean | undefined,
): boolean | undefined {
  if (pack.disabled === true) return false;
  if (pack.id !== 'dafeiyu') return true;
  if (showDafeiyu === true || showDafeiyu === 'true' || showDafeiyu === '1') return true;
  if (!showDafeiyu || showDafeiyu === 'false' || showDafeiyu === '0') return false;
  return undefined;
}

export function resolvePackAvatar(assetBase: string, candidate: string): string {
  return candidate.startsWith('./') || candidate.startsWith('/') ? candidate : `${assetBase}/${candidate}`;
}
