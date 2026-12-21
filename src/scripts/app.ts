interface ClientSite {
  n: string;
  u: string;
  s: string;
  d: string;
  t: string[];
  k: [string, string, string];
}

interface Engine {
  name: string;
  url: string;
}

interface Query {
  tokens: string[];
  tags: string[];
}

const FAV_KEY = "nav:favs";
const RECENT_KEY = "nav:recent";
const THEME_KEY = "nav:theme";
const RECENT_MAX = 12;

const { engines, sites } = JSON.parse(document.getElementById("nav-data")!.textContent!) as {
  engines: Engine[];
  sites: ClientSite[];
};
const tagSets = sites.map((site) => new Set(site.t.map((tag) => tag.toLowerCase())));

function splitKey(key: string) {
  const [plain = "", py = ""] = key.split("\u0001");
  return { plain, py };
}

const matchers = sites.map(({ k: [name, tags, rest] }) => {
  const parts = tags.split("\u0002").map(splitKey);
  return {
    name: splitKey(name),
    tags: { plain: parts.map((p) => p.plain).join("\u0002"), py: parts.map((p) => p.py).join("") },
    rest,
  };
});
const indexByUrl = new Map(sites.map((site, i) => [site.u, i]));
const cardByIndex = new Map(
  [...document.querySelectorAll<HTMLElement>("[data-card]")].map((el) => [Number(el.dataset.i), el]),
);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const store = {
  get(key: string): string[] {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  },
  set(key: string, value: string[]) {
    localStorage.setItem(key, JSON.stringify(value));
  },
};

function urlsToIndexes(urls: string[]) {
  return urls.map((url) => indexByUrl.get(url)).filter((i): i is number => i !== undefined);
}

// ---------- 搜索 ----------

function parseQuery(raw: string): Query {
  const query: Query = { tokens: [], tags: [] };
  for (const part of raw.trim().toLowerCase().split(/\s+/)) {
    if (!part) continue;
    if (part.length > 1 && part.startsWith("#")) query.tags.push(part.slice(1));
    else query.tokens.push(part);
  }
  return query;
}

const isEmptyQuery = (query: Query) => query.tokens.length === 0 && query.tags.length === 0;

/** 返回 -1 表示不匹配；名称前缀 > 名称包含 > 标签 > 描述/域名。拼音只从音节边界匹配 */
function score(i: number, query: Query) {
  for (const tag of query.tags) if (!tagSets[i]!.has(tag)) return -1;
  const { name, tags, rest } = matchers[i]!;
  let total = 1;
  for (const token of query.tokens) {
    const pyToken = ` ${token}`;
    if (name.plain.startsWith(token) || name.py.startsWith(pyToken)) total += 100;
    else if (name.plain.includes(token) || name.py.includes(pyToken)) total += 60;
    else if (tags.plain.includes(token) || tags.py.includes(pyToken)) total += 30;
    else if (rest.includes(token)) total += 10;
    else return -1;
  }
  return total;
}

function engineUrl(engine: Engine, raw: string) {
  return engine.url.replace("{q}", encodeURIComponent(raw.trim()));
}

// ---------- 网格筛选 ----------

const searchInput = $<HTMLInputElement>("search");
const searchClear = $("search-clear");
const resultCount = $("result-count");
const emptyState = $("empty");
const emptyEngines = $("empty-engines");
const personal = $("personal");

