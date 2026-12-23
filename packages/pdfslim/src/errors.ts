export type PdfSlimErrorCode =
  'not-a-pdf' | 'damaged' | 'password-required' | 'wrong-password' | 'unsupported' | 'signed' | 'limit';

/** The one error of this package. Everything that can go wrong with a file ends in one of these. */
export class PdfSlimError extends Error {
  constructor(
    readonly code: PdfSlimErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PdfSlimError';
  }
}

/** A limit must never be swallowed by code that tolerates damaged input. */
export const isLimit = (e: unknown): boolean => e instanceof PdfSlimError && e.code === 'limit';
