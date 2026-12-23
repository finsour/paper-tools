// A JPEG decoder written from ITU-T T.81 | ISO/IEC 10918-1: the frame and scan syntax (Annex B), sequential
// Huffman decoding (Annex F: F.2.2 DC and AC coefficients, F.2.2.3 the decoding tables), progressive decoding (Annex G.1.2:
// spectral selection and successive approximation, EOB runs), restart intervals (B.2.4.4, B.2.5), the inverse DCT (A.3.3); the colour
// model from JFIF 1.02 (YCbCr with the full-range BT.601 matrix) and Adobe Technical Note 5116 (the APP14 "Adobe" segment and its
// transform flag: RGB, YCbCr, CMYK, YCCK). No code from other decoders. Not supported (JpegError): arithmetic coding, lossless and
// hierarchical frames, 12-bit samples, DNL-defined heights.

import { finish } from './output.js';
import { JpegError, type Component, type DecodedJpeg, type Frame, type Huffman } from './types.js';

export interface JpegDecodeOptions {
  /**
   * The colour transform when the file has no Adobe segment (which always wins, as ISO 32000-2 §7.4.8 says of /ColorTransform).
   * Default: 1 for three components, 0 otherwise.
   */
  colorTransform?: 0 | 1;
  /** Refuse images with more pixels than this (default 100 million). */
  maxPixels?: number;
}

const FAST_BITS = 9;

/** The decoding tables of F.2.2.3 from BITS (counts per length 1..16) and HUFFVAL, with a lookahead table for codes up to 9 bits. */
function buildHuffman(counts: Uint8Array, values: Uint8Array): Huffman {
  const maxcode = new Int32Array(18).fill(-1);
  const valptr = new Int32Array(17);
  const mincode = new Int32Array(17);
  const fast = new Uint16Array(1 << FAST_BITS);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    const n = counts[len - 1];
    if (n) {
      valptr[len] = k;
      mincode[len] = code;
      for (let i = 0; i < n; i++, k++, code++) {
        if (code >= 1 << len) throw new JpegError('A Huffman table is invalid.');
        if (len <= FAST_BITS) {
          const shift = FAST_BITS - len;
          const first = code << shift;
          for (let j = 0; j < 1 << shift; j++) fast[first + j] = (len << 8) | values[k];
        }
      }
      maxcode[len] = code - 1;
    }
    code <<= 1;
  }
  maxcode[17] = 0x7fffffff; // sentinel: a code longer than 16 bits is corrupt
  return { fast, maxcode, valptr, mincode, values };
}

/** Bits of the entropy-coded data (F.2.2.5): 0xFF00 is a data byte 0xFF, any other marker ends the data, which then reads as zeros. */
class Bits {
  private buf = 0;
  private cnt = 0;
  /** Offset of the marker that ended the data, or -1. */
  marker = -1;
  constructor(
    private readonly d: Uint8Array,
    public pos: number,
  ) {}

  private fill(): void {
    const d = this.d;
    // Two plain bytes at once, the common case.
    if (this.cnt <= 16 && this.marker < 0 && this.pos + 1 < d.length) {
      const b0 = d[this.pos];
      const b1 = d[this.pos + 1];
      if (b0 !== 0xff && b1 !== 0xff) {
        this.buf = (this.buf << 16) | (b0 << 8) | b1;
        this.cnt += 16;
        this.pos += 2;
        return;
      }
    }
    while (this.cnt <= 24) {
      let b = 0;
      if (this.marker < 0 && this.pos < d.length) {
        b = d[this.pos];
        if (b === 0xff) {
          const next = d[this.pos + 1];
          if (next === 0x00) this.pos += 2;
          else {
            this.marker = this.pos;
            b = 0;
          }
        } else this.pos++;
      }
      this.buf = (this.buf << 8) | b;
      this.cnt += 8;
    }
  }

  bit(): number {
    if (this.cnt < 1) this.fill();
    this.cnt--;
    return (this.buf >>> this.cnt) & 1;
  }

  /** RECEIVE(s): s bits as an unsigned number. */
  receive(s: number): number {
    if (s === 0) return 0;
    if (this.cnt < s) this.fill();
    this.cnt -= s;
    return (this.buf >>> this.cnt) & ((1 << s) - 1);
  }

  /** RECEIVE then EXTEND (F.2.2.1): s bits as a signed difference. */
  signed(s: number): number {
    if (s === 0) return 0;
    const v = this.receive(s);
    return v < 1 << (s - 1) ? v - (1 << s) + 1 : v;
  }

