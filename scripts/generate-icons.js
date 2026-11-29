import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PUBLIC_DIR } from '../src/config.js';

// Minimal ren-JS PNG-encoder (RGBA) for å lage skarpe PWA-ikoner uten eksterne binærpakker
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const t = c1 / c2;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function roundedBoxSdf(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function blendPixel(rgba, idx, r, g, b, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  if (a <= 0) return;
  const inv = 1 - a;
  rgba[idx] = Math.round(r * a + rgba[idx] * inv);
  rgba[idx + 1] = Math.round(g * a + rgba[idx + 1] * inv);
  rgba[idx + 2] = Math.round(b * a + rgba[idx + 2] * inv);
  rgba[idx + 3] = 255;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const s = size / 512;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Bakgrunn #0b0f14
      rgba[idx] = 0x0b;
      rgba[idx + 1] = 0x0f;
      rgba[idx + 2] = 0x14;
      rgba[idx + 3] = 255;

      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;

      // Indre avrundet kort #111822 + gullramme #e0a63a
      const dBox = roundedBoxSdf(px, py, 256, 256, 212, 212, 76);
      if (dBox < 0) {
        blendPixel(rgba, idx, 0x11, 0x18, 0x22, Math.min(1, -dBox * s));
      }
      const dBorder = Math.abs(dBox) - 10;
      if (dBorder < 1 / s) {
        blendPixel(rgba, idx, 0xe0, 0xa6, 0x3a, 0.5 - dBorder * s);
      }

      // ">" symbol i gull (#e0a63a)
      const d1 = distToSegment(px, py, 134, 186, 226, 256) - 17;
      const d2 = distToSegment(px, py, 226, 256, 134, 326) - 17;
      const dChevron = Math.min(d1, d2);
      if (dChevron < 1 / s) {
        blendPixel(rgba, idx, 0xe0, 0xa6, 0x3a, 0.5 - dChevron * s);
      }

      // "_" markør i grønn (#4fbf7a)
      const dBar = distToSegment(px, py, 258, 326, 378, 326) - 17;
      if (dBar < 1 / s) {
        blendPixel(rgba, idx, 0x4f, 0xbf, 0x7a, 0.5 - dBar * s);
      }
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [192, 512]) {
  const out = path.join(PUBLIC_DIR, `icon-${size}.png`);
  fs.writeFileSync(out, renderIcon(size));
  console.log(`Skrev ${out}`);
}
