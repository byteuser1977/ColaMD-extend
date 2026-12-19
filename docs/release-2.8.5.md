# ColaMD Extend v2.8.5 版本说明

本文件记录 `2.8.5` 的改动、验证结果与发布注意事项。内容对应上游 v2.8.5（段落排版增量重算、引用与列表编辑、表格光标与双向选区、首帧主题底色），扩展版同版把官网页面源码收进 `site/` 目录并把项目官网切换到本次部署的站点。

## 上游 v2.8.5 改动

### 段落排版与编辑

- 段落排版改为增量重算：编辑长列表和长引用时只重排受影响的区间，不再整篇重算；修复打开长文档后第一次按回车时画面跳动的问题。
- 回车、退格拆分与合并段落更可靠：引用与列表里的空行按段距显示，空段按正文段排版，退格撤掉空段不拆开引用。
- 相邻引用按语法边界区分，引用中的空行与续写代码的容器前缀保留。
- 列表内部空段的回车续写、列表续段的空段处理修正；编辑时上方的列表不再整体下移一行。
- 上下移动光标时保持当前列；表格单元格内跳到折行行首或行尾时，光标留在当前单元格；按实际字形绘制双向选区，中文、英文与阿拉伯文混排时更贴合文字。

### 启动首帧主题

- 新增 `src/renderer/public/theme-boot.js`，在 `<body>` 最前同步加载，启动首帧直接使用已保存主题的底色，使用内置深色主题时减少白色闪屏。
- 首帧脚本回归测试校验 `type="module"` 等属性，防止异步脚本漏检。

### 工程

- 新增 `scripts/check-invariants.mjs` 静态不变量检查（主题变量、widget 缓冲、顶栏按钮、对外文案破折号、版本号与 changelog 对齐、打包配置、验收脚本约束、文档相对链接、首帧主题脚本等），并加入 `npm run check:ci`。
- 新增 `scripts/verify-caret-vertical.mjs`、`scripts/verify-workdir-contract.mjs`、`scripts/benchmark-editor.mjs`，`verify:caret-vertical` 加入 package.json 脚本。
- 新增 `.github/workflows/ci.yml`。

## 扩展版改动

### 合并上游 v2.8.5

- `extend/2.x` 合并 `main`（上游 v2.8.5），冲突集中在 `package.json`、`package-lock.json` 与 `README.md`：
  - `package.json` / `package-lock.json` 保留扩展版的 npm 身份（`@bytechain.cn/colamd`）、`publishConfig`、`files` 与扩展版依赖集合，版本号与上游对齐为 `2.8.5`。
  - `README.md` 保留扩展版的 v2.8.4 条目，并补上上游 v2.8.5 条目。
- 扩展版原有功能（主题令牌 Word 导出、HTML 图片路径解析、幻灯片版式与导出、Android、显示插件系统、库渲染器）全部保留。

### 官网页面源码入库与官网地址

- 新增 `site/` 目录：单页静态官网（`index.html`、`styles.css`、`app.js` 与三个素材文件），暗色极简风格，本地可直接打开预览，也可作为静态资源独立部署。
- 项目官网地址切换为本次部署的站点 `https://colamd-extend.traesite.cn/`：中英文 README 的官网入口与 `package.json` 的 `homepage` 同步更新，官网页面展示的版本号同步为 `2.8.5`。

## 验证结果

- `npm run check:ci`：通过。四份 `tsc`、静态不变量、主题契约与配色、往返保真、表格语法、Word 导出 17 项、装饰层专项 23 项、导出测量契约 163 项全部通过。
- `npm run verify:theme-contract`：通过，`contractVersion` 与 `package.json` 均为 `2.8.5`。
- `npm run build`：由发布 CI 在三个平台各跑一次。
- 本机 Electron 受安全软件拦截，真机界面验收仍需在 CI 或可用环境补验。

## 版本同步

- `package.json` / `package-lock.json`：`2.8.5`
- `themes/contract.json`：`contractVersion` 为 `2.8.5`
- `resources/demo/changelog.md`：`## v2.8.5` 段（上游条目 + 扩展版官网与同步说明）
- `README.md` / `README_CN.md`：v2.8.5 条目，「基于上游」版本号与徽章更新为 `2.8.5`，官网入口指向部署站点
- `docs/social/v2.8.5.md`：上游文案的下载链接改为指向 `byteuser1977/ColaMD-extend` 的 v2.8.5 Release
- `site/index.html`：官网展示版本更新为 `2.8.5`

## 发布注意

- `main` 保持上游镜像，扩展开发与发布在 `extend/2.x`。
- 在 `extend/2.x` 上打附注 tag `v2.8.5` 并推送；`.github/workflows/release.yml` 构建 Windows、Linux 与 Android 三份产物（macOS 构建已从工作流移除），Release 正文取 `resources/demo/changelog.md` 的 `## v2.8.5` 段，changelog 下一节是 `v2.8.4`，所以 CI 生成的 compare 链接 `v2.8.4...v2.8.5` 有效。
- 本地通过 `git fetch upstream` 拉到的上游 tag `v2.8.5` 指向上游提交，发布前先删除本地该 tag，再在 `extend/2.x` 的发布提交上重新创建；`origin` 上没有 `v2.8.5`，推送不会覆盖已有 tag。
- npm 上 `latest` 仍为 `2.8.3-fix1`，`2.8.4` 与 `2.8.5` 未发布 npm 包；如需发布执行 `npm publish`（需要当前 OTP）。发布 npm 包前先跑 `npm run build && npm run build:lib`。