  decode(h: Huffman): number {
    if (this.cnt < 16) this.fill();
    const look = (this.buf >>> (this.cnt - FAST_BITS)) & ((1 << FAST_BITS) - 1);
    const e = h.fast[look];
    if (e) {
      this.cnt -= e >> 8;
      return e & 0xff;
    }
    for (let len = FAST_BITS + 1; len <= 16; len++) {
      const code = (this.buf >>> (this.cnt - len)) & ((1 << len) - 1);
      if (code <= h.maxcode[len]) {
        this.cnt -= len;
        return h.values[h.valptr[len] + code - h.mincode[len]];
      }
    }
    throw new JpegError('The image data is damaged (no such Huffman code).');
  }

  /** At a restart interval: drop the bits left in the byte, skip the RSTn marker if it is there, and start reading again. */
  restart(): void {
    this.buf = 0;
    this.cnt = 0;
    let p = this.marker >= 0 ? this.marker : this.pos;
    // Tolerate stray bytes before the marker; stop at any marker.
    while (p + 1 < this.d.length && !(this.d[p] === 0xff && this.d[p + 1] !== 0 && this.d[p + 1] !== 0xff)) p++;
    if (p + 1 < this.d.length && this.d[p + 1] >= 0xd0 && this.d[p + 1] <= 0xd7) {
      this.pos = p + 2;
      this.marker = -1;
    } else {
      this.pos = p;
      this.marker = p < this.d.length ? p : -1;
    }
  }
}

