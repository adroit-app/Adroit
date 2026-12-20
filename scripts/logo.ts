// Draws the logo into assets/logo and the icons of each app from one geometry.
// The drawings are committed; run this only after changing them (macOS, whose
// iconutil packs the .icns).
// Usage: bun scripts/logo.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright";

const VERMILION = "#f2542d";
const INK = "#1b1014";
const PAPER = "#f5f5f2";
const WHITE = "#ffffff";

/** An A cut into panes: what stands beside the session at hand, and that session. */
interface Mark {
  panes: string;
  current: string;
}

// On a canvas of 100, the mark fills 4..96 by 12..88.
const MARK: Mark = {
  panes: "M36 12H46.5V88H4ZM53.5 12H64L81.2 52H53.5Z",
  current: "M53.5 59H84.1L96 88H53.5Z",
};

// Scaled down, the gaps between the panes blur; these put them on whole pixels.
const MARK_32: Mark = {
  panes: "M11.6 4H15V28H1.5ZM17 4H20.4L25.87 17H17Z",
  current: "M17 19H26.71L30.5 28H17Z",
};
const MARK_16: Mark = {
  panes: "M5.3 2H7V14H1ZM8 2H10L12.5 8H8Z",
  current: "M8 9H12.92L15 14H8Z",
};
const ICON_MARK_32: Mark = {
  panes: "M13 8H15V24H6.3ZM17 8H19L22.35 16H17Z",
  current: "M17 18H23.2L25.7 24H17Z",
};
const ICON_MARK_16: Mark = {
  panes: "M5.7 4H7V12H3ZM8 4H9.6L11.3 8H8Z",
  current: "M8 9H11.7L13 12H8Z",
};

// "Adroit" in Instrument Sans SemiBold (SIL Open Font License 1.1), outlined so
// that it is drawn the same without the typeface, with its baseline at y = 0.
const WORD_WIDTH = 251.58;
const WORD_CAP_HEIGHT = 64.4;
const WORD =
  "M0 0 23.67 -64.4H33.69L11.48 0ZM48.54 0 26.39 -64.4H36.91L60.58 0ZM12.22 -25.31H47.52V-16.01H12.22Z" +
  "M97.4 0V-10.29L98.3 -10.08Q97.14 -5.07 92.68 -2.09Q88.22 0.89 82.02 0.89Q75.79 0.89 71.18 -2.03Q66.58 -4.95 64.06 -10.23Q61.54 -15.5 61.54 -22.63Q61.54 -29.84 64.13 -35.21Q66.73 -40.58 71.41 -43.53Q76.09 -46.48 82.35 -46.48Q88.85 -46.48 93.02 -43.41Q97.2 -40.34 98.21 -34.91L97.08 -34.79V-64.4H108.41V0ZM85.33 -8.35Q90.79 -8.35 94.05 -12.15Q97.32 -15.95 97.32 -22.84Q97.32 -29.67 94.01 -33.45Q90.7 -37.24 85.21 -37.24Q79.84 -37.24 76.56 -33.42Q73.28 -29.61 73.28 -22.69Q73.28 -15.83 76.56 -12.09Q79.84 -8.35 85.33 -8.35Z" +
  "M118.57 0V-45.62H129.58V-34.59H129.9V0ZM129.9 -23.79 128.74 -34.62Q130.35 -40.43 134.17 -43.47Q137.98 -46.51 143.41 -46.51Q145.29 -46.51 146.09 -46.15V-35.51Q145.65 -35.69 144.84 -35.73Q144.04 -35.78 142.87 -35.78Q136.31 -35.78 133.11 -32.9Q129.9 -30.02 129.9 -23.79Z" +
  "M171.97 0.89Q164.73 0.89 159.24 -2.15Q153.75 -5.19 150.7 -10.6Q147.64 -16.01 147.64 -22.99Q147.64 -29.99 150.71 -35.27Q153.78 -40.55 159.26 -43.53Q164.73 -46.51 171.97 -46.51Q179.31 -46.51 184.78 -43.53Q190.25 -40.55 193.27 -35.27Q196.3 -29.99 196.3 -22.99Q196.3 -16.01 193.24 -10.6Q190.19 -5.19 184.72 -2.15Q179.25 0.89 171.97 0.89ZM171.97 -8.17Q175.61 -8.17 178.44 -10Q181.27 -11.84 182.91 -15.18Q184.55 -18.52 184.55 -23.08Q184.55 -29.81 180.99 -33.63Q177.43 -37.45 171.97 -37.45Q166.55 -37.45 162.97 -33.6Q159.39 -29.76 159.39 -23.08Q159.39 -18.52 161.03 -15.18Q162.67 -11.84 165.52 -10Q168.36 -8.17 171.97 -8.17Z" +
  "M202.74 0V-45.62H214.07V0ZM202.26 -53.13V-65.59H214.55V-53.13Z" +
  "M244.18 0.92Q235.81 0.92 231.83 -3.06Q227.84 -7.04 227.84 -15V-55.96L239.17 -60.2V-14.73Q239.17 -11.42 240.96 -9.81Q242.75 -8.2 246.63 -8.2Q248.12 -8.2 249.33 -8.45Q250.53 -8.71 251.58 -9.06V-0.24Q250.5 0.3 248.55 0.61Q246.6 0.92 244.18 0.92ZM219.05 -36.79V-45.62H251.58V-36.79Z";

