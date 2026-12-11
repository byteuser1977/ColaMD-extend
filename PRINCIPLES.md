# ColaMD Principles

产品与工程判断标准，对所有维护者、贡献者与 Agent 生效。与原则冲突的方案会被拒绝，理由记入 [docs/feature-requests.md](docs/feature-requests.md)。

相关文档：[AGENTS.md](AGENTS.md) · [design.md](design.md) · [docs/feature-requests.md](docs/feature-requests.md)

## 1. 稳定性优先

- 修复优先于新功能，数据丢失类问题（撤销串文档、自动保存盖掉外部改动）优先级最高。
- 修复版不必等周节奏，可以尽快发；功能按周批次攒着发。

## 2. 用户数据不可丢

- 程序化内容替换（打开、新建、外部热更新、冲突后加载磁盘版本）不得进入撤销栈。
- 自动保存不得覆盖外部写入：检测到外部改动且本地有未保存内容时，先让用户选择。
- 任何会丢弃未保存内容的操作，必须先把待丢弃内容写入 `~/.colamd/recovered` 并告知路径；写入失败就不许丢弃。
- 切换文件必须重置编辑器状态，不残留上一篇的选区、搜索、滚动位置与撤销历史。

## 3. 先测量，再优化

性能问题先量化再动手，没有测量的优化只是猜测。

## 4. 不猜，也不夸大

- 功能描述与实际行为一致，做不到的明说做不到。
- 修复声明必须经过真机验证；改动没进 Release 就不算对用户生效。

## 5. 如非必要，勿增实体

界面只有标题栏、编辑器、文件列表。新增任何控件、依赖或子系统前，先回答：解决了什么明确问题？能否用已有控件完成？是否增加长期视觉噪音？默认答案是否。被拒方案见 [docs/feature-requests.md](docs/feature-requests.md) 的 Declined 区。

## 6. 决策留痕与规范先行

- 接受或拒绝的需求都记入 [docs/feature-requests.md](docs/feature-requests.md) 并写清理由，防止重复讨论。
- 新需求与 [design.md](design.md) 冲突时，先改规范再动代码；规范与实现不一致时以规范为准。
- 改 CI、依赖或打包配置时，结论与动作必须一起落地并在本地验证。

## 7. 机器查不出来的核对清单

静态不变量、四份类型检查、主题色契约与无头回归由 `npm run check:ci` 强制执行。以下几条只能靠真机或人工把关：

### 改动落地前

1. 提交前核对实际改动文件清单，不沿用旧命令里的固定列表；脚本批量重写文件后必须整份 `git diff` 核对，防静默夹带删除。
2. 涉及 UI 或交互的改动必须在真机真窗口里点一遍，深浅主题各过一遍。浏览器复现页验不出 Electron 运行时行为。
3. 排查控件不工作，先确认初始化、元素引用、事件绑定与 `disabled`，再怀疑运行时。
4. 用 `elementsFromPoint` 查层叠关系时，注意 `pointer-events: none` 的元素不参与命中测试，测前需临时改为 `auto`。
5. hover 才出现的控件验三件事：出现条件、从触发点移到控件的路径不闪断、指针在控件上可见可点（子元素需显式 `pointer-events: auto`）。
6. 多标签状态下验证任何写入时，除目标文件外，同时核对其他已打开文件的内容与 `mtime` 未变。
7. 改动导出、编辑器核心、滚动或列表交互后，先 `npm run build` 再跑 `package.json` 对应 `verify:*` 脚本。

### 发版

1. 用 `git log <上一个 tag>..main --oneline` 确认本版攒下的全部提交，不靠记忆。
2. 对齐四处：`package.json` 版本号、`resources/demo/changelog.md`（同时是 CI 自动提取的 Release Notes）、对应演示文件（⌘⇧D）、中英文 README 路线图。
3. 推送 tag 等三平台全绿，核对 Release 资产齐全：macOS 双架构 dmg/zip、Windows exe/免安装 zip、Linux AppImage/deb、blockmap 与 `latest*.yml`。
4. 核对上传完整性用 `latest*.yml` 里的 size 比对 Release 资产 size；公证看 macOS 日志里的两条 `notarization successful`，不必每次下载整包。
5. 发版后真机安装确认能启动且本版修复可见，补 `docs/social/` 对外文案。
6. 不重打 tag 掩盖问题；取消或重跑的构建收尾时说明原因。
7. 判断命令成败禁止直接走 `cmd | tail`（返回的是 `tail` 的退出码），必须 `set -o pipefail` 或显式检查退出码。

## 8. 对外表述

