import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useI18n } from '../i18n/translations';
import { downloadBlob } from '../utils/downloadBlob';

const unavailable = {
  'zh-CN': '文件无法下载，请重试。',
  'zh-TW': '檔案無法下載，請重試。',
  en: 'File unavailable. Please try again.',
  ja: 'ファイルをダウンロードできません。もう一度お試しください。',
  ko: '파일을 다운로드할 수 없습니다. 다시 시도해 주세요.',
};

async function prepareDownload(blob: Blob, format: 'png' | 'zip') {
  // A static host can return the Studio HTML with status 200 for a missing file.
  const header = new DataView(await blob.slice(0, 8).arrayBuffer());
  if (format === 'zip') {
    // The published source ZIP always has entries and no archive comment.
    const end = new DataView(await blob.slice(-22).arrayBuffer());
    if (header.getUint32(0) !== 0x504b0304 || end.getUint32(0) !== 0x504b0506) {
      throw new Error('Invalid source ZIP');
    }
    return blob;
  }
  if (header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a) return blob;
  // Native WebP layers, including local blob: URLs, need a real PNG for the editor.
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(png => png ? resolve(png) : reject(new Error('PNG encoding failed')), 'image/png');
    });
  } finally {
    bitmap.close();
  }
}

type Props = Pick<ComponentProps<'button'>, 'className' | 'style' | 'children'> & {
  href: string;
  filename: string;
  format: 'png' | 'zip';
  onDownload?: () => void;
};

export function AssetDownload({ href, filename, format, onDownload, children, ...props }: Props) {
  const { locale, t } = useI18n();
  const [status, setStatus] = useState<'idle' | 'busy' | 'failed'>('idle');
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);
  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('busy');
    try {
      const response = await fetch(href, { signal: controller.signal, cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const file = await prepareDownload(await response.blob(), format);
      if (controller.signal.aborted) return;
      downloadBlob(file, filename);
      setStatus('idle');
      onDownload?.();
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Download failed', error);
      setStatus('failed');
    } finally {
      active.current = null;
    }
  }
  return <>
    {status === 'failed' && <span role="alert" className="text-xs">
      {unavailable[locale]}
      {format === 'png' && /^https?:\/\//i.test(href) &&
        <a href={href} target="_blank" rel="noopener noreferrer" className="ml-1 underline">{t.previewLayer}</a>}
    </span>}
    <button type="button" aria-disabled={status === 'busy'} aria-busy={status === 'busy'} onClick={download} {...props}>
      {status === 'busy' && <LoaderCircle size={14} className="inline animate-spin" aria-hidden="true" />}
      {children}
    </button>
  </>;
}
