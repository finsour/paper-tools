/** The single error class of this package. */
export class BitmapError extends Error {
  readonly code: 'invalid-input' | 'too-large';

  constructor(code: BitmapError['code'], message: string) {
    super(message);
    this.name = 'BitmapError';
    this.code = code;
  }
}
