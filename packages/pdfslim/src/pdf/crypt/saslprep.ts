// RFC 4013 (SASLprep), the stringprep profile (RFC 3454) that ISO 32000-2:2020 §7.6.4.3.3 applies to
// R5/R6 passwords before they are encoded as UTF-8. Steps (RFC 3454 §3–§6): map (C.1.2 to U+0020, B.1 to nothing), normalize
// with NFKC, refuse prohibited output (C.1.2, C.2.1 to C.9), check the bidi rule (D.1, D.2). Tables: saslprep-tables.ts,
// generated from the RFC text.
// Choices:
// - Unassigned code points (A.1) are allowed, as RFC 3454 §7 allows them in queries: a password with a character newer than
//   Unicode 3.2 (most emoji) keeps working instead of being refused.
// - NFKC is String.prototype.normalize (the engine's Unicode version, not 3.2). The two differ only for a few characters
//   assigned after 3.2, and readers that differ there fall back to the password as typed (index.ts tries both).
// - A character in both C.1.2 and B.1 (U+200B) is mapped to a space: RFC 4013 §2.1 lists the space mapping first.
import { B1, C12, D1, D2, PROHIBITED } from './saslprep-tables.js';

/** Sorted inclusive ranges as [start0, end0, start1, end1, ...]. */
function parse(s: string): Uint32Array {
  const parts = s.trim().split(/\s+/);
  const out = new Uint32Array(parts.length * 2);
  parts.forEach((p, i) => {
    const [a, b = a] = p.split('-');
    out[2 * i] = parseInt(a, 16);
    out[2 * i + 1] = parseInt(b, 16);
  });
  return out;
}

function has(r: Uint32Array, cp: number): boolean {
  let lo = 0;
  let hi = r.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < r[2 * mid]) hi = mid - 1;
    else if (cp > r[2 * mid + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}

let t: { b1: Uint32Array; c12: Uint32Array; prohibited: Uint32Array; d1: Uint32Array; d2: Uint32Array } | undefined;

/** The SASLprep form of `s`, or undefined when it holds a prohibited character or breaks the bidi rule (RFC 3454 §6). */
export function saslprep(s: string): string | undefined {
  t ??= { b1: parse(B1), c12: parse(C12), prohibited: parse(PROHIBITED), d1: parse(D1), d2: parse(D2) };
  let mapped = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (has(t.c12, cp)) mapped += ' ';
    else if (!has(t.b1, cp)) mapped += ch;
  }
  const out = mapped.normalize('NFKC');
  const cps = Array.from(out, (c) => c.codePointAt(0)!);
  if (cps.some((cp) => has(t!.prohibited, cp))) return undefined;
  if (cps.some((cp) => has(t!.d1, cp))) {
    // A string with right-to-left characters holds no left-to-right ones and starts and ends with a right-to-left one.
    if (cps.some((cp) => has(t!.d2, cp))) return undefined;
    if (!has(t.d1, cps[0]) || !has(t.d1, cps[cps.length - 1])) return undefined;
  }
  return out;
}
