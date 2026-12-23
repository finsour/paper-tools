/** MQ arithmetic encoder of ITU-T T.88 Annex E, with its probability table (Table E.1). */
import { ByteWriter } from './bytes.js';

// For each of the 47 states: Qe (hex), next state after MPS, next state after LPS, switch MPS.
const TABLE =
  '5601 1 1 1,3401 2 6 0,1801 3 9 0,0ac1 4 12 0,0521 5 29 0,0221 38 33 0,5601 7 6 1,5401 8 14 0,4801 9 14 0,' +
  '3801 10 14 0,3001 11 17 0,2401 12 18 0,1c01 13 20 0,1601 29 21 0,5601 15 14 1,5401 16 14 0,5101 17 15 0,' +
  '4801 18 16 0,3801 19 17 0,3401 20 18 0,3001 21 19 0,2801 22 19 0,2401 23 20 0,2201 24 21 0,1c01 25 22 0,' +
  '1801 26 23 0,1601 27 24 0,1401 28 25 0,1201 29 26 0,1101 30 27 0,0ac1 31 28 0,09c1 32 29 0,08a1 33 30 0,' +
  '0521 34 31 0,0441 35 32 0,02a1 36 33 0,0221 37 34 0,0141 38 35 0,0111 39 36 0,0085 40 37 0,0049 41 38 0,' +
  '0025 42 39 0,0015 43 40 0,0009 44 41 0,0005 45 42 0,0001 45 43 0,5601 46 46 0';

// A context byte is (state << 1 | MPS), so these tables are indexed with it directly.
const QE = new Uint16Array(94);
const AFTER_MPS = new Uint8Array(94);
const AFTER_LPS = new Uint8Array(94);

TABLE.split(',').forEach((row, state) => {
  const [qe, mpsState, lpsState, flip] = row.split(' ');
  for (let mps = 0; mps < 2; mps++) {
    const index = (state << 1) | mps;
    QE[index] = parseInt(qe, 16);
    AFTER_MPS[index] = (Number(mpsState) << 1) | mps;
    AFTER_LPS[index] = (Number(lpsState) << 1) | (mps ^ Number(flip));
  }
});

export class MqEncoder {
  private readonly contexts: Uint8Array;
  private readonly out = new ByteWriter();
  private a = 0x8000;
  private c = 0;
  private ct = 12;
  /** The last byte produced, held back because a carry can still change it. -1 before the first. */
  private b = -1;

  constructor(contextCount: number) {
    this.contexts = new Uint8Array(contextCount);
  }

  encode(context: number, bit: number): void {
    const state = this.contexts[context];
    const qe = QE[state];
    let a = this.a - qe;
    if (bit === (state & 1)) {
      if (a & 0x8000) {
        this.a = a;
        this.c += qe;
        return;
      }
      if (a < qe) a = qe;
      else this.c += qe;
      this.contexts[context] = AFTER_MPS[state];
    } else {
      if (a < qe) this.c += qe;
      else a = qe;
      this.contexts[context] = AFTER_LPS[state];
    }
    do {
      a <<= 1;
      this.c <<= 1;
      if (--this.ct === 0) this.byteOut();
    } while ((a & 0x8000) === 0);
    this.a = a;
  }

  /** FLUSH: ends the data with the 0xFF 0xAC marker. The encoder cannot be used afterwards. */
  finish(): Uint8Array {
    const limit = this.c + this.a;
    this.c |= 0xffff;
    if (this.c >= limit) this.c -= 0x8000;
    this.c <<= this.ct;
    this.byteOut();
    this.c <<= this.ct;
    this.byteOut();
    this.out.push(this.b);
    if (this.b !== 0xff) this.out.push(0xff);
    this.out.push(0xac);
    return this.out.finish();
  }

  private byteOut(): void {
    if (this.b !== 0xff && this.c >= 0x8000000) {
      this.b++;
      this.c &= 0x7ffffff;
    }
    if (this.b >= 0) this.out.push(this.b);
    // After 0xFF only 7 bits are taken, which leaves a stuffed zero bit for a later carry.
    const bits = this.b === 0xff ? 7 : 8;
    this.b = this.c >>> (27 - bits);
    this.c &= (1 << (27 - bits)) - 1;
    this.ct = bits;
  }
}
