/* 速报的画面在程序窗口里用 Canvas 画（和切片的封面一样），这里是几样共用的小工具 */
export const W: number = 1920;
export const H: number = 1080;
export const FONT: string = '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
export const FONT_HEAVY: string = '"Source Han Sans SC Heavy", "Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';

export function makeCanvas(width: number = W, height: number = H): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas: HTMLCanvasElement = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  const ctx: CanvasRenderingContext2D | null = canvas.getContext('2d');

  if (!ctx) throw new Error('画不了图（Canvas 不可用）');

  return { canvas, ctx };
}

export async function toBuffer(canvas: HTMLCanvasElement, mime: 'image/png' | 'image/jpeg' = 'image/png', quality: number = 0.94): Promise<Buffer> {
  const blob: Blob | null = await new Promise((resolve: (b: Blob | null) => void): void => canvas.toBlob(resolve, mime, quality));

  if (!blob) throw new Error('图片导不出来');

  return Buffer.from(await blob.arrayBuffer());
}

export async function loadImage(file: string): Promise<ImageBitmap> {
  const { readFile }: typeof import('node:fs/promises') = await import('node:fs/promises');

  return createImageBitmap(new Blob([new Uint8Array(await readFile(file))]));
}

/* 等字体装好再画，不然第一张会用后备字体 */
export async function fontsReady(): Promise<void> {
  try {
    await document.fonts.ready;
  } catch { /* 没有也照画 */ }
}

/* 按宽度折行（中文按字，英文单词不拆），最多 maxLines 行，超出的最后一行加省略号 */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): Array<string> {
  const tokens: Array<string> = text.match(/[A-Za-z0-9.'-]+|\s+|./gu) ?? [];
  const lines: Array<string> = [];
  let line: string = '';

  for (const token of tokens) {
    const next: string = line + token;

    if (ctx.measureText(next).width > maxWidth && line.trim()) {
      lines.push(line.trimEnd());
      line = token.trimStart();
    } else {
      line = next;
    }
  }

  if (line.trim()) lines.push(line.trimEnd());

  if (lines.length <= maxLines) return lines;

  const kept: Array<string> = lines.slice(0, maxLines);
  let last: string = kept[maxLines - 1];

  while (last.length > 1 && ctx.measureText(`${ last }…`).width > maxWidth) last = last.slice(0, -1);

  kept[maxLines - 1] = `${ last }…`;

  return kept;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number | Array<number>): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/* 表情代码换成 emoji（看不懂的原样留着） */
const EMOJI: Record<string, string> = {
  '[发怒]': '😠', '[微笑]': '🙂', '[大哭]': '😭', '[流泪]': '😢', '[偷笑]': '🤭', '[可怜]': '🥺', '[坏笑]': '😏', '[惊讶]': '😮', '[可爱]': '😊'
};

export function emojiText(text: string): string {
  return text.replace(/\[[^\]]{1,4}\]/g, (code: string): string => EMOJI[code] ?? code);
}
