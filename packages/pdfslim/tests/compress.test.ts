import { describe, expect, it } from 'vitest';
import { compressPdf, inspectPdf, PdfSlimError, type Level } from '../src/index.js';
import {
  asText,
  Builder,
  difference,
  drawing,
  fixture,
  latin1,
  linksOf,
  photo,
  render,
  textBitmap,
  textOf,
} from './helpers.js';

/** A page with a 1500 x 1125 photograph drawn at 360 x 270 points (300 ppi), text and a link. */
function photoPdf(): Uint8Array {
  const b = new Builder();
  const image = b.image(1500, 1125, photo(1500, 1125));
  const link = b.add(
    '<< /Type /Annot /Subtype /Link /Rect [30 750 200 775] /A << /S /URI /URI (https://example.org/) >> >>',
  );
  return b.build([{ ...drawing(image, 360, 270, b.font()), extra: `/Annots [${link} 0 R]` }]);
}

const imagesOf = (data: Uint8Array) => [...asText(data).matchAll(/\/Subtype \/Image/g)].length;
const widthOf = (data: Uint8Array) => Number(/\/Width (\d+)/.exec(asText(data))?.[1]);

describe('levels', () => {
  const input = photoPdf();

  it.each<Level>(['lossless', 'balanced', 'strong'])('%s keeps text and links and is not larger', async (level) => {
    const before = input.slice();
    const result = await compressPdf(input, { level });
    expect(input).toEqual(before);
    expect(result.size).toBeLessThanOrEqual(input.length);
    expect(result.data.length).toBe(result.size);
    expect(result.originalSize).toBe(input.length);
    expect(await textOf(result.data)).toEqual(['Hello compressed world']);
    expect(await linksOf(result.data)).toEqual(['https://example.org/']);
    expect(difference(await render(input), await render(result.data))).toBeLessThan(level === 'strong' ? 4 : 3);
  });

  it('balanced resamples a 300 ppi photograph to 150 ppi as a JPEG', async () => {
    const result = await compressPdf(input);
    expect(result.changed).toBe(true);
    expect(widthOf(result.data)).toBe(750);
    expect(asText(result.data)).toContain('/DCTDecode');
    expect(result.report.images).toEqual({ found: 1, changed: 1, skipped: [] });
    expect(result.size).toBeLessThan(input.length / 5);
  });

  it('strong goes further than balanced, and lossless leaves photographs', async () => {
    const [lossless, balanced, strong] = await Promise.all(
      (['lossless', 'balanced', 'strong'] as const).map((level) => compressPdf(input, { level })),
    );
    expect(strong.size).toBeLessThan(balanced.size);
    expect(widthOf(lossless.data)).toBe(1500);
  });

  it('takes overrides of the picture settings', async () => {
    const result = await compressPdf(input, { images: { targetPpi: 100, quality: 0.4 } });
    expect(widthOf(result.data)).toBe(500);
  });

  it('takes an ArrayBuffer, a Blob and a Buffer', async () => {
    const sizes = [];
    for (const value of [input.slice().buffer, new Blob([input.slice()]), Buffer.from(input)])
      sizes.push((await compressPdf(value)).originalSize);
    expect(sizes).toEqual([input.length, input.length, input.length]);
  });
});

describe('target size', () => {
  const input = photoPdf();

  it('reaches a target with the gentlest setting that fits', async () => {
    const balanced = await compressPdf(input);
    const easy = await compressPdf(input, { targetBytes: balanced.size + 1000 });
    expect(easy.reachedTarget).toBe(true);
    expect(easy.size).toBeLessThanOrEqual(balanced.size + 1000);
    const hard = await compressPdf(input, { targetBytes: Math.round(balanced.size / 4) });
    expect(hard.reachedTarget).toBe(true);
    expect(hard.size).toBeLessThanOrEqual(balanced.size / 4);
    expect(await textOf(hard.data)).toEqual(['Hello compressed world']);
  });

  it('returns the smallest result when nothing fits', async () => {
    const result = await compressPdf(input, { targetBytes: 500 });
    expect(result.reachedTarget).toBe(false);
    expect(result.size).toBeLessThan((await compressPdf(input, { level: 'strong' })).size);
  });

  it('leaves a file that already fits alone', async () => {
    const result = await compressPdf(input, { targetBytes: input.length });
    expect(result).toMatchObject({ reachedTarget: true, changed: false, size: input.length });
    expect(result.data).toEqual(input);
  });
});

