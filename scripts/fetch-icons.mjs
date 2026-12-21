// 把站点图标下载到 public/icons/，并写出 data/.generated/icons.json（站点 URL → 本地路径）。
// 失败不影响构建：没抓到的站点继续使用 YAML 中的 img 或首字母头像。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { load } from "js-yaml";
import sharp from "sharp";

const DATA_DIR = resolve("data/sites");
/** 卡片图标 40 CSS px，按 2x 屏输出 */
const TARGET_PX = 80;
const ICON_DIR = resolve("public/icons");
const MANIFEST = resolve("data/.generated/icons.json");
const PLACEHOLDER_IMG = "/images/favicon.ico";
const MAX_BYTES = 512 * 1024;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function readOptions(args) {
  const options = { timeout: 8000, concurrency: 12, force: false };
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].split("=", 2);
    if (flag === "--force") options.force = true;
    else if (flag === "--timeout" || flag === "--concurrency") {
      const value = Number.parseInt(inline ?? args[++i], 10);
      if (!Number.isInteger(value) || value <= 0) throw new Error(`${flag} 必须是正整数`);
      options[flag.slice(2)] = value;
    } else throw new Error(`未知参数：${args[i]}`);
  }
  return options;
}

function collectSites(dir = DATA_DIR) {
  const sites = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sites.push(...collectSites(path));
    else if ([".yml", ".yaml"].includes(extname(entry.name).toLowerCase())) {
      for (const item of load(readFileSync(path, "utf8")) ?? []) {
        if (item?.url?.startsWith("http")) sites.push({ name: item.name, url: item.url, img: item.img });
      }
    }
  }
  return sites;
}

function sniff(bytes) {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return ".png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ".jpg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return ".gif";
  if (b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02) && b[3] === 0x00) return ".ico";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return ".webp";
  const head = b.subarray(0, 1024).toString("utf8").trimStart().toLowerCase();
  if ((head.startsWith("<?xml") || head.startsWith("<svg")) && head.includes("<svg")) return ".svg";
  return null;
}

/** ICO 内的 32 位 BMP（BGRA，自下而上，高度含 AND 掩码故为 2 倍）→ RGBA */
function decodeBmp32(data) {
  if (data.length < 40 || data.readUInt32LE(0) < 40) return null;
  const headerSize = data.readUInt32LE(0);
  const width = data.readInt32LE(4);
  const height = Math.abs(data.readInt32LE(8)) / 2;
  if (data.readUInt16LE(14) !== 32 || data.readUInt32LE(16) !== 0) return null;
  if (data.length < headerSize + width * height * 4) return null;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const src = headerSize + (height - 1 - y) * width * 4;
    for (let x = 0; x < width; x++) {
      const s = src + x * 4;
      const d = (y * width + x) * 4;
      rgba[d] = data[s + 2];
      rgba[d + 1] = data[s + 1];
      rgba[d + 2] = data[s];
      rgba[d + 3] = data[s + 3];
    }
  }
  return { data: rgba, width, height };
}

/** 多图层 ICO 只保留最接近目标尺寸的一层；内嵌 PNG 的直接取出 */
function pickIcoLayer(bytes) {
  if (bytes.length < 6 || bytes.readUInt16LE(2) !== 1) return { bytes, ext: ".ico" };
  const count = bytes.readUInt16LE(4);
  const layers = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    if (at + 16 > bytes.length) break;
    const size = bytes.readUInt32LE(at + 8);
    const offset = bytes.readUInt32LE(at + 12);
    if (offset + size > bytes.length) continue;
    layers.push({
      width: bytes[at] || 256,
      bpp: bytes.readUInt16LE(at + 6),
      entry: bytes.subarray(at, at + 16),
      data: bytes.subarray(offset, offset + size),
    });
  }
  if (layers.length === 0) return { bytes, ext: ".ico" };
  const fit = layers.filter((l) => l.width >= 48).sort((a, b) => a.width - b.width || b.bpp - a.bpp)[0];
  const best = fit ?? layers.sort((a, b) => b.width - a.width || b.bpp - a.bpp)[0];
  if (sniff(best.data) === ".png") return { bytes: Buffer.from(best.data), ext: ".png" };
  if (best.width > TARGET_PX) {
    const raw = decodeBmp32(best.data);
    if (raw) return { raw, ext: ".raw" };
  }
  if (layers.length === 1) return { bytes, ext: ".ico" };

  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.from(best.entry);
  entry.writeUInt32LE(22, 12);
  return { bytes: Buffer.concat([header, entry, best.data]), ext: ".ico" };
}

