#!/usr/bin/env node
// 自动应用 patches/ 下的依赖补丁。
//
// 为什么不放在 postinstall：本包会发布到 npm，postinstall 在**使用者安装这个包时也会执行**，
// 而 patch-package、esbuild 都只在 devDependencies 里，使用者那里没有，安装会直接报错。
// prepare 只在本地 npm install / npm ci、npm pack、npm publish 时执行，使用者安装注册表包时不执行。
//
// 当前补丁解决的问题：360 等安全软件禁止 esbuild 子进程在系统临时目录读写（Access is denied），
// esbuild 处理大于 1MB 的 transform 输入时会退回「写临时文件」，打补丁后改走管道传输。
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ESBUILD_MAIN = join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js')
const PATCH_PACKAGE = join(ROOT, 'node_modules', 'patch-package', 'index.js')

// 只装运行时依赖（--omit=dev）或依赖还没装好时直接跳过，不阻塞安装。
if (!existsSync(ESBUILD_MAIN) || !existsSync(PATCH_PACKAGE)) process.exit(0)

// 已经打过补丁就不重复执行，避免每次 prepare 都重写 node_modules。
if (readFileSync(ESBUILD_MAIN, 'utf8').includes('禁用大文件写临时文件的回退逻辑')) process.exit(0)

const result = spawnSync(process.execPath, [PATCH_PACKAGE], { cwd: ROOT, stdio: 'inherit' })
if (result.status !== 0) {
  console.error('应用 patches/ 失败：请检查补丁与依赖版本是否匹配（package.json 的 overrides 锁定 esbuild 版本）。')
  process.exit(result.status ?? 1)
}
