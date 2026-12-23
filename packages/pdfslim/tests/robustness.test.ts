import { describe, expect, it } from 'vitest';
import { compressPdf, PdfSlimError } from '../src/index.js';
import { asText, Builder, drawing, fixture, photo, textBitmap, textOf } from './helpers.js';

/** A repeatable stream of numbers. */
function random(seed: number): (limit: number) => number {
  let state = seed >>> 0;
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % limit;
  };
}

function sample(): Uint8Array {
  const b = new Builder();
  const image = b.image(200, 150, photo(200, 150));
  const bits = b.image(300, 300, textBitmap(300, 300), '/ImageMask true /BitsPerComponent 1');
  const form = b.stream(
    `/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Resources << /XObject << /B ${bits} 0 R >> >>`,
    'q 100 0 0 100 0 0 cm /B Do Q BI /W 1 /H 1 /CS /G /BPC 8 ID x EI',
  );
  return b.build([
    {
      resources: `/XObject << /Im0 ${image} 0 R /F ${form} 0 R >> /Font << /F1 ${b.font()} 0 R >>`,
      content: 'q 40 0 0 30 20 20 cm /Im0 Do Q /F Do BT /F1 12 Tf 30 700 Td (Fuzz) Tj ET',
    },
  ]);
}

describe('damaged input', () => {
  it('only ever fails with a PdfSlimError (300 seeded runs)', async () => {
    const bases = [sample(), fixture('aes128-owner.pdf'), fixture('rc4-owner.pdf'), fixture('aes256-owner.pdf')];
    const failures: string[] = [];
    for (let run = 0; run < 300; run++) {
      const next = random(run + 1);
      let bytes = bases[run % bases.length].slice();
      for (let k = 1 + next(12); k > 0; k--) {
        const at = next(bytes.length);
        const kind = next(4);
        if (kind === 0) bytes[at] = next(256);
        else if (kind === 1) bytes[at] = '0123456789 <>[]/R'.charCodeAt(next(17));
        else if (kind === 2) bytes.fill(next(256), at, at + next(40));
        else bytes = bytes.slice(0, Math.max(10, bytes.length - next(200)));
      }
      try {
        const result = await compressPdf(bytes, { targetBytes: run % 5 === 0 ? 2000 : undefined });
        expect(result.size).toBeLessThanOrEqual(bytes.length);
      } catch (e) {
        if (!(e instanceof PdfSlimError)) failures.push(`run ${run}: ${String(e)}`);
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('looks once at resources that are shared or point back at themselves', async () => {
    const b = new Builder();
    const resources = b.reserve();
    const fonts = Array.from({ length: 8 }, () =>
      b.add(`<< /Type /Font /Subtype /Type3 /Resources ${resources} 0 R >>`),
    );
    b.set(resources, `<< /Font << ${fonts.map((f, i) => `/F${i} ${f} 0 R`).join(' ')} >> >>`);
    const input = b.build([{ resources: `/Font << /F0 ${fonts[0]} 0 R >>`, content: '' }]);
    await expect(compressPdf(input)).resolves.toBeDefined();
  });

  it('keeps a stream that /DecodeParms refers to', async () => {
    const b = new Builder();
    const globals = b.stream('', 'global segments');
    const image = b.stream(
      `/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode /DecodeParms << /JBIG2Globals ${globals} 0 R >>`,
      'x'.repeat(9000),
    );
    const unused = Array.from({ length: 40 }, () => b.font());
    const fonts = unused.map((f, i) => `/F${i} ${f} 0 R`).join(' ');
    const input = b.build([{ resources: `/XObject << /I ${image} 0 R >> /Font << ${fonts} >>`, content: '/I Do' }]);
    const result = await compressPdf(input);
    expect(result.changed).toBe(true);
    expect(asText(result.data)).toMatch(/\/JBIG2Globals \d+ 0 R/);
    expect(asText(result.data)).not.toContain('/JBIG2Globals null');
    expect(result.report.images.skipped).toEqual([{ reason: 'unsupported-filter', count: 1 }]);
  });

  it('does not open a file with an owner password that happens to be empty', async () => {
    const input = fixture('aes256-empty-owner.pdf');
    await expect(textOf(input)).rejects.toThrow(/password/i);
    await expect(compressPdf(input)).rejects.toMatchObject({ code: 'password-required' });
    await expect(compressPdf(input, { password: '' })).resolves.toBeDefined();
  });

  it('keeps a JPEG it cannot decode', async () => {
    const b = new Builder();
    const image = b.jpeg(2000, 2000, photo(100, 100, 1), '/ColorSpace /DeviceGray');
    const result = await compressPdf(b.build([drawing(image, 72, 72)]));
    expect(result.report.images.skipped).toEqual([{ reason: 'unreadable', count: 1 }]);
  });
});
