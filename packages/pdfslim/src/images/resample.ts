// Area averaging: every source sample contributes to the destination sample in proportion to the area it covers.

/** Box (area) filter from w×h to nw×nh, `n` interleaved 8-bit components. Exact fractional coverage at the edges. */
export function boxResample(src: Uint8Array, w: number, h: number, n: number, nw: number, nh: number): Uint8Array {
  const out = new Uint8Array(nw * nh * n);
  const sx = w / nw;
  const sy = h / nh;
  const stride = w * n;
  const acc = new Float32Array(stride);
  const sum = new Float64Array(n);
  const norm = 1 / (sx * sy);
  for (let dy = 0; dy < nh; dy++) {
    acc.fill(0);
    const y0 = dy * sy;
    const y1 = Math.min(h, (dy + 1) * sy);
    for (let j = Math.floor(y0); j < Math.min(h, Math.ceil(y1)); j++) {
      const wy = Math.min(j + 1, y1) - Math.max(j, y0);
      if (wy <= 0) continue;
      const row = j * stride;
      for (let k = 0; k < stride; k++) acc[k] += src[row + k] * wy;
    }
    for (let dx = 0; dx < nw; dx++) {
      sum.fill(0);
      const x0 = dx * sx;
      const x1 = Math.min(w, (dx + 1) * sx);
      for (let i = Math.floor(x0); i < Math.min(w, Math.ceil(x1)); i++) {
        const wx = Math.min(i + 1, x1) - Math.max(i, x0);
        if (wx <= 0) continue;
        for (let c = 0; c < n; c++) sum[c] += acc[i * n + c] * wx;
      }
      const o = (dy * nw + dx) * n;
      for (let c = 0; c < n; c++) out[o + c] = Math.min(255, Math.round(sum[c] * norm));
    }
  }
  return out;
}