async function optimize(image) {
  const picked = image.ext === ".ico" ? pickIcoLayer(image.bytes) : image;
  if (picked.raw) {
    const { data, width, height } = picked.raw;
    const bytes = await sharp(data, { raw: { width, height, channels: 4 } })
      .resize(TARGET_PX, TARGET_PX, { fit: "inside" })
      .webp({ quality: 88, effort: 6 })
      .toBuffer();
    return { bytes, ext: ".webp" };
  }
  const { bytes, ext } = picked;
  if ([".png", ".jpg", ".webp", ".gif"].includes(ext) && bytes.length > 4096) {
    try {
      const out = await sharp(bytes, { animated: false })
        .resize(TARGET_PX, TARGET_PX, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 88, effort: 6 })
        .toBuffer();
      if (out.length < bytes.length) return { bytes: out, ext: ".webp" };
    } catch {}
  }
  return { bytes, ext };
}

async function request(url, timeout, accept) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { "User-Agent": UA, Accept: accept },
    });
    if (!res.ok) return null;
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > MAX_BYTES * 4) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    return { res, bytes };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadImage(url, timeout) {
  const got = await request(url, timeout, "image/*,*/*;q=0.8");
  if (!got || got.bytes.length < 64 || got.bytes.length > MAX_BYTES) return null;
  const ext = sniff(got.bytes);
  return ext ? optimize({ bytes: got.bytes, ext }) : null;
}

/** 从首页 HTML 中找 <link rel="...icon..."> ，尺寸大的优先 */
async function discoverIcons(pageUrl, timeout) {
  const got = await request(pageUrl, timeout, "text/html,*/*;q=0.8");
  if (!got) return [];
  const html = got.bytes.subarray(0, 256 * 1024).toString("utf8");
  const base = got.res.url || pageUrl;
  const found = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = tag.match(/\brel\s*=\s*["']?([^"'>]+)/i)?.[1]?.toLowerCase() ?? "";
    if (!rel.includes("icon") || rel.includes("mask-icon")) continue;
    const href = tag.match(/\bhref\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (!href || href.startsWith("data:")) continue;
    const size = Number(tag.match(/\bsizes\s*=\s*["']?(\d+)/i)?.[1] ?? (rel.includes("apple") ? 180 : 32));
    try {
      found.push({ url: new URL(href.replaceAll("&amp;", "&"), base).href, size });
    } catch {}
  }
  return found
    .filter((icon) => icon.size <= 256)
    .sort((a, b) => b.size - a.size)
    .map((icon) => icon.url);
}

async function resolveIcon(site, timeout) {
  const tried = new Set();
  const attempt = async (url) => {
    if (!url || tried.has(url)) return null;
    tried.add(url);
    return downloadImage(url, timeout);
  };

  if (site.img?.startsWith("http")) {
    const direct = await attempt(site.img);
    if (direct) return { ...direct, source: site.img };
  }
  for (const url of [...(await discoverIcons(site.url, timeout)), new URL("/favicon.ico", site.url).href]) {
    const image = await attempt(url);
    if (image) return { ...image, source: url };
  }
  return null;
}

async function runConcurrent(items, concurrency, worker) {
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < items.length) await worker(items[next++]);
    }),
  );
}

async function main() {
  const { timeout, concurrency, force } = readOptions(process.argv.slice(2));
  const sites = collectSites().filter(
    (site) => site.img === PLACEHOLDER_IMG || site.img?.startsWith("http"),
  );
  const previous = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
  const manifest = {};
  mkdirSync(ICON_DIR, { recursive: true });

  let reused = 0;
  let fetched = 0;
  const failed = [];

  await runConcurrent(sites, concurrency, async (site) => {
    const old = previous[site.url];
    if (!force && old && old.img === site.img && existsSync(join(ICON_DIR, old.file))) {
      manifest[site.url] = old;
      reused++;
      return;
    }
    const icon = await resolveIcon(site, timeout);
    if (!icon) {
      failed.push(site);
      return;
    }
    const file = createHash("sha1").update(site.url).digest("hex").slice(0, 16) + icon.ext;
    writeFileSync(join(ICON_DIR, file), icon.bytes);
    manifest[site.url] = { file, img: site.img, source: icon.source };
    fetched++;
  });

  const keep = new Set(Object.values(manifest).map((entry) => entry.file));
  for (const file of readdirSync(ICON_DIR)) if (!keep.has(file)) rmSync(join(ICON_DIR, file));

  mkdirSync(resolve(MANIFEST, ".."), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(MANIFEST, JSON.stringify(sorted, null, 2));

  console.log(`图标：新下载 ${fetched}，复用 ${reused}，失败 ${failed.length}（共 ${sites.length}）`);
  for (const site of failed) console.log(`  × ${site.name} ${site.url}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