const n = (value: number) => Number(value.toFixed(2));

function svg(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}" role="img" aria-label="Adroit">\n<title>Adroit</title>\n${body}\n</svg>\n`;
}

function draw(mark: Mark, panes: string, current: string): string {
  return `<path fill="${panes}" d="${mark.panes}"/>\n<path fill="${current}" d="${mark.current}"/>`;
}

function place(x: number, y: number, scale: number, body: string): string {
  const scaled = scale === 1 ? "" : ` scale(${scale})`;
  return `<g transform="translate(${n(x)} ${n(y)})${scaled}">\n${body}\n</g>`;
}

const CLEAR = 12;

// The mark stands on the wordmark's baseline, 1.18 times its capitals.
function horizontal(ink: string): string {
  const gap = 19;
  const width = CLEAR + 92 + gap + WORD_WIDTH + CLEAR;
  const word = `<path fill="${ink}" d="${WORD}"/>`;
  return svg(
    width,
    76 + CLEAR * 2,
    `${draw(MARK, ink, VERMILION)
      .split("\n")
      .map((path) => path.replace("<path", `<path transform="translate(${CLEAR - 4} 0)"`))
      .join("\n")}\n${place(CLEAR + 92 + gap, 88, 1, word)}`,
  );
}

function vertical(ink: string): string {
  const scale = 0.62;
  const wordWidth = WORD_WIDTH * scale;
  const markScale = 1.15;
  const markHeight = 76 * markScale;
  const width = wordWidth + CLEAR * 2;
  const baseline = CLEAR + markHeight + 24 + WORD_CAP_HEIGHT * scale;
  const word = `<path fill="${ink}" d="${WORD}"/>`;
  return svg(
    width,
    baseline + CLEAR,
    `${place(width / 2 - 50 * markScale, CLEAR - 12 * markScale, markScale, draw(MARK, ink, VERMILION))}\n${place(CLEAR, baseline, scale, word)}`,
  );
}

interface Icon {
  /** The pixels it is drawn for; the drawing for 100 serves every larger size. */
  grid: 16 | 32 | 100;
  /** How its ground is cut: to the edges with round corners, left square for iOS
   * to round, or inset as macOS draws an app icon's body, so that it stands no
   * larger than its neighbours in the Dock. */
  ground: "round" | "square" | "inset";
}

function icon({ grid, ground }: Icon): string {
  const mark = draw(grid === 16 ? ICON_MARK_16 : grid === 32 ? ICON_MARK_32 : MARK, INK, WHITE);
  const inset = ground === "inset" ? { 16: 1, 32: 2, 100: 0 }[grid] : 0;
  const side = grid - inset * 2;
  const radius = ground === "square" ? 0 : side * 0.23;
  const rect = `<rect x="${inset}" y="${inset}" width="${side}" height="${side}" rx="${n(radius)}" fill="${VERMILION}"/>`;
  if (grid !== 100) return svg(grid, grid, `${rect}\n${mark}`);
  const body = `${rect}\n${place(19, 19, 0.62, mark)}`;
  // 824 of 1024 units, centred.
  return svg(100, 100, ground === "inset" ? place(9.765625, 9.765625, 0.8046875, body) : body);
}

