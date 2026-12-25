/*
 * Evenlab 0.1 (https://meetevenlab.vercel.app), ported from evenlab.js.
 *
 * MIT License
 *
 * Copyright (c) 2026 The Evenlab authors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { ACHROMATIC, linearToXyz, xyzToLinear, type Vec3 } from "./convert";

// CIELAB with two changes: X and Z are replaced by the mixes l and s, and the
// weights 500 and 200 by a 2×2 matrix. Strong chroma is then squeezed.
//
//   L  = 1.16·f(y) − 0.16                       (CIE L* / 100)
//   a₀ = A00·(f(l) − f(y)) + A01·(f(y) − f(s))
//   b₀ = A10·(f(l) − f(y)) + A11·(f(y) − f(s))
//   (a, b) = (a₀, b₀) · GAIN / (1 + SQUEEZE·c)  with c = hypot(a₀, b₀)

/** l ∝ X + LY·Y + LZ·Z and s ∝ SX·X + SY·Y + Z, each scaled so that D65 white gives 1. */
const LY = 0.3651, LZ = -0.1559, SX = 0.01537, SY = 0.3778;
const WHITE_X = 0.3127 / 0.329;
const WHITE_Z = (1 - 0.3127 - 0.329) / 0.329;
const L_WHITE = WHITE_X + LY + LZ * WHITE_Z;
const S_WHITE = SX * WHITE_X + SY + WHITE_Z;

const A00 = 3.935, A01 = -0.6056, A10 = 0.2014, A11 = 1.881;
const DET = A00 * A11 - A01 * A10;
const GAIN = 1.3, SQUEEZE = 1.5;

const TOE = 6 / 29;
const f = (t: number) => (t > TOE ** 3 ? Math.cbrt(t) : t * (841 / 108) + 4 / 29);
const fInverse = (u: number) => (u > TOE ? u ** 3 : (u - 4 / 29) * (108 / 841));

/**
 * Factor that undoes the squeeze at chroma C. Squeezed chroma never reaches
 * GAIN / SQUEEZE (0.87), so the factor is held from 0.8 on, far past any real
 * color, to keep every input finite.
 */
const opening = (C: number) => 1 / Math.max(GAIN - SQUEEZE * C, 0.1);

export const linearToEvenlab = (c: Vec3): Vec3 => {
  const [X, Y, Z] = linearToXyz(c);
  const y = f(Y);
  const ly = f((X + LY * Y + LZ * Z) / L_WHITE) - y;
  const ys = y - f((SX * X + SY * Y + Z) / S_WHITE);
  const a = A00 * ly + A01 * ys;
  const b = A10 * ly + A11 * ys;
  const k = GAIN / (1 + SQUEEZE * Math.hypot(a, b));
  return [1.16 * y - 0.16, a * k, b * k];
};

export const evenlabToLinear = ([L, a, b]: Vec3): Vec3 => {
  const k = opening(Math.hypot(a, b));
  const fy = (L + 0.16) / 1.16;
  const ly = ((A11 * a - A01 * b) / DET) * k;
  const ys = ((A00 * b - A10 * a) / DET) * k;
  const Y = fInverse(fy);
  // Solve the two mixes for X and Z.
  const p = fInverse(fy + ly) * L_WHITE - LY * Y;
  const q = fInverse(fy - ys) * S_WHITE - SY * Y;
  const X = (p - LZ * q) / (1 - LZ * SX);
  return xyzToLinear([X, Y, q - SX * X]);
};

// --- Evenlch: lightness, chroma, perceived hue -------------------------------
//
// Colors seen as one hue do not lie on a straight line from gray, so h is not
// the angle in the a-b plane. With q = c / (1 + c) for the unsqueezed chroma c,
// and w = L − ½, that angle is
//   h − k0 − k1·cos h − k2·sin h − k3·exp(−4·(1 + sin h)),   k = q·HUE_Q + w·HUE_W
// where the last term is a bump around blue.

const HUE_Q = [-0.0292, -0.1398, -0.0754, -0.5594];
const HUE_W = [0.0557, -0.0988, -0.2376, 0.1603];
const RAD = Math.PI / 180;

const hueTerms = (L: number, C: number): number[] => {
  const c = C * opening(C);
  const q = c / (1 + c);
  return HUE_Q.map((v, i) => q * v + (L - 0.5) * HUE_W[i]);
};

export const evenlchToEvenlab = ([L, C, h]: Vec3): Vec3 => {
  const hue = (Number.isNaN(h) ? 0 : h) * RAD;
  const [k0, k1, k2, k3] = hueTerms(L, C);
  const sin = Math.sin(hue);
  const angle = hue - k0 - k1 * Math.cos(hue) - k2 * sin - k3 * Math.exp(-4 * (1 + sin));
  return [L, C * Math.cos(angle), C * Math.sin(angle)];
};

/** Hue in degrees, or NaN for grays. */
export const evenlabToEvenlch = ([L, a, b]: Vec3): Vec3 => {
  const C = Math.hypot(a, b);
  if (C < ACHROMATIC) return [L, C, NaN];
  const [k0, k1, k2, k3] = hueTerms(L, C);
  const angle = Math.atan2(b, a);
  // Newton's method from the plane angle. The correction is at most the sum of
  // the |k|, which brackets the hue; a step that leaves the bracket (only at
  // lightness far outside 0–1) is replaced by a bisection.
  const reach = Math.abs(k0) + Math.abs(k1) + Math.abs(k2) + Math.abs(k3);
  let lo = angle - reach;
  let hi = angle + reach;
  let hue = angle;
  for (let i = 0; i < 40; i++) {
    const cos = Math.cos(hue);
    const sin = Math.sin(hue);
    const bump = k3 * Math.exp(-4 * (1 + sin));
    const error = hue - k0 - k1 * cos - k2 * sin - bump - angle;
    if (error > 0) hi = hue;
    else lo = hue;
    let next = hue - error / (1 + k1 * sin - k2 * cos + 4 * cos * bump);
    if (!(next >= lo && next <= hi)) next = (lo + hi) / 2;
    const step = Math.abs(next - hue);
    hue = next;
    if (step < 1e-6) break;
  }
  return [L, C, (((hue / RAD) % 360) + 360) % 360];
};
