# Packaging Notes

本地打包操作规矩。打包配置契约（排除 `node_modules`、裁剪 `electronLanguages`、分架构打包、NSIS 命名无空格）写在 `electron-builder.yml` 注释中，并由 `scripts/check-invariants.mjs` 强制检查。

## 本地验证规矩

按 PR #82 的配置（2026-09-13 合入），本地实测：

| 项 | 之前 | 之后 |
| --- | --- | --- |
| app bundle（未压缩） | 408 MB | 215 MB |
| `app.asar` | 169 MB | 10.7 MB |
| 每架构 zip（自动更新要下的量） | universal 207 MB | **arm64 85.3 MB / x64 90.1 MB** |

那 169MB 的 asar 里几乎全是被复制进包的生产依赖（光 mermaid 一个就 83.5MB；它在 2026-10 换成了 Pele，2.2MB），而 electron-vite 早已把这些库内联进 `dist`（dist 总共 10MB），所以那份拷贝是死重。asar 瘦身后只剩 `dist` 加 `package.json`，10.7MB，对得上。

**规矩**

- 主进程、preload、渲染层都由 electron-vite 打成完整 bundle，运行时不需要 `node_modules`，因此 `files` 里显式排除 `node_modules/**/*`
- **例外**：一旦引入运行期从 `node_modules` 加载的包（原生模块 `.node` 是典型），必须把它从排除名单里放出来，否则打包后运行会崩。判断方法：检查 `dist/main/index.js` 里除了 Node 内置模块和 `electron`，还有没有 `require('包名')`
- 语言包只保留 en / zh（`electronLanguages`），其余 Chromium 语言删掉可省几十 MB
- mac 默认用 `mac.target` 的 arch 列表打两份产物（`arm64` + `x64`），**不分 universal**：universal 会把两套 Chromium 运行时塞进同一个包，每个用户多下几十 MB。两个架构的 zip 会写进同一个 `latest-mac.yml`，自动更新会按架构自己选，用户无感

## 时间花在哪里

单架构 `--dir` 实测（arm64 主机、Electron 运行时已在本地缓存，`release/` 干净、无并发打包）：

| 步骤 | 实测耗时 | 说明 |
| --- | --- | --- |
| `npm run build`（electron-vite） | 4 到 6 秒 | 渲染层、主进程、preload 全量打包 |
| `electron-builder --mac --dir --arm64` | **约 12 秒** | 连续两次：11.0 秒、12.8 秒 |

**更正**：这个文件最初记录「打包 6 到 8 分钟为常态」，那个数字不可信。测出 6 到 8 分钟的那几次，同时有别的打包进程在写同一个 `release/` 目录，其中一个还是被中途杀掉、留下半成品 bundle，之后的打包要在那个目录上重做一遍拷贝与属性清理。干净状态下是十几秒级。要复核耗时，请在无并发打包、`release/` 干净的前提下测，并且用 `time` 记录实际值，不要凭印象。

CI 上的 mac job（universal 加签名、公证、dmg 压缩）实测 7 分 20 秒（v2.0.5），那部分成本主要在等 Apple 公证和压缩，和本地不同。

## 本地验证打包的规矩

- **验证功能不必打包**：`npm run build` 之后用 `npx electron . --remote-debugging-port=9222 --user-data-dir=/tmp/cola-test <文件>` 直接跑 `dist` 产物，几秒就能起来，和打包后的应用是同一份代码。只有要验签名、公证、包体积或真实安装包时才需要 `electron-builder`
- **只打单架构 `--dir`**：本地验证用 `npx electron-builder --mac --dir --arm64`。`universal` 要合并两套运行时，`dmg` 要压缩，这两件事只在发版时做，本地验证用不上
- **不要在软链 `node_modules` 的 worktree 里打包**：`git worktree` + 软链 `node_modules` 时，electron-builder 解析生产依赖会失败，日志里出现一串 `cannot find path for dependency dependencies=[katex@undefined, ...]`。产物可能缺失依赖，且依赖解析仍会走一遍。要在有真实 `node_modules` 的目录里打包
- **跳过签名**：本地用 `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --dir`，避免钥匙串报错。本地包未签名未公证，只用于自己测试，不要发给用户
- **`files` 保持只装 `dist/**/*`**：渲染层与主进程已由 electron-vite 打包完整，不需要把 `node_modules` 装进 asar
- **`electron` 包自 Electron 42 起不在 `postinstall` 下载二进制**（`ELECTRON_SKIP_BINARY_DOWNLOAD` 也不再支持）。本地要跑起来先 `npx install-electron`，或者直接 `npx electron .`，它会按需下载。CI 不受影响：`npm run build` 不需要二进制，`electron-builder` 打包时自己去取
- **打包前先杀掉真机测试残留的应用实例**：曾经有一个测试实例（从 `release/mac-arm64/ColaMD.app` 启动、`--user-data-dir` 指向 `/tmp`）忘了关，`electron-builder` 卡在 `packaging platform=darwin` 不动，CPU 0%、日志无报错、八分钟不结束。原因是它要覆盖一个正在被使用的 app bundle。测试结束后用 `pgrep -fl 'user-data-dir=/tmp|/Applications/ColaMD'` 确认残留；只杀 `/tmp` 测试实例，不要动用户正在用的 `/Applications/ColaMD.app`
- **同一个位置卡住过两次**：另一次没有残留实例，日志停在 `downloaded label=electron progress=100%` 之后的 `packaging`，同样 0% CPU、无报错。原因未确认（当时机器上有网络抖动，`git push` 也超时过）。处理办法是杀掉重跑，或者按上一条改用 `npx electron .` 验证

