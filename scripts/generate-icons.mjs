import { mkdir } from "node:fs/promises";
import sharp from "sharp";

const anyIcon = (size) => `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#000000"/>
  <rect x="78" y="166" width="150" height="180" fill="none" stroke="#ffffff" stroke-width="14"/>
  <rect x="284" y="166" width="150" height="180" fill="none" stroke="#ffffff" stroke-width="14"/>
  <line x1="228" y1="256" x2="284" y2="256" stroke="#ffffff" stroke-width="14"/>
  <text x="153" y="278" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, sans-serif" font-size="84" font-weight="700">1</text>
  <text x="359" y="278" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, sans-serif" font-size="84" font-weight="700">2</text>
</svg>`;

const maskable = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#000000"/>
  <rect x="116" y="186" width="116" height="140" fill="none" stroke="#ffffff" stroke-width="12"/>
  <rect x="280" y="186" width="116" height="140" fill="none" stroke="#ffffff" stroke-width="12"/>
  <line x1="232" y1="256" x2="280" y2="256" stroke="#ffffff" stroke-width="12"/>
  <text x="174" y="274" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, sans-serif" font-size="68" font-weight="700">1</text>
  <text x="338" y="274" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, sans-serif" font-size="68" font-weight="700">2</text>
</svg>`;

await mkdir("public/icons", { recursive: true });

async function write(svg, file, size) {
  await sharp(Buffer.from(svg)).resize(size, size).png().toFile(file);
}

await write(anyIcon(192), "public/icons/icon-192.png", 192);
await write(anyIcon(512), "public/icons/icon-512.png", 512);
await write(maskable, "public/icons/icon-maskable-512.png", 512);
await write(anyIcon(180), "public/icons/apple-touch-icon.png", 180);