describe('pictures', () => {
  it('shares one replacement between pages that share a picture, and merges identical copies', async () => {
    const b = new Builder();
    const data = photo(800, 600);
    const shared = b.image(800, 600, data);
    const copy = b.image(800, 600, data);
    const input = b.build([drawing(shared, 200, 150), drawing(shared, 200, 150), drawing(copy, 200, 150)]);
    const result = await compressPdf(input);
    expect(imagesOf(result.data)).toBe(1);
    expect(result.report.images).toMatchObject({ found: 2, changed: 2 });
    expect(difference(await render(input, 3), await render(result.data, 3))).toBeLessThan(3);
  });

  it('keeps the resolution a picture needs at its largest placement', async () => {
    const b = new Builder();
    const image = b.image(1200, 900, photo(1200, 900));
    const input = b.build([drawing(image, 100, 75), drawing(image, 576, 432)]);
    const result = await compressPdf(input);
    expect(widthOf(result.data)).toBe(1200);
  });

  it('follows forms inside forms with their matrices and resources', async () => {
    const b = new Builder();
    const image = b.image(900, 900, photo(900, 900));
    const inner = b.stream(
      `/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Matrix [2 0 0 2 0 0] /Resources << /XObject << /I ${image} 0 R >> >>`,
      'q 108 0 0 108 0 0 cm /I Do Q',
    );
    const outer = b.stream(
      `/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Resources << /XObject << /F ${inner} 0 R >> >>`,
      '/F Do',
    );
    const input = b.build([{ resources: `/XObject << /O ${outer} 0 R >>`, content: '/O Do' }]);
    // Drawn 216 points (3 inches) wide: 300 ppi.
    const result = await compressPdf(input);
    expect(widthOf(result.data)).toBe(450);
  });

  it('passes over inline images and strings that look like operators', async () => {
    const b = new Builder();
    const image = b.image(900, 900, photo(900, 900));
    const inline = 'BI /W 2 /H 2 /CS /G /BPC 8 ID \x00EI\x10 EI';
    const input = b.build([
      {
        resources: `/XObject << /Im0 ${image} 0 R >>`,
        content: `q ${inline} Q (q 9999 0 0 9999 0 0 cm /Im0 Do) pop q 216 0 0 216 0 0 cm /Im0 Do Q`,
      },
    ]);
    const result = await compressPdf(input);
    expect(widthOf(result.data)).toBe(450);
    expect(result.report.images.skipped).toContainEqual({ reason: 'inline', count: 1 });
  });

  it('does not resample pictures of unknown drawn size', async () => {
    const b = new Builder();
    const image = b.image(900, 900, photo(900, 900));
    const appearance = b.stream(
      `/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /I ${image} 0 R >> >>`,
      '/I Do',
    );
    const annot = b.add(`<< /Type /Annot /Subtype /Stamp /Rect [0 0 100 100] /AP << /N ${appearance} 0 R >> >>`);
    const input = b.build([{ ...drawing(image, 100, 100), extra: `/Annots [${annot} 0 R]` }]);
    const result = await compressPdf(input);
    expect(result.report.images.skipped).toEqual([{ reason: 'unknown-size', count: 1 }]);
    expect(widthOf(result.data)).toBe(900);
  });

  it('survives a broken content stream', async () => {
    const b = new Builder();
    const image = b.image(900, 900, photo(900, 900));
    const input = b.build([
      {
        resources: `/XObject << /Im0 ${image} 0 R >>`,
        content: ') > ] Q Q cm /Missing Do 216 0 0 216 0 0 cm /Im0 Do BI /W 1 ID',
      },
    ]);
    expect(widthOf((await compressPdf(input)).data)).toBe(450);
  });

  it('resamples a soft mask with its picture', async () => {
    const b = new Builder();
    const mask = b.image(1200, 900, photo(1200, 900, 1, 5), '/ColorSpace /DeviceGray /BitsPerComponent 8');
    const image = b.image(1200, 900, photo(1200, 900), `/ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ${mask} 0 R`);
    const input = b.build([drawing(image, 288, 216)]);
    const result = await compressPdf(input);
    const widths = [...asText(result.data).matchAll(/\/Width (\d+)/g)].map((m) => Number(m[1]));
    expect(widths).toEqual([600, 600]);
    expect(difference(await render(input), await render(result.data))).toBeLessThan(3);
  });

  it.each([
    ['gray.jpg', '/ColorSpace /DeviceGray'],
    ['rgb.jpg', '/ColorSpace /DeviceRGB'],
    ['cmyk.jpg', '/ColorSpace /DeviceCMYK /Decode [1 0 1 0 1 0 1 0]'],
  ])('resamples %s in its own colour space', async (name, colour) => {
    const b = new Builder();
    const image = b.jpeg(240, 180, fixture(name), colour);
    const input = b.build([drawing(image, 72, 54)]);
    const result = await compressPdf(input);
    expect(result.changed).toBe(true);
    expect(asText(result.data)).toContain(colour.split(' /Decode')[0]);
    expect(widthOf(result.data)).toBeLessThan(240);
    expect(difference(await render(input, 1, 1), await render(result.data, 1, 1))).toBeLessThan(2);
  });

  it('resamples an Indexed picture into its base space', async () => {
    const b = new Builder();
    const table = b.stream(
      '',
      Uint8Array.from({ length: 768 }, (_, i) => (i % 3 === 0 ? i / 3 : 255 - i / 3)),
    );
    const image = b.image(
      1200,
      900,
      photo(1200, 900, 1),
      `/ColorSpace [/Indexed /DeviceRGB 255 ${table} 0 R] /BitsPerComponent 8`,
    );
    const input = b.build([drawing(image, 144, 108)]);
    const result = await compressPdf(input);
    expect(widthOf(result.data)).toBe(300);
    expect(asText(result.data)).toContain('/ColorSpace /DeviceRGB');
    expect(difference(await render(input, 1, 1), await render(result.data, 1, 1))).toBeLessThan(6);
  });
});

