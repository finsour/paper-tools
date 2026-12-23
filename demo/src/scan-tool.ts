import { encodeForPdf, encodeG4, encodeJbig2 } from 'jbig2-encoder';
import type { Bitmap, Look } from 'scanclean';
import { createCleaner } from 'scanclean/client';
import { onePagePdf } from './pdf-writer';
import { samplePhoto } from './samples';
import { baseName, checked, download, drawFile, element, errorText, formatSize, onFile, show, toBlob } from './ui';

export function setUpScan(): void {
  const cleaner = createCleaner();
  const before = element<HTMLCanvasElement>('before');
  const after = element<HTMLCanvasElement>('after');
  const light = element<HTMLInputElement>('light');
  const straighten = element<HTMLInputElement>('straighten');
  const status = element('scan-status');
  const output = element('scan-result');
  const tinyPdf = element<HTMLButtonElement>('scan-pdf');
  const sizes = element('sizes');
  let file: File | undefined;
  let bitmap: Bitmap | undefined;
  let controller: AbortController | undefined;

  const clean = async () => {
    if (!file) return;
    controller?.abort();
    const own = (controller = new AbortController());
    status.textContent = 'Cleaning…';
    output.setAttribute('aria-busy', 'true');
    try {
      const result = await cleaner.clean(file, {
        look: checked('look') as Look,
        light: light.checked,
        straighten: straighten.checked,
        signal: own.signal,
      });
      await drawFile(before, file);
      if (own.signal.aborted) return;
      show(after, result.image);
      bitmap = result.bitmap;
      tinyPdf.hidden = sizes.hidden = !bitmap;
      element('bw-hint').hidden = !!bitmap;
      if (bitmap) {
        const png = await toBlob(after);
        if (own.signal.aborted) return;
        element('size-png').textContent = formatSize(png.size);
        element('size-g4').textContent = formatSize(encodeG4(bitmap).length);
        element('size-jbig2').textContent = formatSize(encodeJbig2(bitmap).length);
      }
      output.hidden = false;
      output.removeAttribute('aria-busy');
      status.textContent = 'Done.';
    } catch (error) {
      if (own.signal.aborted) return;
      output.hidden = true;
      status.textContent = errorText(error);
    }
  };

  const choose = (next: File) => {
    file = next;
    output.hidden = true;
    void clean();
  };

  onFile('scan-file', choose);
  element('scan-example').addEventListener('click', async () => choose(await samplePhoto()));
  for (const input of document.querySelectorAll('#scan fieldset input')) {
    input.addEventListener('change', () => void clean());
  }
  element('scan-png').addEventListener('click', async () => {
    if (file) download(await toBlob(after), `${baseName(file)}-clean.png`);
  });
  tinyPdf.addEventListener('click', () => {
    if (file && bitmap) download(onePagePdf(encodeForPdf(bitmap)), `${baseName(file)}-clean.pdf`);
  });
}