/** Decodes a JPEG (JFIF, Adobe, or a bare stream as PDF's DCTDecode holds it) into interleaved 8-bit samples. */
export function decodeJpeg(data: Uint8Array, opts: JpegDecodeOptions = {}): DecodedJpeg {
  const d = data;
  if (d.length < 4 || d[0] !== 0xff || d[1] !== 0xd8) throw new JpegError('Not a JPEG file.');
  const maxPixels = opts.maxPixels ?? 100_000_000;
  const qt: (Uint16Array | undefined)[] = [];
  const dcTables: (Huffman | undefined)[] = [];
  const acTables: (Huffman | undefined)[] = [];
  let frame: Frame | undefined;
  let restartInterval = 0;
  let adobe: number | undefined;
  let eobrun = 0;
  let i = 2;
  const u16 = (p: number) => (d[p] << 8) | d[p + 1];
  scan: while (i < d.length) {
    if (d[i] !== 0xff) {
      i++;
      continue;
    }
    const m = d[i + 1];
    if (m === undefined) break;
    if (m === 0xff) {
      i++;
      continue; // fill byte
    }
    i += 2;
    if (m === 0xd9) break; // EOI
    if (m === 0xd8 || m === 0x01 || m === 0x00 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (i + 2 > d.length) break;
    const len = u16(i);
    if (len < 2) throw new JpegError('A JPEG segment is damaged.');
    const s = i + 2;
    const end = Math.min(d.length, i + len);
    i += len;
    switch (m) {
      case 0xc0:
      case 0xc1:
      case 0xc2: {
        if (frame) throw new JpegError('A JPEG with two frames is not supported.');
        if (d[s] !== 8) throw new JpegError('Only 8-bit JPEG images are supported.');
        const height = u16(s + 1);
        const width = u16(s + 3);
        const n = d[s + 5];
        if (!width || !height) throw new JpegError('A JPEG without a height in its frame header is not supported.');
        if (n !== 1 && n !== 3 && n !== 4) throw new JpegError(`A JPEG with ${n} colour components is not supported.`);
        if (width * height > maxPixels) throw new JpegError('The image is too large.');
        const comps: Component[] = [];
        for (let c = 0; c < n; c++) {
          const p = s + 6 + c * 3;
          const h = d[p + 1] >> 4;
          const v = d[p + 1] & 15;
          if (h < 1 || h > 4 || v < 1 || v > 4) throw new JpegError('A JPEG sampling factor is invalid.');
          comps.push({
            id: d[p],
            h,
            v,
            tq: d[p + 2] & 3,
            w: 0,
            ht: 0,
            bw: 0,
            bh: 0,
            coef: new Int16Array(0),
            last: new Uint8Array(0),
            pred: 0,
          });
        }
        const hmax = Math.max(...comps.map((c) => c.h));
        const vmax = Math.max(...comps.map((c) => c.v));
        const mcusX = Math.ceil(width / (8 * hmax));
        const mcusY = Math.ceil(height / (8 * vmax));
        for (const c of comps) {
          c.w = Math.ceil((width * c.h) / hmax);
          c.ht = Math.ceil((height * c.v) / vmax);
          c.bw = mcusX * c.h;
          c.bh = mcusY * c.v;
          c.coef = new Int16Array(c.bw * c.bh * 64);
          c.last = new Uint8Array(c.bw * c.bh).fill(m === 0xc2 ? 63 : 0);
        }
        frame = { progressive: m === 0xc2, width, height, hmax, vmax, mcusX, mcusY, comps };
        break;
      }
      case 0xc3:
      case 0xc5:
      case 0xc6:
      case 0xc7:
      case 0xcb:
      case 0xcd:
      case 0xce:
      case 0xcf:
        throw new JpegError('Lossless and hierarchical JPEG images are not supported.');
      case 0xc9:
      case 0xca:
      case 0xcc:
        throw new JpegError('Arithmetic-coded JPEG images are not supported.');
      case 0xc4: {
        let p = s;
        while (p + 17 <= end) {
          const tc = d[p] >> 4;
          const th = d[p] & 3;
          const counts = d.subarray(p + 1, p + 17);
          let total = 0;
          for (let k = 0; k < 16; k++) total += counts[k];
          if (p + 17 + total > end || total > 256) throw new JpegError('A Huffman table is damaged.');
          const table = buildHuffman(counts, d.slice(p + 17, p + 17 + total));
          (tc === 0 ? dcTables : acTables)[th] = table;
          p += 17 + total;
        }
        break;
      }
      case 0xdb: {
        let p = s;
        while (p < end) {
          const pq = d[p] >> 4;
          const tq = d[p] & 3;
          const t = new Uint16Array(64);
          if (p + 1 + 64 * (pq ? 2 : 1) > end) throw new JpegError('A quantisation table is damaged.');
          for (let k = 0; k < 64; k++) t[k] = pq ? u16(p + 1 + k * 2) : d[p + 1 + k];
          qt[tq] = t;
          p += 1 + 64 * (pq ? 2 : 1);
        }
        break;
      }
      case 0xdd:
        restartInterval = u16(s);
        break;
      case 0xee:
        // APP14 "Adobe": version (2), flags0 (2), flags1 (2), transform (1).
        if (
          end - s >= 12 &&
          d[s] === 0x41 &&
          d[s + 1] === 0x64 &&
          d[s + 2] === 0x6f &&
          d[s + 3] === 0x62 &&
          d[s + 4] === 0x65
        )
          adobe = d[s + 11];
        break;
      case 0xda: {
        if (!frame) throw new JpegError('The image data comes before the frame header.');
        const ns = d[s];
        const scomps: Component[] = [];
        for (let k = 0; k < ns; k++) {
          const id = d[s + 1 + k * 2];
          const c = frame.comps.find((x) => x.id === id);
          if (!c) throw new JpegError('A scan names a component the frame does not have.');
          const t = d[s + 2 + k * 2];
          c.dc = dcTables[t >> 4];
          c.ac = acTables[t & 15];
          scomps.push(c);
        }
        const q = s + 1 + ns * 2;
        const ss = d[q];
        const se = d[q + 1];
        const ah = d[q + 2] >> 4;
        const al = d[q + 2] & 15;
        const bits = new Bits(d, end);
        eobrun = decodeScan(
          frame,
          scomps,
          bits,
          restartInterval,
          frame.progressive ? ss : 0,
          frame.progressive ? se : 63,
          ah,
          al,
          eobrun,
        );
        // Continue at the marker that ended the scan.
        i = bits.marker >= 0 ? bits.marker : bits.pos;
        while (i + 1 < d.length && !(d[i] === 0xff && d[i + 1] !== 0 && !(d[i + 1] >= 0xd0 && d[i + 1] <= 0xd7))) i++;
        continue scan;
      }
      default:
        break; // APPn, COM, DNL: nothing we need
    }
  }
  if (!frame) throw new JpegError('The JPEG has no frame header.');
  return finish(frame, qt, adobe, opts.colorTransform);
}

/** Decodes one scan into the components' coefficients; returns the EOB run left over (progressive AC scans). */
function decodeScan(
  f: Frame,
  comps: Component[],
  bits: Bits,
  ri: number,
  ss: number,
  se: number,
  ah: number,
  al: number,
  eobrun: number,
): number {
  for (const c of comps) {
    c.pred = 0;
    if ((ss === 0 && ah === 0 && !c.dc) || (se > 0 && !c.ac && !(ss === 0 && f.progressive)))
      throw new JpegError('A scan uses a Huffman table that was not defined.');
  }
  if (f.progressive && ss > 0 && comps.length !== 1)
    throw new JpegError('A progressive AC scan has several components.');
  eobrun = 0;
  const one = comps.length === 1;
  const c0 = comps[0];
  // A scan of one component covers its own blocks in raster order (A.2.2); several components go MCU by MCU (A.2.3).
  const unitsX = one ? Math.ceil(c0.w / 8) : f.mcusX;
  const unitsY = one ? Math.ceil(c0.ht / 8) : f.mcusY;
  const total = unitsX * unitsY;
  const block = (c: Component, off: number): void => {
    const z = c.coef;
    if (!f.progressive) {
      // F.2.2.1 and F.2.2.2
      const t = bits.decode(c.dc!);
      c.pred += bits.signed(t);
      z[off] = c.pred;
      const ac = c.ac!;
      let last = 0;
      for (let k = 1; k < 64;) {
        const rs = bits.decode(ac);
        const r = rs >> 4;
        const s = rs & 15;
        if (s === 0) {
          if (r !== 15) break;
          k += 16;
          continue;
        }
        k += r;
        if (k > 63) break;
        z[off + k] = bits.signed(s);
        last = k++;
      }
      c.last[off >> 6] = last;
      return;
    }
    if (ss === 0) {
      // G.1.2.1: DC first and refinement scans
      if (ah === 0) {
        const t = bits.decode(c.dc!);
        c.pred += bits.signed(t);
        z[off] = c.pred * (1 << al);
      } else if (bits.bit()) z[off] |= 1 << al;
      return;
    }
    if (ah === 0) {
      // G.1.2.2: AC first scans
      if (eobrun > 0) {
        eobrun--;
        return;
      }
      for (let k = ss; k <= se;) {
        const rs = bits.decode(c.ac!);
        const r = rs >> 4;
        const s = rs & 15;
        if (s === 0) {
          if (r < 15) {
            eobrun = (1 << r) - 1 + bits.receive(r);
            break;
          }
          k += 16;
          continue;
        }
        k += r;
        if (k > se) break;
        z[off + k] = bits.signed(s) * (1 << al);
        k++;
      }
      return;
    }
    // G.1.2.3: AC refinement scans. Coefficients already non-zero get one correction bit each as they are passed; new ones are +-1 << al.
    const p1 = 1 << al;
    const m1 = -1 << al;
    let k = ss;
    if (eobrun <= 0) {
      while (k <= se) {
        const rs = bits.decode(c.ac!);
        let r = rs >> 4;
        const s = rs & 15;
        let value = 0;
        if (s === 0) {
          if (r < 15) {
            eobrun = (1 << r) + bits.receive(r);
            break; // the rest of this band gets correction bits below
          }
          // ZRL: sixteen zero coefficients (r counts down to the 16th)
        } else value = bits.bit() ? p1 : m1;
        while (k <= se) {
          const o = off + k;
          if (z[o] !== 0) {
            if (bits.bit() && (z[o] & p1) === 0) z[o] += z[o] >= 0 ? p1 : m1;
            k++;
          } else {
            if (r === 0) {
              if (value) z[o] = value;
              k++;
              break;
            }
            r--;
            k++;
          }
        }
      }
    }
    if (eobrun > 0) {
      for (; k <= se; k++) {
        const o = off + k;
        if (z[o] !== 0 && bits.bit() && (z[o] & p1) === 0) z[o] += z[o] >= 0 ? p1 : m1;
      }
      eobrun--;
    }
  };
  for (let u = 0; u < total; u++) {
    if (ri && u > 0 && u % ri === 0) {
      bits.restart();
      for (const c of comps) c.pred = 0;
      eobrun = 0;
    }
    const ux = u % unitsX;
    const uy = (u / unitsX) | 0;
    if (one) block(c0, (uy * c0.bw + ux) * 64);
    else
      for (const c of comps)
        for (let v = 0; v < c.v; v++)
          for (let h = 0; h < c.h; h++) block(c, ((uy * c.v + v) * c.bw + ux * c.h + h) * 64);
  }
  return eobrun;
}

// ---- inverse DCT (A.3.3), separable, with the even/odd split of the 8-point transform ------------------------------------------
// f(x) = 1/2 sum_u C(u) F(u) cos((2x+1) u pi / 16), C(0) = 1/sqrt 2. For x and 7-x the even-u terms are equal and the odd-u terms
// change sign, so f(x) = E(x) + O(x), f(7-x) = E(x) - O(x) (x = 0..3); E splits once more over u = 0, 4 and u = 2, 6.
// K(n) is 1/2 cos(n pi / 16); K4 is also the weight of u = 0.
