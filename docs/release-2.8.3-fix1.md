# ColaMD Extend v2.8.3-fix1 版本说明

本文件记录 `2.8.3-fix1` 的代码改动、验证结果与发布注意事项。内容对应上游 v2.8.3（列表一级顶格、折行悬挂 0px 对齐、逐行选区绘制、标签页默认宽度加倍），并带上扩展版自己的图片与导出修复：HTML 块/行内 `<img>` 的相对路径按文档目录解析，Word 导出同样解析后再截图，PDF 与幻灯片 PDF 打印前等待图片加载完成。

npm 上的 `2.8.3` 已于 2026-11-27 发布并标记废弃（`Deprecated: please use version 2.8.1 instead.`），版本号不可覆盖；本版以 `2.8.3-fix1` 发布。

## 上游 v2.8.3 改动

### 列表版式拉直

- 一级有序与无序列表与正文顶到同一列，标记前缀连同后面的空格占自己一格，二级起每层缩进一格。
- 有序序号按位数挂档（`cm-md-li-d2` / `d3` / `d4`），前缀宽度与悬挂缩进共用 `--li-hang`，折行第二行与首行正文 0px 对齐。
- 圆点与有序序号都连同后面的空格一起进入替换或标记区间，任何字体下首行与续行都不会错位。

### 三击选行与逐行选区绘制

- 三击只选当前行内容，不再吞掉行尾换行与下一行，三击后删除不会吃掉下方正文。
- 新增 `src/renderer/editor/selection-layer.ts`：`perLineDrawSelection()` 按每行自身左边距逐行绘制选区，缩进行的选区与折行段落不再在左侧空白处出血；`tripleClickLineSelection` 提供三击行为。
- `core.ts` 用上述扩展替换 CodeMirror 自带的 `drawSelection()`；扩展版的 `editorExtensions()` 架构与 `tableEditing` 保留。
- `editor.ts` 的复制/导出选区清理同步移除新增的列表类名（`cm-md-li-unordered*`、`cm-md-li-d2/3/d4`）。

### 标签页宽度

- 默认宽度改为行高 6 倍（216px），下限保持行高 2 倍（72px）；标签多时逐级压缩，到下限后才横向滚动。

### 合并说明

- 上游改动涉及 `live-preview.ts`、`editor-preview.css`、`base.css`、`design.md`，并新增 `selection-layer.ts`；扩展版的 HTML 图片解析、表格就地编辑、幻灯片版式等逻辑全部保留。
- `core.ts` 的冲突按扩展版架构解决：保留 `editorExtensions(sourceMode, editable, onChange)` 与 `tableEditing`，接入上游的 `perLineDrawSelection()` 与 `tripleClickLineSelection`。

## 扩展版修复

### HTML 图片相对路径

- 编辑器里 HTML 块与行内 HTML 的 `<img src="docs/a.png">` 与 Markdown 图片一样，按当前文档的 `file://` URL 解析成绝对地址再加载，不再按应用自身页面解析导致破图。
- `HTMLWidget` 把基准 URL 纳入 `eq()`，切换文档时重新解析并重建；图片加载/失败后重新测量块高，下方行不会错位。
- 文档里写的相对路径一个字符都不改，保存写回的仍是原文。

### Word 导出

- `markdownWithHtmlImages()` 新增文档基准参数，送截图前把 HTML 块内 `img[src]` 解析成绝对地址；截图窗口位于系统临时目录也不会再丢图。
- 绝对地址与远程地址保持原样；基准为空（无标题文档）时退回原文行为。

### PDF 与幻灯片 PDF

- 新增 `waitForImages()`（`print-layout.ts`），整篇渲染后等待图片加载完成（最多 5 秒，超时放行）再打印；PDF 与幻灯片导出都接上，长文档视口外刚渲染出来的图片不再印成空白。
- HTML 导出不需要图片本体，不等待，避免白等；图片长图导出由隐藏窗口自己等待图片完成。

## 验证结果

- `npx tsc --noEmit -p tsconfig.renderer.json`：通过
- `npm run build`：通过
- `npm run verify:markdown`：99 SAME / 0 DIFF
- `npm run check:theme-colors`：12 套内置与独立主题契约全部通过
- 本机 Electron 受安全软件拦截，PDF/Word 端到端导出未在本机验收；发布前需在可用环境打开含 HTML 图片块的文档补验。

## 版本同步

- `package.json` / `package-lock.json`：`2.8.3-fix1`（扩展版包名 `@bytechain.cn/colamd`、files/exports/bin 等发布字段保持不变）
- `themes/contract.json`：`contractVersion` 同步为 `2.8.3-fix1`（`verify:theme-contract` 要求与 `package.json` 版本一致）
- `resources/demo/changelog.md`：v2.8.3-fix1 段落（上游条目 + 扩展版图片与导出修复说明）
- `README.md` / `README_CN.md`：v2.8.3-fix1 条目；「基于上游」版本号与徽章仍为上游 `2.8.3`
- `docs/word-export.md`：`markdownWithHtmlImages` 调用示例与 HTML 块图片解析规则
- `docs/editor-architecture.md`：图片相对路径解析时机与打印前等待图片

## 涉及文件

修改：

- `src/renderer/editor/live-preview.ts`（HTML widget 基准 URL、图片解析）
- `src/renderer/editor/html-export.ts`（Word 导出前解析 HTML 块图片）
- `src/renderer/print-layout.ts`（`waitForImages`）
- `src/renderer/slides-export.ts`（幻灯片导出入参接入等待图片）
- `src/renderer/main.ts`（Word 导出传文档基准、打印前等待图片）
- `src/renderer/editor/core.ts`、`src/renderer/editor/editor.ts`（逐行选区与三击选行）
- `src/renderer/editor/live-preview.ts`、`src/renderer/themes/editor-preview.css`、`src/renderer/themes/base.css`（上游列表版式与标签宽度）
- `resources/demo/changelog.md`、`README.md`、`README_CN.md`、`docs/word-export.md`、`docs/editor-architecture.md`、`package.json`、`package-lock.json`、`themes/contract.json`

新增：

- `src/renderer/editor/selection-layer.ts`
- `docs/social/v2.8.3.md`（上游发布文案）

## 发布注意

- `main` 保持上游镜像（仅 `.gitignore` 一处本地差异），扩展开发在 `extend/2.x`；本版合并提交为 `a650dc9`（Merge branch 'main' into extend/2.x）。
- 发布命令使用 `npm publish --tag fix`（沿用 `2.7.13-fix1` 的做法），`latest` 保持指向 `2.8.2`；如需把 fix1 设为默认安装版本，再执行 `npm dist-tag add @bytechain.cn/colamd@2.8.3-fix1 latest`。
- `docs/social/v2.8.3.md` 为上游发布文案，链接指向上游 Release；扩展版发布时按 `byteuser1977/ColaMD-extend` 的 Release 地址改写。
- 发布前在 CI 或可用环境补跑 `verify:docx`、`verify:export-pdf`、`verify:slides-export`、`verify:image-export`，覆盖 HTML 块图片与长文档图片导出。
