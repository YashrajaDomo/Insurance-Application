// A tiny RGB raster with a PNG encoder (no native dependencies): enough to paint simple "photos" of damage
// for claim testing - gradients, polygons, ellipses, blobs, lines, noise and blur.
import { deflateSync } from 'node:zlib';

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Deterministic pseudo-random numbers, so re-running gives identical images. */
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}

// A 5x7 pixel font (upper case, digits, a little punctuation) so painted "photos" of cards can carry text.
const FONT = {
  A: '01110 10001 10001 11111 10001 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110',
  D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110',
  J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010',
  X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110',
  1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00010 00100 01000 11111',
  3: '11111 00010 00100 00010 00001 10001 01110',
  4: '00010 00110 01010 10010 11111 00010 00010',
  5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110',
  7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00010 01100',
  '-': '00000 00000 00000 11111 00000 00000 00000',
  '/': '00001 00001 00010 00100 01000 10000 10000',
  '.': '00000 00000 00000 00000 00000 01100 01100',
  ':': '00000 01100 01100 00000 01100 01100 00000',
  ',': '00000 00000 00000 00000 01100 00100 01000',
  '<': '00010 00100 01000 10000 01000 00100 00010',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};

export class Raster {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Float32Array(w * h * 3);
  }
  set(x, y, [r, g, b], a = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.px[i] += (r - this.px[i]) * a;
    this.px[i + 1] += (g - this.px[i + 1]) * a;
    this.px[i + 2] += (b - this.px[i + 2]) * a;
  }
  rect(x0, y0, w, h, colour, a = 1) {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.set(x, y, colour, a);
  }
  /** Text in the 5x7 pixel font, `scale` pixels per dot; returns the x after the last character. */
  text(x, y, str, colour, scale = 3) {
    let cx = x;
    for (const ch of String(str).toUpperCase()) {
      const rows = (FONT[ch] ?? FONT[' ']).split(' ');
      rows.forEach((row, ry) => {
        for (let rx = 0; rx < 5; rx++)
          if (row[rx] === '1') this.rect(cx + rx * scale, y + ry * scale, scale, scale, colour);
      });
      cx += 6 * scale;
    }
    return cx;
  }
  /** Vertical gradient over a rectangle. */
  gradient(x0, y0, x1, y1, top, bottom) {
    for (let y = y0; y < y1; y++) {
      const t = (y - y0) / Math.max(1, y1 - y0 - 1);
      const c = top.map((v, k) => v + (bottom[k] - v) * t);
      for (let x = x0; x < x1; x++) this.set(x, y, c);
    }
  }
  /** Filled polygon (even-odd); `shade(x, y)` returns a colour per pixel. */
  poly(points, shade, a = 1) {
    const ys = points.map((p) => p[1]);
    for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) {
      const xs = [];
      for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        if (y1 <= y !== y2 <= y) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2)
        for (let x = Math.ceil(xs[k]); x <= Math.floor(xs[k + 1]); x++)
          this.set(x, y, typeof shade === 'function' ? shade(x, y) : shade, a);
    }
  }
  ellipse(cx, cy, rx, ry, colour, a = 1, soft = 0) {
    for (let y = Math.floor(cy - ry - soft); y <= cy + ry + soft; y++)
      for (let x = Math.floor(cx - rx - soft); x <= cx + rx + soft; x++) {
        const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (d <= 1) this.set(x, y, typeof colour === 'function' ? colour(x, y, d) : colour, a);
        else if (soft && d < 1 + soft / Math.min(rx, ry))
          this.set(
            x,
            y,
            typeof colour === 'function' ? colour(x, y, d) : colour,
            a * (1 - (d - 1) / (soft / Math.min(rx, ry))),
          );
      }
  }
  /** An irregular blob: radius varies with angle (for stains and dents). */
  blob(cx, cy, r, wobble, colour, a = 1, seed = 7) {
    const rand = rng(seed);
    const k = Array.from({ length: 5 }, () => [1 + Math.floor(rand() * 6), rand() * 6.28, rand() * wobble]);
    const radius = (t) => r * (1 + k.reduce((s, [f, ph, amp]) => s + amp * Math.sin(f * t + ph), 0));
    for (let y = Math.floor(cy - r * 2); y <= cy + r * 2; y++)
      for (let x = Math.floor(cx - r * 2); x <= cx + r * 2; x++) {
        const d = Math.hypot(x - cx, y - cy) / radius(Math.atan2(y - cy, x - cx));
        if (d <= 1) this.set(x, y, typeof colour === 'function' ? colour(x, y, d) : colour, a);
      }
  }
  line(x0, y0, x1, y1, colour, width = 1, a = 1) {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const y = y0 + ((y1 - y0) * i) / n;
      for (let dy = -width / 2; dy <= width / 2; dy++)
        for (let dx = -width / 2; dx <= width / 2; dx++) this.set(x + dx, y + dy, colour, a);
    }
  }
  /** A jagged crack from (x, y) that branches. */
  crack(x, y, angle, length, colour, rand, depth = 0) {
    let cx = x;
    let cy = y;
    for (let i = 0; i < length; i += 6) {
      const a = angle + (rand() - 0.5) * 0.9;
      const nx = cx + Math.cos(a) * 6;
      const ny = cy + Math.sin(a) * 6;
      this.line(cx, cy, nx, ny, colour, depth ? 1 : 2, 0.9);
      if (depth < 2 && rand() < 0.08)
        this.crack(nx, ny, a + (rand() - 0.5) * 1.6, length / 2, colour, rand, depth + 1);
      cx = nx;
      cy = ny;
    }
  }
  noise(amount, rand) {
    for (let i = 0; i < this.px.length; i += 3) {
      const n = (rand() - 0.5) * amount;
      this.px[i] += n;
      this.px[i + 1] += n;
      this.px[i + 2] += n;
    }
  }
  /** Box blur (a few passes look like a soft camera lens; many passes make the image unreadable). */
  blur(radius, passes = 1) {
    for (let p = 0; p < passes; p++)
      for (const horizontal of [true, false]) {
        const src = this.px.slice();
        const len = horizontal ? this.w : this.h;
        const lines = horizontal ? this.h : this.w;
        for (let l = 0; l < lines; l++)
          for (let c = 0; c < 3; c++) {
            let sum = 0;
            const at = (i) => {
              const j = Math.min(len - 1, Math.max(0, i));
              return src[(horizontal ? l * this.w + j : j * this.w + l) * 3 + c];
            };
            for (let i = -radius; i <= radius; i++) sum += at(i);
            for (let i = 0; i < len; i++) {
              this.px[(horizontal ? l * this.w + i : i * this.w + l) * 3 + c] = sum / (2 * radius + 1);
              sum += at(i + radius + 1) - at(i - radius);
            }
          }
      }
  }
  /** Darkens the corners like a phone camera. */
  vignette(strength = 0.35) {
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) {
        const d = Math.hypot((x - this.w / 2) / (this.w / 2), (y - this.h / 2) / (this.h / 2)) / Math.SQRT2;
        const f = 1 - strength * d * d;
        const i = (y * this.w + x) * 3;
        this.px[i] *= f;
        this.px[i + 1] *= f;
        this.px[i + 2] *= f;
      }
  }
  png() {
    const rows = Buffer.alloc((this.w * 3 + 1) * this.h);
    for (let y = 0; y < this.h; y++) {
      rows[y * (this.w * 3 + 1)] = 0;
      for (let x = 0; x < this.w * 3; x++)
        rows[y * (this.w * 3 + 1) + 1 + x] = Math.max(
          0,
          Math.min(255, Math.round(this.px[y * this.w * 3 + x])),
        );
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.w, 0);
    ihdr.writeUInt32BE(this.h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // truecolour RGB
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(rows, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
}