function applyFilter(raw: string) {
  const query = parseQuery(raw);
  const active = !isEmptyQuery(query);
  let visible = 0;

  cardByIndex.forEach((card, i) => {
    const show = !active || score(i, query) >= 0;
    card.hidden = !show;
    if (show) visible++;
  });

  document.querySelectorAll<HTMLElement>("[data-section]").forEach((section) => {
    const count = section.querySelectorAll("[data-card]:not([hidden])").length;
    section.hidden = count === 0;
    section.querySelector("[data-count]")!.textContent = String(count);
    document.querySelector(`[data-nav="${section.id}"]`)?.classList.toggle("opacity-35", count === 0);
  });
  document.querySelectorAll<HTMLElement>("[data-group]").forEach((group) => {
    group.hidden = !group.querySelector("[data-section]:not([hidden])");
  });

  searchClear.classList.toggle("hidden", !raw);
  resultCount.classList.toggle("hidden", !active);
  resultCount.textContent = `${visible} 个结果`;
  emptyState.classList.toggle("hidden", visible > 0);
  personal.classList.toggle("hidden", active || !hasPersonal());

  if (visible === 0) {
    emptyEngines.replaceChildren(
      ...engines.map((engine) => {
        const link = document.createElement("a");
        link.href = engineUrl(engine, raw.replace(/#\S+/g, ""));
        link.target = "_blank";
        link.rel = "noopener";
        link.className = "glass rounded-full px-4 py-1.5 text-sm transition hover:text-violet-600";
        link.textContent = `在 ${engine.name} 中搜索`;
        return link;
      }),
    );
  }

  const url = new URL(location.href);
  if (raw.trim()) url.searchParams.set("q", raw.trim());
  else url.searchParams.delete("q");
  history.replaceState(null, "", url);
}

function setSearch(value: string) {
  searchInput.value = value;
  applyFilter(value);
}

searchInput.addEventListener("input", () => applyFilter(searchInput.value));
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setSearch("");
    searchInput.blur();
  }
});
searchClear.addEventListener("click", () => {
  setSearch("");
  searchInput.focus();
});

// ---------- 收藏 / 最近访问 ----------

const favsWrap = $("favs-wrap");
const favsGrid = $("favs");
const recentWrap = $("recent-wrap");
const recentList = $("recent");

const hasPersonal = () => store.get(FAV_KEY).length > 0 || store.get(RECENT_KEY).length > 0;

function smallIcon(i: number, size: "sm" | "md") {
  const icon = cardByIndex.get(i)!.querySelector(".fav-icon")!.cloneNode(true) as HTMLElement;
  icon.classList.remove(
    ...[...icon.classList].filter((c) => /^(sm:)?(size-|rounded-|text-(sm|base))/.test(c)),
  );
  icon.classList.add(...(size === "sm" ? ["size-5", "rounded-md", "text-[10px]"] : ["size-8", "rounded-lg", "text-sm"]));
  return icon;
}

function renderPersonal() {
  const favs = urlsToIndexes(store.get(FAV_KEY));
  const recent = urlsToIndexes(store.get(RECENT_KEY));

  favsGrid.replaceChildren(
    ...favs.map((i) => {
      const clone = cardByIndex.get(i)!.cloneNode(true) as HTMLElement;
      clone.hidden = false;
      return clone;
    }),
  );
  recentList.replaceChildren(
    ...recent.map((i) => {
      const link = document.createElement("a");
      link.href = sites[i]!.u;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.dataset.visit = String(i);
      link.className =
        "glass flex items-center gap-2 rounded-full py-1 pr-3.5 pl-1.5 text-sm transition hover:-translate-y-0.5 hover:shadow-md";
      link.append(smallIcon(i, "sm"), sites[i]!.n);
      return link;
    }),
  );

  favsWrap.classList.toggle("hidden", favs.length === 0);
  recentWrap.classList.toggle("hidden", recent.length === 0);
  personal.classList.toggle("hidden", !isEmptyQuery(parseQuery(searchInput.value)) || !hasPersonal());

  const favSet = new Set(favs);
  document.querySelectorAll<HTMLElement>("[data-star]").forEach((button) => {
    button.toggleAttribute("data-on", favSet.has(Number(button.dataset.star)));
  });
}

function toggleFav(i: number) {
  const url = sites[i]!.u;
  const favs = store.get(FAV_KEY);
  store.set(FAV_KEY, favs.includes(url) ? favs.filter((u) => u !== url) : [...favs, url]);
  renderPersonal();
}

function recordVisit(i: number) {
  const url = sites[i]!.u;
  store.set(RECENT_KEY, [url, ...store.get(RECENT_KEY).filter((u) => u !== url)].slice(0, RECENT_MAX));
  // 当前页面马上要失焦，延后重排避免点击瞬间布局跳动
  setTimeout(renderPersonal, 300);
}

