// A very small PDF writer (ISO 32000-2): one A4 page that shows one picture.

export interface PageImage {
  data: Uint8Array;
  width: number;
  height: number;
  colorSpace: 'DeviceGray' | 'DeviceRGB';
  bitsPerComponent: 1 | 8;
  /** Left out for raw samples. */
  filter?: string;
  decodeParms?: { K: number; Columns: number; Rows: number };
}

const A4 = { width: 595.28, height: 841.89 };

export function onePagePdf(image: PageImage): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (dictionary: string, stream?: Uint8Array) => {
    offsets.push(length);
    write(`${offsets.length} 0 obj\n`);
    if (stream) {
      write(`<< ${dictionary} /Length ${stream.length} >>\nstream\n`);
      write(stream);
      write('\nendstream');
    } else write(`<< ${dictionary} >>`);
    write('\nendobj\n');
  };

  // The picture is as large as fits on the page, in the middle of it.
  const scale = Math.min(A4.width / image.width, A4.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const place = [width, 0, 0, height, (A4.width - width) / 2, (A4.height - height) / 2].map((n) => n.toFixed(2));

  const { filter, decodeParms: parms } = image;
  write('%PDF-1.7\n');
  object('/Type /Catalog /Pages 2 0 R');
  object('/Type /Pages /Kids [3 0 R] /Count 1');
  object(
    `/Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] ` +
      '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R',
  );
  object('', encoder.encode(`q ${place.join(' ')} cm /Im0 Do Q`));
  object(
    `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
      `/ColorSpace /${image.colorSpace} /BitsPerComponent ${image.bitsPerComponent}` +
      (filter ? ` /Filter /${filter}` : '') +
      (parms ? ` /DecodeParms << /K ${parms.K} /Columns ${parms.Columns} /Rows ${parms.Rows} >>` : ''),
    image.data,
  );

  const xref = length;
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) write(`${String(offset).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const pdf = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    pdf.set(part, at);
    at += part.length;
  }
  return pdf;
}
