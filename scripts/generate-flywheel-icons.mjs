// Renders every brand icon (desktop, web, Icon Composer glyph) from the Flywheel wheel.
// Run from the repo root: node scripts/generate-flywheel-icons.mjs
import * as NodeModule from "node:module";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const require = NodeModule.createRequire(NodePath.resolve("apps/web/package.json"));
let sharp;
try {
  sharp = require("sharp");
} catch {
  const store = NodePath.resolve("node_modules/.pnpm");
  const dir = NodeFS.readdirSync(store).find((name) => name.startsWith("sharp@"));
  sharp = NodeModule.createRequire(NodePath.join(store, dir, "node_modules/sharp/package.json"))(
    "sharp",
  );
}

const WHEEL = `
  <circle cx="12" cy="12" r="10.2" stroke-width="2.8"/>
  <path stroke-width="2" stroke-linecap="round" d="M12 2.5v7M12 14.5v7M3.77 7.25l6.07 3.5M14.16 13.25l6.07 3.5M3.77 16.75l6.07-3.5M14.16 10.75l6.07-3.5"/>
  <circle cx="12" cy="12" r="2.55" stroke-width="2.05"/>`;

const TILES = { prod: "#0a0a0a", nightly: "#1f1f1f", dev: "#12285c" };

/** inset: tile margin as a fraction (macOS icons sit inside a padded grid). */
function iconSvg({ size, tile, inset = 0, radius = 0.225, wheel = 0.6, bleed = false }) {
  const pad = size * inset;
  const side = size - pad * 2;
  const r = bleed ? 0 : side * radius;
  const wheelSide = side * wheel;
  const scale = wheelSide / 24;
  const offset = pad + (side - wheelSide) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect x="${pad}" y="${pad}" width="${side}" height="${side}" rx="${r}" fill="${tile}"/>
  <g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="#ffffff">${WHEEL}</g>
</svg>`;
}

const png = (svg) => sharp(Buffer.from(svg)).png().toBuffer();

async function ico(tile, sizes = [16, 24, 32, 48, 64, 128, 256]) {
  const images = await Promise.all(
    sizes.map((size) => png(iconSvg({ size, tile, wheel: size <= 32 ? 0.74 : 0.62 }))),
  );
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[index].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += images[index].length;
  });
  return Buffer.concat([header, ...images]);
}

const write = (file, data) => {
  NodeFS.writeFileSync(file, data);
  console.log("wrote", file);
};

const GLYPH = `<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(14 14) scale(4.1667)" stroke="#ffffff">${WHEEL}</g>
</svg>
`;

for (const [variant, prefix] of [
  ["prod", "black"],
  ["nightly", "nightly"],
  ["dev", "blueprint"],
]) {
  const tile = TILES[variant];
  const dir = NodePath.join("assets", variant);
  const webPrefix = variant === "prod" ? "t3-black" : prefix;
  write(
    NodePath.join(dir, `${prefix}-ios-1024.png`),
    await png(iconSvg({ size: 1024, tile, bleed: true })),
  );
  write(
    NodePath.join(dir, `${prefix}-macos-1024.png`),
    await png(iconSvg({ size: 1024, tile, inset: 0.0977, radius: 0.2237 })),
  );
  write(
    NodePath.join(dir, `${prefix}-universal-1024.png`),
    await png(iconSvg({ size: 1024, tile })),
  );
  write(
    NodePath.join(dir, variant === "prod" ? "t3-black-windows.ico" : `${prefix}-windows.ico`),
    await ico(tile),
  );
  write(NodePath.join(dir, `${webPrefix}-web-favicon.ico`), await ico(tile, [16, 32, 48]));
  for (const size of [16, 32]) {
    write(
      NodePath.join(dir, `${webPrefix}-web-favicon-${size}x${size}.png`),
      await png(iconSvg({ size, tile, wheel: 0.74 })),
    );
  }
  write(
    NodePath.join(dir, `${webPrefix}-web-apple-touch-180.png`),
    await png(iconSvg({ size: 180, tile, bleed: true })),
  );
  for (const size of [192, 512]) {
    write(
      NodePath.join(dir, `${webPrefix}-web-icon-${size}x${size}.png`),
      await png(iconSvg({ size, tile })),
    );
  }
  write(NodePath.join(dir, "app-icon.icon", "Assets", "text.svg"), GLYPH);
  if (variant === "prod") write(NodePath.join(dir, "logo.svg"), iconSvg({ size: 1024, tile }));
}

const pub = "apps/web/public";
const devTile = TILES.dev;
write(NodePath.join(pub, "favicon.ico"), await ico(devTile, [16, 32, 48]));
for (const size of [16, 32])
  write(
    NodePath.join(pub, `favicon-${size}x${size}.png`),
    await png(iconSvg({ size, tile: devTile, wheel: 0.74 })),
  );
write(
  NodePath.join(pub, "apple-touch-icon.png"),
  await png(iconSvg({ size: 180, tile: devTile, bleed: true })),
);
for (const size of [192, 512])
  write(
    NodePath.join(pub, `icon-${size}x${size}.png`),
    await png(iconSvg({ size, tile: devTile })),
  );