## npm 库构建（2.x 渲染器）

`npm run build:lib` 走独立的 `vite.lib.config.ts`，产物固定为两个文件，不生成额外 chunk 或相对资源：

| 文件 | 说明 |
| --- | --- |
| `dist/lib/colamd-renderer.js` | 浏览器 ESM，导出 `createColaMDEditor` 等公开 API，约 3.4 MB |
| `dist/lib/colamd.css` | 同一份主题与排版 CSS；KaTeX 的 60 个字体已内联为 data URL，约 1.5 MB |

这样定是因为下游（ColaMD-themes 的本机 HTTP 服务）只暴露这两个路径。构建配置里 `inlineDynamicImports` 把 `pele/lazy` 收进单文件，`assetsInlineLimit` 保证字体不落成需要另行服务的静态资源。

发布相关：

- `package.json` 的 `exports["./renderer"]` 指向 `dist/lib/colamd-renderer.js`；`files` 收录 `dist/lib`、`themes/contract.json`、`themes/*.css`、`resources/demo`、`resources/templates` 以及 `scripts/launch-cli.mjs` / `scripts/verify-themes-cli.mjs` / `scripts/theme-verify-core.mjs` / `scripts/offscreen-window.cjs`
- `bin` 里的 `colamd-verify-themes` 让外部主题仓库可以跑 `npx colamd-verify-themes themes/*.css`
- `bin` 里的 `colamd` 让 npm 包可以直接启动应用：`npx @bytechain.cn/colamd [文件]`。启动器优先用本机 Electron（`ELECTRON_BIN` 可指定），没有时通过 npx 临时安装 `devDependencies` 里的大版本（默认 npmmirror 镜像）；应用启动后 10 秒内异常退出会提示安全软件按进程名拦截的可能
- **`resources/demo` 与 `resources/templates` 必须留在 `files` 里**：非打包态下示例文档、速查表和可导入主题按包根解析（`dist/main/../../resources`），缺了这些目录，帮助菜单与「导入主题」会拿到空目录
- **发 npm 包时先跑 `npm run build && npm run build:lib`**：`npm run build` 只产出 main / preload / renderer，不会产出 `dist/lib`
- **发桌面安装包时不要先跑 `build:lib`**：`electron-builder.yml` 的 `files` 是 `dist/**/*`，会把约 5 MB 的库产物也装进 asar。桌面版只跑 `npm run build`；本地验证库时单独跑 `build:lib`
- `npm run verify:lib` 优先用本机 Chrome / Edge 的 headless 模式验收；找不到浏览器时才退回 Electron 离屏窗口

## Android APK

Android 版是 Capacitor 壳里的同一个渲染层（`src/renderer`），构建与桌面分开，由 `scripts/cap-android.mjs` 一条龙调度：`npm run build` → `cap sync android` → `gradlew assemble[Debug|Release]`。

- `npm run cap:build:android`：debug APK，留在 Gradle 输出目录（`android/app/build/outputs/apk/debug/app-debug.apk`）
- `npm run dist:android`（与 `cap:build:android:release` 等价）：release APK，产物归一到 `release/colamd-<版本>-android.apk`，与桌面安装包同处一个目录
- `npm run cap:sync`：只构建渲染层并同步进 `android/` 工程，不调 Gradle
- `npm run cap:open:android`：用 Android Studio 打开工程
- 发布 CI（`.github/workflows/release.yml` 的 `android` job）在 ubuntu 上跑同一条 `npm run dist:android`（JDK 21），APK 作为 Release 资产 `colamd-<版本>-android.apk` 一起发布；签名用的 `android/app/release.keystore` 随仓库提供

前提是本机有 Android SDK 和 `JAVA_HOME`（JDK 17+，推荐 21；没设会在脚本里直接报错退出）。`gradlew` 单独起 shell 调用：node 自身的路径常带空格，直接拼进命令会被截断。

## 不必要做的优化

这里曾经列了两条优化（`npmRebuild: false`、跳过扩展属性清理），前提是「打包要 6 到 8 分钟」。重新测量后本地打包是**十几秒级**，这个前提不成立，所以不做。先测量再优化，不要凭印象预防性地折腾构建配置。

## 参考

- 发版流程与资产核对清单：`PRINCIPLES.md` 第 9 节
- 2.7.x 系列的上游同步内容：`docs/social/v2.7.9.md`、`docs/social/v2.7.8.md`
- Extend 功能改动与验证记录：`docs/release-2.7.13.md`、`docs/release-2.7.13-rc.1.md`、`docs/release-2.7.10-rc.1.md`、`docs/release-2.7.8-rc.2.md`、`docs/release-2.7.8-rc.1.md`、`docs/release-2.8.3-fix1.md`、`docs/release-2.8.4.md`、`docs/release-2.8.5.md`、`docs/release-2.8.6.md`；v2.7.13-fix1（幻灯片导出与放映对齐）、v2.8.0（重写列表交互、块级 widget 整块导出）、v2.8.1（npm 包启动器）与 v2.8.2（合入上游表格就地编辑、列表续行与文件重命名，新增导出隐藏 HTML 注释、移植 #209 到主题令牌导出器，修好幻灯片导出分页标记错位并统一放映与导出的页顶安全区）见 `resources/demo/changelog.md` 对应段落，对外文案见 `docs/social/`
- Word 导出实现方案：`docs/word-export.md`
- CI 配置：`.github/workflows/release.yml`
- 打包配置：`electron-builder.yml`