/** The drawing made for `size` pixels. */
function iconFor(size: number, ground: Icon["ground"]): string {
  return icon({ grid: size === 16 ? 16 : size === 32 ? 32 : 100, ground });
}

/** A Windows icon of PNG images, as every Windows since Vista reads. */
function ico(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const entry = 6 + i * 16;
    header.writeUInt8(size % 256, entry);
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

const root = resolve(import.meta.dirname, "..");
const write = (path: string, data: string | Buffer) => {
  const file = join(root, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, data);
  console.log(path);
};

for (const [suffix, ink] of [
  ["", INK],
  ["-light", PAPER],
] as const) {
  write(`assets/logo/adroit-mark${suffix}.svg`, svg(100, 100, draw(MARK, ink, VERMILION)));
  write(`assets/logo/adroit-mark-32${suffix}.svg`, svg(32, 32, draw(MARK_32, ink, VERMILION)));
  write(`assets/logo/adroit-mark-16${suffix}.svg`, svg(16, 16, draw(MARK_16, ink, VERMILION)));
  write(`assets/logo/adroit-logo-horizontal${suffix}.svg`, horizontal(ink));
  write(`assets/logo/adroit-logo-vertical${suffix}.svg`, vertical(ink));
}
write("assets/logo/adroit-icon.svg", icon({ grid: 100, ground: "round" }));
write("packages/web/public/icon.svg", icon({ grid: 32, ground: "round" }));

const browser = await chromium.launch();
const page = await browser.newPage();
async function png(size: number, ground: Icon["ground"]): Promise<Buffer> {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${iconFor(size, ground)}`,
  );
  return page.screenshot({ omitBackground: ground !== "square" });
}

/** `image` with an alpha channel, which Tauri asks of an icon and Chromium leaves out of an opaque one. */
async function withAlpha(image: Buffer, size: number): Promise<Buffer> {
  const pixels = Buffer.from(
    await page.evaluate(
      async ({ url, size }) => {
        const drawn = new Image();
        drawn.src = url;
        await drawn.decode();
        const context = new OffscreenCanvas(size, size).getContext("2d");
        if (!context) throw new Error("the canvas draws nothing");
        context.drawImage(drawn, 0, 0);
        return Array.from(context.getImageData(0, 0, size, size).data);
      },
      { url: `data:image/png;base64,${image.toString("base64")}`, size },
    ),
  );
  const rows = Array.from({ length: size }, (_, row) =>
    Buffer.concat([Buffer.of(0), pixels.subarray(row * size * 4, (row + 1) * size * 4)]),
  );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const desktop = "crates/desktop-app/icons";
write(`${desktop}/32x32.png`, await png(32, "round"));
write(`${desktop}/128x128.png`, await png(128, "round"));
write(`${desktop}/128x128@2x.png`, await png(256, "round"));
write(`${desktop}/icon.png`, await png(512, "round"));
const images = [];
for (const size of [16, 32, 48, 256]) images.push({ size, png: await png(size, "round") });
write(`${desktop}/icon.ico`, ico(images));

const tmp = mkdtempSync(join(tmpdir(), "adroit-logo-"));
const iconset = join(tmp, "icon.iconset");
mkdirSync(iconset);
for (const points of [16, 32, 128, 256, 512]) {
  writeFileSync(join(iconset, `icon_${points}x${points}.png`), await png(points, "inset"));
  writeFileSync(join(iconset, `icon_${points}x${points}@2x.png`), await png(points * 2, "inset"));
}
execFileSync("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", join(root, desktop, "icon.icns")]);
console.log(`${desktop}/icon.icns`);
rmSync(tmp, { recursive: true });

write("crates/ios-app/icons/icon.png", await withAlpha(await png(1024, "square"), 1024));
write("packages/web/public/apple-touch-icon.png", await png(180, "square"));
await browser.close();