$("recent-clear").addEventListener("click", () => {
  store.set(RECENT_KEY, []);
  renderPersonal();
});

// ---------- 事件委托 ----------

document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;

  const star = target.closest<HTMLElement>("[data-star]");
  if (star) {
    event.preventDefault();
    toggleFav(Number(star.dataset.star));
    return;
  }

  const tag = target.closest<HTMLElement>("[data-tag]");
  if (tag) {
    event.preventDefault();
    setSearch(`#${tag.dataset.tag}`);
    window.scrollTo({ top: 0 });
    return;
  }

  const visit = target.closest<HTMLElement>("[data-visit]");
  if (visit) recordVisit(Number(visit.dataset.visit));
});

document.addEventListener("auxclick", (event) => {
  const visit = (event.target as HTMLElement).closest<HTMLElement>("[data-visit]");
  if (visit && event.button === 1) recordVisit(Number(visit.dataset.visit));
});

document.addEventListener("pointermove", (event) => {
  const card = (event.target as HTMLElement).closest<HTMLElement>(".card");
  if (!card) return;
  const rect = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
  card.style.setProperty("--my", `${event.clientY - rect.top}px`);
});

// ---------- 命令面板 ----------

type PaletteItem = { kind: "site"; i: number } | { kind: "engine"; engine: Engine };

const palette = $<HTMLDialogElement>("palette");
const paletteInput = $<HTMLInputElement>("palette-input");
const paletteList = $("palette-list");
let paletteItems: PaletteItem[] = [];
let selected = 0;

function paletteResults(raw: string): PaletteItem[] {
  const query = parseQuery(raw);
  if (isEmptyQuery(query)) {
    const indexes = [...new Set([...urlsToIndexes(store.get(FAV_KEY)), ...urlsToIndexes(store.get(RECENT_KEY))])];
    return indexes.slice(0, 20).map((i) => ({ kind: "site", i }));
  }
  const matched = sites
    .map((_, i) => [i, score(i, query)] as const)
    .filter(([, s]) => s >= 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([i]): PaletteItem => ({ kind: "site", i }));
  return [...matched, ...engines.map((engine): PaletteItem => ({ kind: "engine", engine }))];
}

function renderPalette() {
  const raw = paletteInput.value;
  paletteItems = paletteResults(raw);
  selected = 0;

  if (paletteItems.length === 0) {
    const hint = document.createElement("li");
    hint.className = "px-3 py-10 text-center text-sm text-slate-400";
    hint.textContent = "输入关键词开始搜索；收藏和最近访问会显示在这里";
    paletteList.replaceChildren(hint);
    return;
  }

  paletteList.replaceChildren(
    ...paletteItems.map((item, index) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.dataset.index = String(index);
      li.className = "palette-item flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5";

      const text = document.createElement("div");
      text.className = "min-w-0 flex-1";
      const title = document.createElement("div");
      title.className = "truncate text-sm font-medium";
      const sub = document.createElement("div");
      sub.className = "truncate text-xs text-slate-500 dark:text-slate-400";
      text.append(title, sub);

      const meta = document.createElement("span");
      meta.className = "shrink-0 rounded-md bg-slate-900/5 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-white/10 dark:text-slate-400";

      if (item.kind === "site") {
        const site = sites[item.i]!;
        title.textContent = site.n;
        sub.textContent = site.d;
        meta.textContent = site.s;
        li.append(smallIcon(item.i, "md"), text, meta);
      } else {
        const icon = document.createElement("span");
        icon.className = "grid size-8 shrink-0 place-items-center rounded-lg bg-slate-900/5 text-sm dark:bg-white/10";
        icon.textContent = "↗";
        title.textContent = `在 ${item.engine.name} 中搜索 “${raw.trim()}”`;
        sub.textContent = new URL(item.engine.url.replace("{q}", "")).hostname;
        meta.textContent = "外部";
        li.append(icon, text, meta);
      }
      return li;
    }),
  );
  updateSelection();
}

