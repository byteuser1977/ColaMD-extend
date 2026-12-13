# ColaMD Extend v2.8.4 版本说明

本文件记录 `2.8.4` 的改动、验证结果与发布注意事项。内容对应上游 v2.8.4（长文编辑提速、大纲跟随滚动、幻灯片分页修复），并带上扩展版自己的导出字体对齐、自定义主题热重载与 Windows 全用户安装配置。

## 上游 v2.8.4 改动

### 长文性能

- 编辑器减少重复扫描，重扫范围收敛到改动附近。
- 字数统计复用没有改动的段落（`documentStats` 走 WeakMap 缓存），含大量价格、公式与代码的文档刷新更快。
- 幻灯片版式为每页建立索引，放映与导出时不再反复测量整篇。

### 查找与大纲

- 查找命中几千处时，上一处 / 下一处切换更快。
- 滚动正文时，大纲跟随当前章节高亮。
- 侧栏「文件 / 大纲」切换栏固定在顶部，列表独立滚动（#217）。

### 幻灯片与表格

- 幻灯片 PDF 分隔线后留空行时不再漏掉分页；放映与打印布局的垂直居中对齐。
- 表格内用中文输入法按 Enter 确认不再跳格；公式边界保留、导出列宽统一（#223 / #224 / #225 系列）。
- 空标题、Tab 分隔的列表标记等表格边界情况补上处理。

### 工程

- 仓库路径含空格时检查脚本不再 ENOENT；CI 改用 Node 22，让 `verify:table-syntax` 拿到全局 `navigator`。
- 表格验收脚本隔离同名进程、各自取空闲端口；补上表格光标、选区与源码模式的验收用例。

## 扩展版改动

### 导出字体与主题热重载

- 导出 HTML 携带编辑器字体变量与标题实际字族 / 字重，自定义主题下导出文档与预览的字体一致，不再回落到默认字体。
- 自定义主题文件变化后，窗口重新聚焦时自动重载主题 CSS，预览不停留在旧样式。
- 修正主题验证脚本的表格单元格选择器，与就地编辑后的 `.cm-md-table-cell` 一致。

### 字数统计复用上游实现

- `main.ts` 改用上游 `documentStats`（WeakMap 缓存），删除三套独立统计函数；`core.ts` 的 `EditorOptions` 补上 `onDocumentChange`，与 `editor.ts` 的双回调用法对齐。
- `clean-html.ts` 按上游四参数签名传入 `wrapTables`，修复合入后的编译错误。

### Windows 安装器

- `electron-builder.yml` 的 `nsis` 增加 `perMachine: true`：安装包固定按「所有用户」安装，跳过「所有用户 / 仅为我」选择页。
- 已存在全用户安装时不再出现「已经存在一个安装到所有用户的安装」提示；升级沿用注册表 `HKLM\SOFTWARE\<APP_GUID>` 记录的安装目录，也不会再装出第二份 per-user 副本。

## 验证结果

- `npm run check:ci`：通过。四份 `tsc`、静态不变量、主题契约与配色、往返保真、表格语法与查找 62 项、Word 导出 17 项、装饰层专项 23 项、导出测量契约 163 项全部通过。
- `npm run build`：由发布 CI 在三个平台各跑一次。
- 本机 Electron 受安全软件拦截，PDF / 幻灯片 / 主题界面验收仍需在 CI 或可用环境补验。

## 版本同步

- `package.json` / `package-lock.json`：`2.8.4`
- `themes/contract.json`：`contractVersion` 为 `2.8.4`（`check:invariants` 要求与 `package.json` 一致）
- `resources/demo/changelog.md`：`## v2.8.4` 段落（上游条目 + 扩展版导出与安装器说明）
- `README.md` / `README_CN.md`：v2.8.4 条目，「基于上游」版本号与徽章更新为 `v2.8.4`
- `docs/social/v2.8.4.md`：上游发布文案（下载链接指向上游 Release，扩展版发布时按 `byteuser1977/ColaMD-extend` 改写）

## 发布注意

- `main` 保持上游镜像（仅 `.gitignore` 一处本地差异），扩展开发与发布在 `extend/2.x`。
- 在 `extend/2.x` 上打 tag `v2.8.4` 并推送，CI（`.github/workflows/release.yml`）构建三平台产物，Release 正文取自 `resources/demo/changelog.md` 的 `## v2.8.4` 段。
- 上一个 GitHub Release 是 `v2.8.3`：`2.8.3-fix1` 只发过 npm、没有打 tag，所以 CI 生成的 compare 链接会指向不存在的 `v2.8.3-fix1`，发布后需改成 `v2.8.3...v2.8.4`。
- npm 上 `latest` 仍为 `2.8.3-fix1`，本版未发布 npm 包；如需发布执行 `npm publish`（需要当前 OTP）。
