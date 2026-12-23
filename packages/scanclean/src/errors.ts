// The one error class of the package.

export type ScanErrorCode = 'invalid-input' | 'too-large' | 'no-ink';

export class ScanError extends Error {
  readonly code: ScanErrorCode;

  constructor(code: ScanErrorCode, message: string) {
    super(message);
    this.name = 'ScanError';
    this.code = code;
  }
}
