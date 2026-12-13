export interface Creator {
  readonly name: string;
  readonly url: string;
}

export function parseCreator(value: unknown): Creator | undefined {
  if (!value || typeof value !== 'object' || !('name' in value) || !('url' in value)) return;
  if (typeof value.name !== 'string' || typeof value.url !== 'string') return;
  const name = value.name.trim();
  if (!name || name.length > 80) return;
  try {
    const url = new URL(value.url);
    if (url.protocol === 'https:' && !url.username && !url.password) return { name, url: url.href };
  } catch {
    // An invalid optional credit should not prevent importing a character.
  }
}

export const aiGirlsCredit: Creator = { name: 'ZipZipPipe', url: 'https://space.bilibili.com/4168597' };

// Keep the original pack attribution intact for exports and the credits catalog.
export function cardCreator(creator: Creator, sharedCreditVisible: boolean): Creator | undefined {
  if (!sharedCreditVisible) return creator;
  if (creator.name === aiGirlsCredit.name) return undefined;
  if (creator.name === `上善无形 · ${aiGirlsCredit.name}`) {
    return { name: '上善无形', url: 'https://space.bilibili.com/4456176' };
  }
  return creator;
}
