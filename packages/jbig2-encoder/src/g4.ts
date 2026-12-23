/** ITU-T T.6 (Group 4) two-dimensional coding, with the run length codes of ITU-T T.4 Tables 2 and 3. */
import { bytesPerRow, checkBitmap, lastByteMask, type Bitmap } from './bitmap.js';
import { ByteWriter } from './bytes.js';

/** A code word as [bits, length]. */
type Code = readonly [number, number];

const codes = (words: string): Code[] => words.split(' ').map((word) => [parseInt(word, 2), word.length]);

// Make-up codes from 1792 on, shared by both colours.
const LONG_MAKEUP =
  ' 00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110' +
  ' 000000010111 000000011100 000000011101 000000011110 000000011111';

// Per colour: terminating codes for runs 0..63, then make-up codes for 64, 128, ... 2560.
const WHITE = /* @__PURE__ */ codes(
  '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010' +
    ' 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010' +
    ' 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001' +
    ' 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100' +
    ' 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011' +
    ' 00110100 11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100' +
    ' 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010' +
    ' 011011011 010011000 010011001 010011010 011000 010011011' +
    LONG_MAKEUP,
);
const BLACK = /* @__PURE__ */ codes(
  '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111' +
    ' 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000' +
    ' 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001' +
    ' 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110' +
    ' 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101' +
    ' 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100' +
    ' 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011' +
    ' 000000101100 000001011010 000001100110 000001100111 0000001111 000011001000 000011001001 000001011011' +
    ' 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011' +
    ' 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110' +
    ' 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011' +
    ' 0000001100100 0000001100101' +
    LONG_MAKEUP,
);

const PASS: Code = [0b0001, 4];
const HORIZONTAL: Code = [0b001, 3];
/** Indexed by a1 - b1 + 3: VL3, VL2, VL1, V0, VR1, VR2, VR3. */
const VERTICAL: readonly Code[] = [
  [0b0000010, 7],
  [0b000010, 6],
  [0b010, 3],
  [0b1, 1],
  [0b011, 3],
  [0b000011, 6],
  [0b0000011, 7],
];
const END_OF_LINE: Code = [1, 12];

class BitWriter {
  private readonly out = new ByteWriter();
  private pending = 0;
  private count = 0;

  write([bits, length]: Code): void {
    this.pending = (this.pending << length) | bits;
    this.count += length;
    while (this.count >= 8) {
      this.count -= 8;
      this.out.push((this.pending >>> this.count) & 0xff);
    }
  }

  writeRun(table: readonly Code[], length: number): void {
    for (; length >= 2624; length -= 2560) this.write(table[63 + 40]);
    if (length >= 64) this.write(table[63 + (length >> 6)]);
    this.write(table[length & 63]);
  }

  finish(): Uint8Array {
    if (this.count) this.write([0, 8 - this.count]);
    return this.out.finish();
  }
}

/**
 * Writes the positions where the colour changes (the row starts white), followed by the width
 * as a sentinel often enough for a2 and b2 to exist.
 */
function findChanges(data: Uint8Array, start: number, width: number, changes: Int32Array): void {
  const stride = bytesPerRow(width);
  let count = 0;
  let previous = 0;
  for (let i = 0; i < stride; i++) {
    const byte = i === stride - 1 ? data[start + i] & lastByteMask(width) : data[start + i];
    // A bit is set where a pixel differs from the one before it.
    let differs = byte ^ ((byte >> 1) | (previous << 7));
    previous = byte & 1;
    while (differs) {
      const bit = Math.clz32(differs) - 24;
      const position = i * 8 + bit;
      if (position < width) changes[count++] = position;
      differs ^= 0x80 >> bit;
    }
  }
  changes.fill(width, count, count + 4);
}

/** The coding procedure of T.6 2.2 for one row, from the changing elements of it and of the row above. */
function encodeRow(out: BitWriter, reference: Int32Array, coding: Int32Array, width: number): void {
  let a0 = -1;
  let a = 0; // index of a1; its parity is the colour of a0 (even = white)
  let b = 0; // index of the first reference change right of a0
  while (a0 < width) {
    while (b > 0 && reference[b - 1] > a0) b--;
    while (reference[b] <= a0 && reference[b] < width) b++;
    const b1Index = b + ((b ^ a) & 1);
    const b1 = reference[b1Index];
    const b2 = reference[b1Index + 1];
    const a1 = coding[a];
    if (b2 < a1) {
      out.write(PASS);
      a0 = b2;
    } else if (Math.abs(a1 - b1) <= 3) {
      out.write(VERTICAL[a1 - b1 + 3]);
      a0 = a1;
      a++;
    } else {
      const a2 = coding[a + 1];
      out.write(HORIZONTAL);
      out.writeRun(a & 1 ? BLACK : WHITE, a1 - Math.max(a0, 0));
      out.writeRun(a & 1 ? WHITE : BLACK, a2 - a1);
      a0 = a2;
      a += 2;
    }
  }
}

/** The data of a CCITTFaxDecode stream with K -1, or of a TIFF strip with Compression 4. Ends with EOFB. */
export function encodeG4(bitmap: Bitmap): Uint8Array {
  checkBitmap(bitmap);
  const { width, height, data } = bitmap;
  const stride = bytesPerRow(width);
  const out = new BitWriter();
  // The reference of the first row is an imaginary white row.
  let reference = new Int32Array(width + 4).fill(width);
  let coding = new Int32Array(width + 4);
  for (let y = 0; y < height; y++) {
    findChanges(data, y * stride, width, coding);
    encodeRow(out, reference, coding, width);
    [reference, coding] = [coding, reference];
  }
  out.write(END_OF_LINE);
  out.write(END_OF_LINE);
  return out.finish();
}