describe('black and white pictures', () => {
  const [width, height] = [1700, 2200];
  const rows = textBitmap(width, height);

  const scan = (extra: string, data = rows, version = '1.3') => {
    const b = new Builder();
    const image = b.image(width, height, data, extra);
    // 200 ppi: the lossless path only.
    return b.build([drawing(image, 612, 792)], { version });
  };

  it.each([
    ['DeviceGray', '/ColorSpace /DeviceGray /BitsPerComponent 1'],
    ['inverted DeviceGray', '/ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0]'],
    ['a stencil mask', '/ImageMask true /BitsPerComponent 1'],
    ['a black and white palette', '/ColorSpace [/Indexed /DeviceRGB 1 <000000FFFFFF>] /BitsPerComponent 1'],
    ['a white and black palette', '/ColorSpace [/Indexed /DeviceGray 1 <FF00>] /BitsPerComponent 1'],
  ])('%s becomes JBIG2 without changing a pixel', async (_, extra) => {
    const input = scan(extra);
    const result = await compressPdf(input, { level: 'lossless' });
    expect(asText(result.data)).toMatch(/JBIG2Decode|CCITTFaxDecode/);
    expect(asText(result.data)).toMatch(/^%PDF-1\.[5-7]/);
    expect(result.size).toBeLessThan(input.length);
    expect(difference(await render(input, 1, 1), await render(result.data, 1, 1))).toBeLessThan(0.01);
  });

  it('leaves palettes of other colours', async () => {
    const input = scan('/ColorSpace [/Indexed /DeviceRGB 1 <FF0000FFFFFF>] /BitsPerComponent 1');
    const result = await compressPdf(input, { level: 'lossless' });
    expect(asText(result.data)).not.toMatch(/JBIG2Decode|CCITTFaxDecode/);
  });

  it('resamples a picture far above the limit, keeping ink as ink', async () => {
    const b = new Builder();
    const image = b.image(width, height, rows, '/ColorSpace /DeviceGray /BitsPerComponent 1');
    const input = b.build([drawing(image, 204, 264)]); // 600 ppi
    const result = await compressPdf(input);
    expect(widthOf(result.data)).toBe(Math.round((width * 200) / 600));
    expect(difference(await render(input, 1, 1), await render(result.data, 1, 1))).toBeLessThan(8);
  });

  it('converts a 1-bit mask of a picture', async () => {
    const b = new Builder();
    const mask = b.image(width, height, rows, '/ImageMask true /BitsPerComponent 1');
    const image = b.image(300, 300, photo(300, 300), `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask ${mask} 0 R`);
    const input = b.build([drawing(image, 612, 792)]);
    const result = await compressPdf(input);
    expect(asText(result.data)).toMatch(/JBIG2Decode|CCITTFaxDecode/);
    expect(difference(await render(input, 1, 1), await render(result.data, 1, 1))).toBeLessThan(0.01);
  });
});

