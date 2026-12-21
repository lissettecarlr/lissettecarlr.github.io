# 导航站维护

基于 [Astro](https://astro.build/) + Tailwind CSS 的纯静态书签导航，推送到 `main` 后由
`.github/workflows/pages.yml` 构建并部署到 GitHub Pages（仓库 Settings → Pages → Source 选 GitHub Actions）。

## 本地开发

需要 Node.js 22 或更高版本：

```sh
npm ci
npm run dev       # http://localhost:4321
npm run build     # 先执行数据校验，再输出到 dist/
npm run preview

npm run icons     # 可选：下载站点图标到 public/icons/（增量，--force 全量）
npm run health    # 可选：检测链接并写出 data/.generated/health.json，用于卡片角标
```

`public/icons/` 与 `data/.generated/` 不入库，CI 每次部署时生成：

- **图标**：依次尝试 YAML 的外链 `img` → 首页 `<link rel=icon>` → `/favicon.ico`，校验文件头后
  压缩到 80px（多层 ICO 只保留一层，PNG/JPG/32 位 BMP 转 WebP），结果用 Actions cache 跨次复用。
  手动运行 workflow 时勾选 `refresh_icons` 可全量重抓。本地 `/images/` 图片不受影响。
- **健康角标**：401/403/429 显示“受限”，404/410 显示“失效”，5xx/超时/网络错误显示“异常”；
  检测来自 GitHub Actions 海外节点，国内可访问性可能不同。
- workflow 每周一 11:00（北京时间）定时重新检测并部署。

## 目录

```
data/site.yml                 站点信息、外部搜索引擎、分类菜单（图标名取自 lucide.dev）
data/sites/<一级>/<二级>.yml    书签数据
public/images/                本地图片
src/pages/index.astro         页面结构
src/components/               卡片、图标组件
src/scripts/app.ts            搜索、命令面板、收藏、主题等交互
src/styles/global.css         毛玻璃 / 极光背景 / 卡片样式
```

## 分类数据

`data/sites/<一级分类>/<二级分类>.yml` 须与 `data/site.yml` 的 `menu[].submenu[].config`
双向对应。每个文件的根节点为数组，每条记录只能且必须包含以下字段：

```yaml
- name: 非空站点名
  url: https://example.com/
  img: /images/example.png
  description: 非空简介
  tags:
    - 标签一
    - 标签二
    - 标签三
```

`img` 必须是非空字符串；以 `/images/` 开头时，文件必须存在于 `public/images/`。
`img` 为 `/images/favicon.ico` 或外链加载失败时，卡片显示首字母渐变头像。
`tags` 必须有 3–6 个，不能重复、带首尾空格或使用精确标签 `在线`。校验还会拒绝额外字段、
重复名称和规范化后重复的 URL。

可选字段 `overseas: true` 表示国内直连不可达、需要代理，卡片会显示“海外”角标；
搜索 `海外` / `haiwai` 可筛出这些站点。现有标记来自 2026-12-21 在国内网络下的直连 + 本机代理对照测试，
新增站点如需标记请手动加上该字段。

## 交互

- 顶部搜索：实时筛选，支持名称 / 描述 / 标签 / 域名、拼音全拼与首字母（`bizhi`、`bz`），
  `#标签` 精确筛选，多个关键词取交集；查询会同步到 `?q=`，可直接分享链接。
- `/` 聚焦搜索框，`Ctrl/⌘ + K` 打开命令面板（键盘选择，无结果时可跳外部搜索引擎）。
- 卡片星标收藏、最近访问记录保存在浏览器 localStorage。
- 点击卡片标签按该标签筛选；明暗主题跟随系统，可手动切换。

## 链接检查

```sh
npm run check-links -- --timeout 10000 --concurrency 10
```

2xx/3xx 视为可用，401/403/429 标记为“受限”但不判定为死链；404/410/5xx 和网络错误会令命令失败。
加 `--json <路径>` 输出结构化结果。Pages workflow 中检测失败不阻断部署，日志作为 artifact 上传。检查器不内置代理；需要代理复测时，请在已由系统代理、
VPN 或运行环境代理配置接管 Node.js 流量的环境中人工重跑上述命令。
