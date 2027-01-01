/** 4x4 matrices, column by column as WebGL wants them, in double precision: the numbers of a whole
 * globe do not fit into the 32 bits of the graphics card. */

export type Matrix = Float64Array;

export function multiply(a: ArrayLike<number>, b: ArrayLike<number>): Matrix {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  return out;
}

export function apply(m: ArrayLike<number>, x: number, y: number, z: number, w = 1) {
  const at = (r: number) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r] * w;
  return [at(0), at(1), at(2), at(3)] as const;
}

export function invert(m: ArrayLike<number>): Matrix {
  const rows = [0, 1, 2, 3].map((r) => [
    m[r], m[4 + r], m[8 + r], m[12 + r],
    ...[0, 1, 2, 3].map((c) => (c === r ? 1 : 0)),
  ]);
  for (let c = 0; c < 4; c++) {
    let pivot = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    const d = rows[c][c];
    for (let k = 0; k < 8; k++) rows[c][k] /= d;
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const factor = rows[r][c];
      for (let k = 0; k < 8; k++) rows[r][k] -= factor * rows[c][k];
    }
  }
  const out = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = rows[r][4 + c];
  return out;
}