describe('structure', () => {
  it('packs objects into object streams and drops unused and duplicate ones', async () => {
    const b = new Builder();
    const fonts = Array.from({ length: 30 }, () => b.font());
    b.add('<< /Nobody (points at this) >>');
    const input = b.build(
      fonts.map((f) => ({ resources: `/Font << /F1 ${f} 0 R >>`, content: 'BT /F1 12 Tf (a) Tj ET' })),
    );
    const result = await compressPdf(input, { level: 'lossless' });
    const text = asText(result.data);
    expect(text).toContain('/ObjStm');
    expect(text).toContain('/XRef');
    expect(result.size).toBeLessThan(input.length / 2);
  });

  it('gives the same bytes every time for a file without an identifier', async () => {
    const input = photoPdf();
    expect(asText(input)).not.toContain('/ID');
    const first = await compressPdf(input);
    expect(asText(first.data)).toContain('/ID');
    expect((await compressPdf(input)).data).toEqual(first.data);
  });

  it('keeps a PDF/A-1 claim valid: no object streams, readable metadata', async () => {
    const b = new Builder();
    const xmp = '<x:xmpmeta><rdf:Description pdfaid:part="1" pdfaid:conformance="B"/></x:xmpmeta>';
    const meta = b.stream('/Type /Metadata /Subtype /XML', xmp);
    const image = b.image(1000, 1000, photo(1000, 1000));
    const input = b.build([drawing(image, 240, 240)], { catalog: `/Metadata ${meta} 0 R`, version: '1.4' });
    const result = await compressPdf(input, { level: 'strong' });
    const text = asText(result.data);
    expect(result.changed).toBe(true);
    expect(text).toMatch(/^%PDF-1\.4/);
    expect(text).not.toContain('/ObjStm');
    expect(text).toContain(xmp);
    expect(text).toContain('trailer');
    expect(await textOf(result.data)).toEqual(['']);
  });

  it('repairs a wrong cross-reference table, a wrong length and a truncated end', async () => {
    const good = photoPdf();
    const text = asText(good);
    const cases = [
      latin1(text.replace(/startxref\n\d+/, 'startxref\n12')),
      latin1(text.replace(/\/Length \d+ >>\nstream\nq/, '/Length 3 >>\nstream\nq')),
      good.slice(0, text.lastIndexOf('xref\n0')),
    ];
    for (const input of cases) {
      const result = await compressPdf(input);
      expect(result.report.repaired).toBe(true);
      expect(await textOf(result.data)).toEqual(['Hello compressed world']);
    }
  });
});

