import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { pinyin } from "pinyin-pro";

const DATA_DIR = join(process.cwd(), "data");
const GENERATED_DIR = join(DATA_DIR, ".generated");
const PLACEHOLDER_IMG = "/images/favicon.ico";

interface IconManifest {
  [siteUrl: string]: { file: string };
}

interface HealthReport {
  checkedAt: string;
  results: { url: string; state: "available" | "restricted" | "failed"; status: number | null; reason: string | null }[];
}

export interface Health {
  level: "restricted" | "down";
  label: string;
  title: string;
}

interface RawSite {
  name: string;
  url: string;
  img: string;
  description: string;
  tags: string[];
  overseas?: boolean;
}

interface RawMenu {
  name: string;
  icon: string;
  submenu: { name: string; icon: string; config: string }[];
}

export interface Engine {
  name: string;
  url: string;
}

export interface SiteMeta {
  title: string;
  description: string;
  favicon: string;
  logo: string;
  since: number;
  author: { name: string };
  engines: Engine[];
  menu: RawMenu[];
}

export interface Site {
  index: number;
  name: string;
  url: string;
  host: string;
  img: string | null;
  description: string;
  tags: string[];
  overseas: boolean;
  initial: string;
  hue: number;
  section: string;
  health: Health | null;
  /** 小写搜索键：[名称, 标签(\u0002 分隔), 描述+域名]，格式见 searchKey */
  keys: [string, string, string];
}

export interface Section {
  id: string;
  name: string;
  icon: string;
  sites: Site[];
}

export interface Group {
  id: string;
  name: string;
  icon: string;
  sections: Section[];
}

function readYaml<T>(path: string): T {
  return load(readFileSync(path, "utf8")) as T;
}

/** 由 scripts/fetch-icons.mjs、check-sites.mjs --json 生成；本地未生成时返回 null */
function readGenerated<T>(name: string): T | null {
  const path = join(GENERATED_DIR, name);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

function toHealth(result: HealthReport["results"][number], checkedAt: string): Health | null {
  if (result.state === "available") return null;
  const detail = result.status ? `HTTP ${result.status}` : (result.reason ?? "无响应");
  const title = `${checkedAt.slice(0, 10)} 由 GitHub Actions 海外节点检测：${detail}`;
  if (result.state === "restricted") return { level: "restricted", label: "受限", title };
  const gone = result.status === 404 || result.status === 410;
  return { level: "down", label: gone ? "失效" : "异常", title };
}

const HAN = /\p{Script=Han}/u;

/**
 * 输出 `原文\u0001 后缀1 后缀2 …`：拼音部分只收录从音节边界开始的后缀，
 * 客户端用 `" " + 关键词` 匹配，避免 "yong|hu" 这类跨音节误命中 "gh"。
 */
function searchKey(text: string) {
  const plain = text.toLowerCase();
  if (!HAN.test(text)) return `${plain}\u0001`;
  const options = { toneType: "none", type: "array", nonZh: "consecutive", v: true } as const;
  const syllables = pinyin(text, options).map((s) => s.toLowerCase().replace(/\s+/g, ""));
  const suffixes = new Set<string>();
  for (let i = 0; i < syllables.length; i++) {
    const rest = syllables.slice(i);
    suffixes.add(rest.join(""));
    suffixes.add(rest.map((s) => s[0]).join(""));
  }
  suffixes.delete("");
  return `${plain}\u0001 ${[...suffixes].join(" ")}`;
}

function hashHue(text: string) {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % 360;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function loadData() {
  const meta = readYaml<SiteMeta>(join(DATA_DIR, "site.yml"));
  const icons = readGenerated<IconManifest>("icons.json") ?? {};
  const report = readGenerated<HealthReport>("health.json");
  const health = new Map(report?.results.map((r) => [r.url, toHealth(r, report.checkedAt)]));
  const sites: Site[] = [];

  const groups: Group[] = meta.menu.map((group) => ({
    id: group.name,
    name: group.name,
    icon: group.icon,
    sections: group.submenu.map((sub) => {
      const raw = readYaml<RawSite[]>(join(DATA_DIR, "sites", `${sub.config}.yml`));
      const section: Section = {
        id: sub.config.replaceAll("/", "-"),
        name: sub.name,
        icon: sub.icon,
        sites: [],
      };
      for (const item of raw) {
        const host = hostOf(item.url);
        const site: Site = {
          index: sites.length,
          name: item.name,
          url: item.url,
          host,
          img: icons[item.url]
            ? `/icons/${icons[item.url]!.file}`
            : item.img === PLACEHOLDER_IMG
              ? null
              : item.img,
          description: item.description,
          tags: item.tags,
          overseas: item.overseas === true,
          initial: [...item.name.trim()][0]!.toUpperCase(),
          hue: hashHue(item.name),
          section: sub.name,
          health: health.get(item.url) ?? null,
          keys: [
            searchKey(item.name),
            item.tags.map(searchKey).join("\u0002"),
            `${item.description} ${host}${item.overseas ? " 海外 haiwai hw" : ""}`.toLowerCase(),
          ],
        };
        sites.push(site);
        section.sites.push(site);
      }
      return section;
    }),
  }));

  return { meta, groups, sites, checkedAt: report?.checkedAt ?? null };
}