1. 先列出这一次要提交的文件清单，逐个确认。不要依赖脚本或命令里旧的清单：静默沿用会导致漏提文件
2. 本地跑五份类型检查（main / preload / renderer / web / lib）和构建
3. 涉及 UI 或交互的改动，必须在**真机真窗口**里点一遍。浏览器复现页只能验证 CSS 机制，验证不了 Electron 的运行时行为：v2.0.5 的「打开所在文件夹」按钮一度被判定为「标题栏拖拽区不派发 hover」，真因是按钮的渲染层接线被删、一直停在 `disabled`，而显隐规则是 `#titlebar:hover #reveal-file-btn:not(:disabled)`。现象一样，结论完全相反
4. 排查「某个控件不工作」时，先确认它有没有被正确初始化（元素引用、状态、事件绑定、`disabled`），再怀疑运行时或框架行为
5. 脚本批量重写文件后，必须与合并前的基线 `git diff` 一遍，确认没有夹带删除。v2.0.5 的按钮接线就是因为脚本重写 `main.ts` 时带回了旧快照而被静默删掉
6. 实现与 `design.md` 不一致时，先改规范再改代码
7. 验证「谁盖住谁」用 `elementsFromPoint`，但注意 `pointer-events: none` 的元素不参与命中测试：提示框默认就是 `none`，要先临时改成 `auto` 才能测到真实层叠关系。若只看返回结果就下结论，会把「层叠错了」误判成「没这个问题」，或者反过来
8. hover 才出现的控件，三件事都要验：出现条件（该出现时出现、不该出现时不出来）、移动路径（从触发点走到控件不能中途闪掉）、点击可达（指针在它上面时它必须是可见且可点的）。`pointer-events` 会继承，祖先设了 `none` 的子元素默认也收不到指针事件，控件自己标 `auto` 才可靠
9. 多文档（标签页）状态下，任何写入都要确认「只落在它自己的文件上」：验证时除了看目标文件，还要确认其他打开中的文件内容与 `mtime` 都没变。2026-09-13 的严重 bug 就是这样漏掉的：只验了标签栏本身的行为，没验保存是否串到了别的文件
10. 改动导出跑 `npm run verify:image-export`（真机、窗口离屏）：它让每一行带一个自编码的颜色，导出后按像素还原行号，丢行、重复行、被压扁的行都会被指出来。2026-09-21 定：图片导出从「调试器协议 + 分页拼接」改成一次抓图后，这个脚本是它的回归网
11. 改动编辑器核心跑 `npm run verify:markdown`：**用户没改过的字节不许变**，`save(open(x)) === x` 是 CI 断言。它把「打开一个 markdown 文件、不做任何修改、保存」逐字节比对一遍，表格分隔行被压缩、`*` 与 `$` 与 `_` 被加反斜杠这类看着不严重的问题都会被点名，退出码非零可以直接卡住 CI
    - 只允许 `scripts/verify-markdown.mjs` 的 `KNOWN_NORMALIZATIONS` 里登记过的差异（每条都要写清理由）。想往里加一条，先证明它对用户的文件无害，再改清单；默认是拒绝而不是放过
    - `--report` 只报告不判失败，用来看全景；确认某条差异该被接受，再收进清单
12. 动过主题变量、编辑器钩子或 `themes/contract.json` 跑 `npm run verify:theme-contract`；动过库入口或导出翻译跑 `npm run build:lib && npm run verify:lib`。后者的导出产物验收优先用本机 Chrome / Edge 的 headless 模式，找不到浏览器才退回 Electron

**发版**

1. 用 `git log` 确认 main 上已包含本版要发的全部提交，不要靠记忆
2. 版本号、`resources/demo/changelog.md`、README 路线图（中英同步）四处对齐。changelog 里本版那一段同时就是 Release 页面的正文（CI 直接取用；缺了段落会警告并退回 PR 列表，仍然发布）
3. 提交信息写清本版包含哪些修复
4. 打 tag 推送，等 CI 三平台全绿，再核对 Release 资产齐全：macOS 双架构各自的 dmg 与 zip、Windows 的 exe 与免安装 zip、Linux 的 AppImage 与 deb，以及 blockmap 和 latest*.yml
5. 核对不必下载整包（一个 dmg 上百 MB，只在需要怀疑上传损坏时才值）：`latest-mac.yml` / `latest.yml` 里声明的 size 与 Release 页资产的实际 size 逐一相等，就说明上传完整；公证看 macOS 构建日志里的 `notarization successful`，两个架构各一条。剩下真正只能靠下载得到的是 sha512 逐字节一致和挂载后的 Gatekeeper 结论，这两项按需再做
6. 发版后在真机安装核对：能启动，且本版声称修好的问题确实可见
7. 补 `docs/social/` 的对外文案

**本地验证打包**（细节与实测数据见 [docs/packaging.md](docs/packaging.md)）

1. 本地只打单架构 `--dir`，不打 universal、不打 dmg；压缩与合并是最贵的部分
2. 不在软链 `node_modules` 的 worktree 里打包：electron-builder 会解析不到生产依赖
3. 跳过签名用 `CSC_IDENTITY_AUTO_DISCOVERY=false`，本地包不要发给用户

**出问题时的纪律**

- 不要用反复重打 tag 掩盖问题，先定位根因
- 取消掉的构建、重打的 tag 必须在收尾时说明，不能让 Actions 里一堆 cancelled 没人看懂
- **判断成败不能走管道**：`cmd | tail` 返回的是 `tail` 的退出码，会掩盖失败。用 `set -o pipefail` 或显式检查退出码。同一天踩过两次：`git push | tail -1` 误报成功、`gh pr checkout | tail -2` 失败后照旧往下跑

## 10. 对外表述

- 文案不使用破折号（`—`）：列表项用冒号，正文用逗号、冒号或括号
- 定位讲用户价值（免费、优雅、简单、文件永远是最新的），不用「AI Agent 原生」自我定义；Agent 只作为实时同步的一个举例
- 官网首页功能卡片固定 9 张，主题区排在功能卡片之前；完整功能列表只写在 README
- 每个版本在 `resources/demo/changelog.md` 追加本版内容，演示目录是「可玩的 changelog」
