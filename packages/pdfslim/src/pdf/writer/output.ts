import { md5 } from '../crypt/md5.js';
import { ByteWriter } from '../serialize.js';

/** Stream data at least this long is kept as its own part instead of being copied into the buffer. */
const OWN_PART = 64 * 1024;

/** The file being written, as a list of parts joined once at the end. */
export class Output {
  private current = new ByteWriter(8192);
  private readonly parts: Uint8Array[] = [];
  private flushed = 0;

  get w(): ByteWriter {
    return this.current;
  }
  /** Offset of the next byte. */
  get position(): number {
    return this.flushed + this.current.length;
  }
  data(bytes: Uint8Array): void {
    if (bytes.length < OWN_PART) {
      this.current.bytes(bytes);
      return;
    }
    this.flush();
    this.parts.push(bytes);
    this.flushed += bytes.length;
  }
  private flush(): void {
    if (this.current.length === 0) return;
    this.flushed += this.current.length;
    this.parts.push(this.current.toBytes());
    this.current = new ByteWriter(8192);
  }
  /** MD5 of everything written so far. */
  digest(): Uint8Array {
    return md5(...this.parts, this.current.toBytes());
  }
  join(): Uint8Array {
    this.flush();
    const out = new Uint8Array(this.flushed);
    let at = 0;
    for (const part of this.parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
}
