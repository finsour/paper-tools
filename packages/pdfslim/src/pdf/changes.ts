import { PdfRef, type PdfObject } from './objects.js';

/** Replaced and added objects, applied when the document is written. The document itself is never changed. */
export class ChangeSet {
  readonly objects = new Map<number, PdfObject>();
  private next: number;

  constructor(maxObjectNumber: number) {
    this.next = maxObjectNumber + 1;
  }

  set(num: number, obj: PdfObject): void {
    this.objects.set(num, obj);
  }

  add(obj: PdfObject): PdfRef {
    const num = this.next++;
    this.objects.set(num, obj);
    return PdfRef.of(num);
  }
}
