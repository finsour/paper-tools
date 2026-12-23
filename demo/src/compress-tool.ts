import type { CompressResult, Level, SkipReason } from '@finsour/pdfslim';
import { createCompressor } from '@finsour/pdfslim/client';
import { samplePdf } from './samples';
import { baseName, checked, download, element, errorText, formatSize, onFile } from './ui';

const REASONS: Record<SkipReason, string> = {
  'already-small': 'already small',
  'low-resolution': 'low resolution',
  'unsupported-filter': 'format not supported',
  'unsupported-color': 'colour type not supported',
  'unknown-size': 'size on the page not known',
  'not-smaller': 'would not get smaller',
  inline: 'stored inside the page text',
  unreadable: 'could not be read',
  'too-large': 'too large',
  mask: 'a mask',
};

export function setUpCompress(): void {
  const compressor = createCompressor();
  const run = element<HTMLButtonElement>('pdf-run');
  const cancel = element<HTMLButtonElement>('pdf-cancel');
  const save = element<HTMLButtonElement>('pdf-download');
  const progress = element<HTMLProgressElement>('pdf-progress');
  const status = element('pdf-status');
  const facts = element('pdf-result');
  let file: File | undefined;
  let result: CompressResult | undefined;
  let controller: AbortController | undefined;

  const clear = () => {
    controller?.abort();
    result = undefined;
    facts.hidden = save.hidden = true;
    status.textContent = '';
  };

  const choose = (next: File) => {
    clear();
    file = next;
    element('pdf-name').textContent = `${next.name}, ${formatSize(next.size)}`;
    run.disabled = false;
  };

  const report = (done: CompressResult) => {
    const saved = done.originalSize - done.size;
    const { images } = done.report;
    element('pdf-before').textContent = formatSize(done.originalSize);
    element('pdf-after').textContent = formatSize(done.size);
    element('pdf-saved').textContent = `${Math.round((100 * saved) / done.originalSize)}%`;
    element('pdf-changed').textContent = `${images.changed} of ${images.found}`;
    element('pdf-skipped').textContent =
      images.skipped.map(({ reason, count }) => `${count}: ${REASONS[reason]}`).join(', ') || 'nothing';
    facts.hidden = false;
    save.hidden = !done.changed;
    if (done.reachedTarget === false) status.textContent = 'Done. The target size could not be reached.';
    else status.textContent = done.changed ? 'Done.' : 'This file cannot be made smaller with these settings.';
  };

  const compress = async () => {
    if (!file) return;
    clear();
    const own = (controller = new AbortController());
    const kilobytes = element<HTMLInputElement>('target').valueAsNumber;
    run.disabled = true;
    cancel.hidden = progress.hidden = false;
    progress.value = 0;
    status.textContent = 'Compressing…';
    try {
      const done = await compressor.compress(file, {
        level: checked('level') as Level,
        ...(kilobytes > 0 ? { targetBytes: kilobytes * 1000 } : {}),
        signal: own.signal,
        onProgress: ({ fraction }) => (progress.value = fraction),
      });
      result = done;
      report(done);
    } catch (error) {
      // A newer run or file has its own message.
      if (controller === own) status.textContent = own.signal.aborted ? 'Cancelled.' : errorText(error);
    } finally {
      if (controller === own) {
        run.disabled = false;
        cancel.hidden = progress.hidden = true;
      }
    }
  };

  onFile('pdf-file', choose);
  run.addEventListener('click', () => void compress());
  cancel.addEventListener('click', () => controller?.abort());
  save.addEventListener('click', () => {
    if (result && file) download(result.data, `${baseName(file)}-small.pdf`);
  });
  element('pdf-example').addEventListener('click', async () => {
    choose(await samplePdf());
    await compress();
  });
}