describe('refusals', () => {
  const code = async (p: Promise<unknown>) =>
    (
      await p.then(
        () => undefined,
        (e: PdfSlimError) => e,
      )
    )?.code;

  function signed(): Uint8Array {
    const b = new Builder();
    const value = b.add('<< /Type /Sig /Filter /Adobe.PPKLite /ByteRange [0 1 2 3] /Contents <00> >>');
    const field = b.add(`<< /FT /Sig /T (s) /V ${value} 0 R >>`);
    const image = b.image(900, 900, photo(900, 900));
    return b.build([drawing(image, 216, 216)], { catalog: `/AcroForm << /Fields [${field} 0 R] >>` });
  }

  it('refuses a signed file unless told otherwise', async () => {
    const input = signed();
    expect(await code(compressPdf(input))).toBe('signed');
    expect((await inspectPdf(input)).signed).toBe(true);
    expect((await compressPdf(input, { signed: 'allow' })).changed).toBe(true);
  });

  it('refuses what is not a PDF', async () => {
    expect(await code(compressPdf(latin1('hello')))).toBe('not-a-pdf');
    expect(await code(compressPdf(new Uint8Array(0)))).toBe('not-a-pdf');
    expect(await code(compressPdf(latin1('%PDF-1.7\nnothing here')))).toBe('damaged');
  });

  it('applies limits', async () => {
    const input = photoPdf();
    expect(await code(compressPdf(input, { limits: { maxFileBytes: 100 } }))).toBe('limit');
    expect(await code(compressPdf(input, { limits: { maxObjects: 2 } }))).toBe('limit');
    const small = await compressPdf(input, { limits: { maxImageSamples: 100 } });
    expect(small.report.images.skipped).toEqual([{ reason: 'too-large', count: 1 }]);
  });

  it('inspects a file', async () => {
    expect(await inspectPdf(photoPdf())).toEqual({ pages: 1, images: 1, encrypted: false, signed: false });
  });
});

describe('encryption', () => {
  const code = async (p: Promise<unknown>) =>
    (
      await p.then(
        () => undefined,
        (e: PdfSlimError) => e,
      )
    )?.code;

  it.each(['rc4', 'aes128', 'aes256'])('%s: opens owner-only files and keeps them encrypted', async (name) => {
    const input = fixture(`${name}-owner.pdf`);
    const result = await compressPdf(input, { level: 'lossless' });
    const data = result.changed ? result.data : input;
    expect(asText(data)).toContain('/Encrypt');
    expect(await textOf(data)).toEqual(['Secret words stay here']);
    expect((await inspectPdf(data)).encrypted).toBe(true);
  });

  it.each(['rc4', 'aes128', 'aes256'])('%s: needs the user password', async (name) => {
    const input = fixture(`${name}-user.pdf`);
    expect(await code(compressPdf(input))).toBe('password-required');
    expect(await code(compressPdf(input, { password: 'no' }))).toBe('wrong-password');
    const result = await compressPdf(input, { password: 'open sesame' });
    expect(await textOf(result.data, 'open sesame')).toEqual(['Secret words stay here']);
    await expect(textOf(result.data)).rejects.toThrow(/password/i);
  });
});

describe('cancel and progress', () => {
  const input = photoPdf();

  it('reports progress that never goes back and ends at 1', async () => {
    for (const targetBytes of [undefined, 20_000]) {
      const seen: number[] = [];
      await compressPdf(input, { targetBytes, onProgress: (p) => seen.push(p.fraction) });
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
      expect(seen.at(-1)).toBe(1);
    }
  });

  it('rejects with the reason of the signal', async () => {
    const reason = new Error('stop');
    await expect(compressPdf(input, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    const controller = new AbortController();
    const running = compressPdf(input, {
      signal: controller.signal,
      onProgress: (p) => p.step === 'images' && controller.abort(reason),
    });
    await expect(running).rejects.toBe(reason);
  });
});
