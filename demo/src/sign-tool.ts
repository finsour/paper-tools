import { cutOutInk } from 'scanclean';
import { sampleSignature } from './samples';
import { baseName, download, drawFile, element, errorText, onFile, show, toBlob } from './ui';

/** cutOutInk runs on the page itself, so large photos are made smaller first. */
const MAX_SIDE = 1600;

export function setUpSign(): void {
  const cutout = element<HTMLCanvasElement>('cutout');
  const status = element('sign-status');
  const output = element('sign-result');
  let file: File | undefined;

  const choose = async (next: File) => {
    file = next;
    output.hidden = true;
    status.textContent = 'Cutting out…';
    try {
      const photo = document.createElement('canvas');
      await drawFile(photo, next, MAX_SIDE);
      const pixels = photo.getContext('2d')!.getImageData(0, 0, photo.width, photo.height);
      // Lets the message appear before the page is busy.
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (file !== next) return;
      show(cutout, cutOutInk(pixels));
      output.hidden = false;
      status.textContent = 'Done.';
    } catch (error) {
      if (file === next) status.textContent = errorText(error);
    }
  };

  onFile('sign-file', (next) => void choose(next));
  element('sign-example').addEventListener('click', async () => choose(await sampleSignature()));
  element('sign-png').addEventListener('click', async () => {
    if (file) download(await toBlob(cutout), `${baseName(file)}-signature.png`);
  });
}
