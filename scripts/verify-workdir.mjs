// 验收脚本的工作目录：**每个脚本固定一个路径，跑完自己擦掉**。
//
// 以前每次运行都新开 `colamd-verify-xxx-<时间戳>`，连跑几轮下来 Caches 里躺了十几个
// profile、两百多兆（2026-10-06 用户问「真的有必要开这么多 profile 吗」）。用户是在
// 自己机器上干活的，测试不该在任何地方留下残渣：同一个脚本复用同一个目录，开跑前先擦
// 干净（上一次被强杀留下的也在这一步清掉），退出时再擦一次。
//
// profile 不能所有脚本共用一份：localStorage 里存着主题、列宽这些偏好，串起来会让
// 「换个脚本跑就换了初始状态」的假红。所以是每个脚本一份，而不是全仓一份。
import { mkdirSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/**
 * electron 可执行文件的真实路径（require('electron') 在普通 Node 里返回二进制路径，
 * electron 包自己的 cli.js 就是这么找的）。以前 spawn('npx', ['electron', …]) 只在
 * macOS 成立：Windows 上没有 npx 这个可执行文件（只有 npx.cmd，不带 shell 的 spawn
 * 找不到），直接拿二进制路径跨平台都能跑。
 */
export const ELECTRON_BIN = require('electron')

/**
 * 仓库根目录（verify-workdir 在 scripts/ 下，.. 就是根）。以前各脚本自己
 * `new URL('..', import.meta.url).pathname`，Windows 上 pathname 是 `/D:/...`，
 * 带前导斜杠的路径做不成 cwd，spawn 一律报 ENOENT。fileURLToPath 跨平台。
 */
export const APP_ROOT = fileURLToPath(new URL('..', import.meta.url))

const ROOT = join(homedir(), 'Library', 'Caches', 'colamd-verify')

function wipe(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
    // 连根目录也一起收掉：跑完一轮，Caches 里一点痕迹都不该留下
    if (path !== ROOT) rmSync(ROOT, { recursive: false, force: true })
  } catch {
    // 删不掉不致命：下次开跑第一步还是擦它
  }
}

/**
 * 按标记（profile 路径）结束测试用的 Electron，先 SIGTERM 再 SIGKILL。
 *
 * 为什么要按路径杀而不是 `process.kill(-child.pid)`：脚本自己被强杀（timeout、
 * Ctrl-C、我手滑）时那个 finally 根本不会跑到，窗口虽然是离屏的，进程照样挂在
 * 机器上。2026-10-06 用户看见「还开着七个 app」，清出来 42 个进程，最早的是当天早上
 * 的探针。杀完再确认一次，所以这里连 SIGKILL 都要来一遍。
 */
export function stopVerifyApp(marker = ROOT) {
  if (process.platform === 'win32') {
    // Windows 没有 pkill。按命令行里的 profile 路径找 Electron，排除 PowerShell
    // 自己（它的命令行也带着这段路径），否则清理脚本会把自己杀掉。
    const escaped = marker.replaceAll("'", "''")
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${escaped}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore' },
    )
    return
  }
  for (const signal of ['-TERM', '-KILL']) {
    spawnSync('pkill', [signal, '-f', marker], { stdio: 'ignore' })
  }
}

export function verifyWorkdir(name) {
  const dir = join(ROOT, name)
  // 只擦自己名下这一格，别碰 Caches 里别人的东西
  if (!dir.startsWith(`${ROOT}${sep}`)) throw new Error(`工作目录必须落在 ${ROOT} 下：${dir}`)
  // 上一轮要是被强杀了，先把它的进程收掉，再擦目录：不然进程还占着文件
  stopVerifyApp(ROOT)
  wipe(dir)
  mkdirSync(dir, { recursive: true })
  process.on('exit', () => wipe(dir))
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      wipe(dir)
      process.exit(1)
    })
  }
  // 主 profile 叫 udd-main 而不是 udd：按标记杀进程是子串匹配，`udd` 会连
  // `udd-cheatsheet` 一起命中。verify:features 同时开两扇窗口，那样会误杀。
  return { dir, udd: join(dir, 'udd-main') }
}

/**
 * 等 Electron 把调试端口写进 profile。
 *
 * 调试监听器自己绑定端口 0，实际端口由 Chromium 落盘到 profile 里的
 * `DevToolsActivePort`（渲染进程）或 `InspectorPort`（主进程）。读已绑定的地址，
 * 不在两次 bind 中间抢固定端口。
 */
export async function waitForDebugPort(profile, child, kind = 'renderer') {
  const file = join(profile, kind === 'main' ? 'InspectorPort' : 'DevToolsActivePort')
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const portText = await readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    const port = Number(portText.split('\n', 1)[0])
    if (Number.isInteger(port) && port > 0 && port <= 65535) return port
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Electron 在调试端口就绪前退出：${child.exitCode ?? child.signalCode}`)
    }
    await pause(50)
  }
  throw new Error(`等不到 Electron 调试端口：${file}`)
}
