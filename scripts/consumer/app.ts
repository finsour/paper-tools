// The browser side: the two clients, which start the packaged workers.
import { createCompressor, type Compressor } from '@finsour/pdfslim/client';
import { createCleaner, type Cleaner } from 'scanclean/client';

const compressor: Compressor = createCompressor();
const cleaner: Cleaner = createCleaner();

document.querySelector('input')?.addEventListener('change', async (event) => {
  const file = (event.target as HTMLInputElement).files![0]!;
  if (file.type === 'application/pdf') {
    console.log(await compressor.inspect(file), await compressor.compress(file));
  } else console.log(await cleaner.clean(file));
});
window.addEventListener('pagehide', () => {
  compressor.close();
  cleaner.close();
});