function updateSelection() {
  paletteList.querySelectorAll<HTMLElement>("[role=option]").forEach((li, index) => {
    li.setAttribute("aria-selected", String(index === selected));
    if (index === selected) li.scrollIntoView({ block: "nearest" });
  });
}

function openItem(item: PaletteItem | undefined) {
  if (!item) return;
  if (item.kind === "site") {
    window.open(sites[item.i]!.u, "_blank", "noopener");
    recordVisit(item.i);
  } else {
    window.open(engineUrl(item.engine, paletteInput.value), "_blank", "noopener");
  }
  palette.close();
}

function openPalette() {
  if (palette.open) return palette.close();
  paletteInput.value = "";
  renderPalette();
  palette.showModal();
  paletteInput.focus();
}

paletteInput.addEventListener("input", renderPalette);
paletteInput.addEventListener("keydown", (event) => {
  const count = paletteItems.length;
  if (event.key === "ArrowDown" && count) {
    selected = (selected + 1) % count;
  } else if (event.key === "ArrowUp" && count) {
    selected = (selected - 1 + count) % count;
  } else if (event.key === "Enter") {
    event.preventDefault();
    openItem(paletteItems[selected]);
    return;
  } else {
    return;
  }
  event.preventDefault();
  updateSelection();
});
paletteList.addEventListener("pointermove", (event) => {
  const li = (event.target as HTMLElement).closest<HTMLElement>("[role=option]");
  if (li && Number(li.dataset.index) !== selected) {
    selected = Number(li.dataset.index);
    updateSelection();
  }
});
paletteList.addEventListener("click", (event) => {
  const li = (event.target as HTMLElement).closest<HTMLElement>("[role=option]");
  if (li) openItem(paletteItems[Number(li.dataset.index)]);
});
palette.addEventListener("click", (event) => {
  if (event.target === palette) palette.close();
});
$("palette-btn").addEventListener("click", openPalette);

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openPalette();
    return;
  }
  const typing = (event.target as HTMLElement).closest("input, textarea, [contenteditable]");
  if (event.key === "/" && !typing && !palette.open) {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

// ---------- 主题 ----------

$("theme-btn").addEventListener("click", () => {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
});

// ---------- 移动端抽屉 ----------

const sidebar = $("sidebar");
const drawerMask = $("drawer-mask");

function setDrawer(open: boolean) {
  sidebar.toggleAttribute("data-open", open);
  drawerMask.classList.toggle("hidden", !open);
}

$("menu-btn").addEventListener("click", () => setDrawer(true));
drawerMask.addEventListener("click", () => setDrawer(false));
sidebar.addEventListener("click", (event) => {
  if ((event.target as HTMLElement).closest("[data-nav]")) setDrawer(false);
});

// ---------- 侧边栏滚动联动 ----------

const navScroller = sidebar.querySelector("nav")!;
let currentNav: HTMLElement | null = null;

// 不用 scrollIntoView：它会打断页面正在进行的平滑滚动
function revealNav(link: HTMLElement) {
  const top = link.offsetTop - navScroller.offsetTop;
  const bottom = top + link.offsetHeight;
  if (top < navScroller.scrollTop) navScroller.scrollTop = top - 32;
  else if (bottom > navScroller.scrollTop + navScroller.clientHeight)
    navScroller.scrollTop = bottom - navScroller.clientHeight + 32;
}

const spy = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const link = document.querySelector<HTMLElement>(`[data-nav="${entry.target.id}"]`);
      if (!link || link === currentNav) continue;
      currentNav?.removeAttribute("aria-current");
      link.setAttribute("aria-current", "true");
      revealNav(link);
      currentNav = link;
    }
  },
  { rootMargin: "-96px 0px -65% 0px" },
);
document.querySelectorAll("[data-section]").forEach((section) => spy.observe(section));

// ---------- 初始化 ----------

renderPersonal();
const initialQuery = new URL(location.href).searchParams.get("q");
if (initialQuery) setSearch(initialQuery);
