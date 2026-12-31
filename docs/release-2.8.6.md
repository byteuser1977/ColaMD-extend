# ColaMD Extend v2.8.6 版本说明

本文件记录 `2.8.6` 的改动、验证结果与发布注意事项。本版基于上游 v2.8.5（上游未升至 2.8.6），集中对齐 Word 与 PDF 导出样式、页幅与中英文字体。

## 扩展版改动

### Word 与 PDF 页幅与版心统一

- PDF `@page` 与 Word `PAGE_MARGIN_TWIPS` 统一为 A4 上下 15mm（850 twips）、左右 20mm（1134 twips），版心宽度均为 170mm（9638 twips）。
- PDF 打印的 user CSS 清零 `.cm-content` 的 `padding-top/left/right` 并取消 `max-width` 列宽上限，使 PDF 纸面版心与 Word 完全一致；不强改 `.cm-*` 的 `line-height`，避免破坏 CodeMirror 行高测量。

### Word 样式按编辑器 computed 值对齐 PDF

- 探针容器挂在 `#editor` 下的隐藏 `.cm-content` 里，直接读取 `.cm-md-*` 计算样式：正文、六级标题、列表、引用、代码块、表格头/格的 `lineHeightPx` 换算精确 twips（`×15`）并统一使用 `LineRuleType.AT_LEAST`。
- 标题支持独立 `font-family`、对齐方式（如居中）、下边框、段前段后距；正文支持 `text-indent` 首行缩进与 computed 段距；`strong` 与行内代码颜色/底色改由探针读取。
- 引用块的字号、颜色、斜体、字体、左边框宽度与缩进跟随 computed 值，不再硬编码斜体灰字。
- 表格按单元格真实 computed 边框写入 `tblBorders`（无竖线主题写 `none`），表头独立底边框、表头 `::after` 底色、单元格内边距与垂直对齐跟随主题。

### 统一中英文字体规则

- CSS `@font-face src: local(...)` 纯别名族（如 `PinkScript Latin`、`PinkScript Mono`、`PinkScript Title CJK`）在渲染端按序展开成 `local()` 实体字体名，避免把 Word 不认识的 CSS 虚拟别名写进 `rFonts`。
- 裸 `fangsong` 通用关键字映射为 `FangSong`（Chrome 会把 `"Fangsong"` 序列化成不带引号的 `fangsong`）。
- 用私有 `@font-face { src: local("...") }` + `document.fonts.load` 探测 OS 实际安装的字体，排除仅存在或加载失败的网络字体与未安装的 Mac 字体。
- 字形覆盖用双参考字体像素哈希判别（`X, A` 与 `X, B` 像素一致即说明字形来自 `X` 自身），避免中文全角字宽等宽（1em）和默认回退基线重合造成的误判。
- 拉丁槽 `w:ascii/hAnsi/cs` 与中文槽 `w:eastAsia` 分别按原栈顺序挑第一个本机已安装且覆盖对应字形的字体；`readDocxStyle` 改为异步并在导出菜单中 `await`。

## 本地验证结果

- `npm run check:ci`：通过（四份 `tsc`、静态不变量、主题契约 `contractVersion = 2.8.6`、`verify:docx`、`verify:live-preview` 等）。
- `npm run build`：通过。
- 离屏真机验收（`scripts/offscreen-window.cjs` 启动、窗口离屏不抢焦点）：
  - 自定义字体栈/边框/行距下 Word XML 各组件 `w:line` 与 computed 换算值一致，PDF 真实导出成功且注入 `15mm 20mm` 页边距。
  - `meeting-minutes.css` + `AGENTS.md`：正文中英文均为仿宋 `FangSong`，标题落到浏览器真实回退到的可用字体。
  - `pink-script-dark.css` + `docs/slides.md`：正文 `Arial` + `Noto Sans SC`，标题 `Arial` + `Noto Serif SC`，代码 `Cascadia Mono` + `Noto Sans SC`，`rFonts` 不含任何 `PinkScript` 虚拟别名。
- 未运行 `npm run verify:export-pdf`：本机未安装 Poppler（`pdfinfo`/`pdftotext`/`pdftoppm`）。`scripts/verify-export-pdf.mjs` 的上下页边距基准已同步改为 30mm（15+15mm），可在装有 Poppler 的环境补跑。

## 版本号同步清单

- `package.json` / `package-lock.json`：`2.8.6`（Android `versionName` / `versionCode` 由 `build.gradle` 从 `package.json` 动态读取）
- `themes/contract.json`：`contractVersion` 为 `2.8.6`（`verify:theme-contract` 校验与 `package.json` 一致）
- `resources/demo/changelog.md`：顶部新增 `## v2.8.6` 段，下一节为 `## v2.8.5`（CI 提取 Release 正文并生成 `v2.8.5...v2.8.6` compare 链接）
- `README.md` / `README_CN.md`：路线图新增 v2.8.6 条目；「基于上游 v2.8.5」与 `upstream-v2.8.5` 徽章保留上游版本
- `site/index.html`：顶部版本徽章更新为 `v2.8.6 · MIT`（「基于上游 v2.8.5」保留上游版本）
- `docs/packaging.md`：发版参考索引补入本文件
- `docs/social/v2.8.6.md`：中英文对外文案

## 发布注意事项

- 提交推送后，在 `extend/2.x` 上打附注 tag `v2.8.6` 并推送，触发 `.github/workflows/release.yml`。
- 若远端已有同名 tag，不要强推覆盖；确认无冲突后再发版。
