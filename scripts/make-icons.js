import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { projectRoot } from "./lib/config.js";

const SIZES = [16, 32, 48, 128];
const outDir = path.join(projectRoot, "extension", "icons");
mkdirSync(outDir, { recursive: true });

function roundedRectSdf(x, y, halfW, halfH, radius) {
  const qx = Math.abs(x) - (halfW - radius);
  const qy = Math.abs(y) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function renderIcon(size) {
  const png = new PNG({ width: size, height: size });
  const samples = 4;
  const gradientA = [124, 92, 255];
  const gradientB = [91, 63, 224];
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const u = (px + (sx + 0.5) / samples) / size;
          const v = (py + (sy + 0.5) / samples) / size;
          const x = u * 2 - 1;
          const y = v * 2 - 1;
          // Outer rounded square.
          const outer = roundedRectSdf(x, y, 0.92, 0.92, 0.34);
          if (outer > 0) continue;
          const t = Math.min(1, Math.max(0, u * 0.65 + v * 0.35));
          let cr = mix(gradientA[0], gradientB[0], t);
          let cg = mix(gradientA[1], gradientB[1], t);
          let cb = mix(gradientA[2], gradientB[2], t);
          // Component mark: two offset outlined tiles and a small connection node.
          const topTile = Math.abs(roundedRectSdf(x + 0.16, y + 0.18, 0.36, 0.36, 0.1)) - 0.075;
          const bottomTile = Math.abs(roundedRectSdf(x - 0.2, y - 0.22, 0.4, 0.2, 0.08)) - 0.075;
          const insideTop = roundedRectSdf(x + 0.16, y + 0.18, 0.36, 0.36, 0.1) < 0;
          const insideBottom = roundedRectSdf(x - 0.2, y - 0.22, 0.4, 0.2, 0.08) < 0;
          const onStroke = (Math.abs(topTile) < 0.055 && insideTop) || (Math.abs(bottomTile) < 0.055 && insideBottom);
          const node = Math.hypot(x - 0.36, y - 0.34) < 0.135;
          if (onStroke || node || (size <= 20 && ((insideTop && !insideBottom) || (insideBottom && !insideTop)))) {
            if (onStroke || node) {
              cr = 255;
              cg = 255;
              cb = 255;
            } else if (size <= 20) {
              cr = mix(cr, 255, 0.22);
              cg = mix(cg, 255, 0.22);
              cb = mix(cb, 255, 0.22);
            }
          }
          r += cr;
          g += cg;
          b += cb;
          a += 1;
        }
      }
      const total = samples * samples;
      const idx = (size * py + px) * 4;
      if (a === 0) {
        png.data[idx] = 0;
        png.data[idx + 1] = 0;
        png.data[idx + 2] = 0;
        png.data[idx + 3] = 0;
      } else {
        // Average color over covered samples; alpha is the coverage ratio.
        png.data[idx] = Math.round(r / a);
        png.data[idx + 1] = Math.round(g / a);
        png.data[idx + 2] = Math.round(b / a);
        png.data[idx + 3] = Math.round((a / total) * 255);
      }
    }
  }
  return PNG.sync.write(png);
}

for (const size of SIZES) {
  writeFileSync(path.join(outDir, `icon${size}.png`), renderIcon(size));
  process.stdout.write(`icon${size}.png `);
}
process.stdout.write("\n");
