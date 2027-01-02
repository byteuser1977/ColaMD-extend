#!/usr/bin/env node
// Word 导出的验收：把产物解包，量 XML 结构。
//
// 为什么需要它：#202 报的三个毛病（字体写死 Menlo 导致 Windows 上代码块变符号乱码、
// 多行代码没有真换行、代码段落继承两端对齐把键值顶到两边）都是 **Windows 才能看见** 的，
// 在 mac 上导出一次看起来完全正常。所以判据只能落到 document.xml 上：
// 字体槽位里有平台等宽字体和中文回退、每行代码之间有一个 <w:br/>、代码段落显式左对齐。
//
// 用法: npm run verify:docx
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

// Windows 上 pathname 是 `/D:/...`，做不成 cwd 和路径，fileURLToPath 跨平台
const APP = fileURLToPath(new URL('..', import.meta.url))
// 工作目录放 node_modules/.cache：本机系统 TEMP 对 esbuild 子进程不可写（EACCES），
// verify-markdown 的产物一直落在这里且跨平台可用，保持同一约定。
const WORK = join(APP, 'node_modules', '.cache', 'colamd-verify', 'docx')
rmSync(WORK, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`✓ ${name}`)
  } else {
    failed += 1
    console.log(`✗ ${name} ${detail}`)
  }
}

// 主进程模块 import 了 electron（nativeImage）。这个脚本在纯 node 里跑，给一个桩：
// 桩能从 PNG 数据头读出真实宽高并原样返回字节，让图片缩放逻辑在纯 node 里可测。
const stub = join(WORK, 'electron-stub.cjs')
writeFileSync(stub, `
const makeImage = (buf, url) => {
  if (!buf || buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50) return { isEmpty: () => true }
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
  return {
    isEmpty: () => false,
    getSize: () => ({ width: w, height: h }),
    toPNG: () => buf,
    toDataURL: () => url || ('data:image/png;base64,' + buf.toString('base64')),
  }
}
module.exports = { nativeImage: {
  createFromDataURL: (url) => makeImage(Buffer.from(String(url).split(',')[1] || '', 'base64'), url),
  createFromPath: () => ({ isEmpty: () => true }),
  createFromBuffer: (buf) => makeImage(buf),
} }
`)
const bundle = join(WORK, 'docx-export.cjs')
// 用 esbuild 的 JS API 而不是 spawn npx：Windows 上没有 npx 这个可执行文件
// （只有 npx.cmd，不带 shell 的 spawn 找不到，一律 ENOENT），JS API 跨平台都能跑。
await build({
  entryPoints: [join(APP, 'src/main/docx-export.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  alias: { electron: stub },
  outfile: bundle,
  logLevel: 'error',
})

const CODE = ['{', '  "key": "值",', '', '  "nested": {', '    "a": 1', '  }', '}'].join('\n')
const fixture = [
  '# 导出验证',
  '',
  '正文里有 `行内代码` 和中文。',
  '',
  '```json',
  CODE,
  '```',
  '',
  '> 引用第一段',
  '>',
  '> 引用第二段',
  '',
].join('\n')

const require_ = createRequire(import.meta.url)
const { markdownToDocx, installedFontFamilies, normalizeFontFamily } = require_(bundle)

// docx 本质是 zip。macOS/Linux 自带 unzip；Windows 没有，借 PowerShell 的
// Expand-Archive 兜底（它只认 .zip 后缀，复制一份再解）。
function readDocxDocumentXml(docxPath) {
  try {
    return execFileSync('unzip', ['-p', docxPath, 'word/document.xml']).toString('utf8')
  } catch {}
  if (process.platform === 'win32') {
    const zipCopy = join(WORK, 'out.zip')
    const outDir = join(WORK, 'unzipped')
    copyFileSync(docxPath, zipCopy)
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zipCopy}' -DestinationPath '${outDir}' -Force`])
    return readFileSync(join(outDir, 'word', 'document.xml'), 'utf8')
  }
  throw new Error('no unzip available')
}

const docxPath = join(WORK, 'out.docx')
writeFileSync(docxPath, await markdownToDocx({ content: fixture, sourcePath: null }))

let xml = ''
try {
  xml = readDocxDocumentXml(docxPath)
} catch {
  console.log('✗ 解不开 docx（缺 unzip？）')
  process.exitCode = 1
  rmSync(WORK, { recursive: true, force: true })
  process.exit()
}

// 1. 字体：代码不能写死 macOS 字体，四个槽位里要有平台等宽字体 + 中文回退
const fontSlots = [...xml.matchAll(/<w:rFonts ([^/>]*)\/>/g)].map((m) => m[1])
const codeSlots = fontSlots.filter((slot) => /(Menlo|Consolas|DejaVu Sans Mono)/.test(slot))
check('代码字体不是写死的 Menlo', codeSlots.length > 0 && codeSlots.every((slot) => /w:eastAsia="/.test(slot)),
  `代码 run 的字体槽位=${JSON.stringify(codeSlots.slice(0, 2))}`)
check('代码字体按平台选（macOS 是 Menlo）', codeSlots.every((slot) => process.platform !== 'darwin' || /w:ascii="Menlo"/.test(slot)))

// 2. 换行：每行代码之间要有一个 <w:br/>，不能只有一个塞着 \n 的 <w:t>
// 引用块现在是独立段落（不再用 br 拼接），所以期望值就是 codeLines - 1。
const breaks = (xml.match(/<w:br\/>/g) ?? []).length
const codeLines = CODE.split('\n').length
check('代码块每行之间是 <w:br/>，不是自动折行', breaks === codeLines - 1,
  `<w:br/> ${breaks} 个，期望 ${codeLines - 1}`)
check('代码里没有塞进 <w:t> 的换行符', !/<w:t[^>]*>[^<]*\n[^<]*<\/w:t>/.test(xml))

// 3. 对齐与拼写检查：代码段落显式左对齐，变量名不带红波浪线
check('代码段落显式左对齐', /w:jc w:val="left"/.test(xml))
check('代码 run 关掉拼写检查', (xml.match(/<w:noProof\/>/g) ?? []).length >= codeLines)
check('代码里的空格保留（xml:space）', /<w:t xml:space="preserve">\s{2}&quot;key&quot;/.test(xml))

// 4. 内容不丢
check('中文注释保留', xml.includes('值'))
check('引用两段都在，且没有挤成一段', xml.includes('引用第一段') && xml.includes('引用第二段'))
check('标题保留', xml.includes('导出验证'))

// 5. 列表项以表格或代码开头时，后面的段落不能被提到它们前面
const listFixture = [
  '- | 表头甲 | 表头乙 |',
  '  |---|---|',
  '  | 格一 | 格二 |',
  '',
  '  表格后的段落',
  '- ```',
  '  代码行',
  '  ```',
  '',
  '  代码后的段落',
  '- 普通项文字',
  '',
].join('\n')
const listPath = join(WORK, 'list.docx')
writeFileSync(listPath, await markdownToDocx({ content: listFixture, sourcePath: null }))
const listXml = readDocxDocumentXml(listPath)
const at = (text) => listXml.indexOf(text)
check('列表项里表格在后续段落之前', at('表头甲') >= 0 && at('表头甲') < at('表格后的段落'), `表格 ${at('表头甲')} 段落 ${at('表格后的段落')}`)
check('列表项里代码在后续段落之前', at('代码行') >= 0 && at('代码行') < at('代码后的段落'), `代码 ${at('代码行')} 段落 ${at('代码后的段落')}`)
// 本地导出器的列表符号走 Word 原生编号（w:numPr），不是字面 `• ` 文本：
// 以段落开头的项，段落文字必须落在带编号属性的列表段落里，而不是符号后面另起一段。
const paragraphItem = listXml.match(/<w:p\b(?:(?!<\/w:p>).)*普通项文字(?:(?!<\/w:p>).)*<\/w:p>/s)
check('以段落开头的项仍和符号同一行', !!paragraphItem && paragraphItem[0].includes('w:numPr'),
  paragraphItem ? '普通项文字所在段落带编号属性' : '没找到普通项文字所在段落')

// 6. 表头：首行标为 Word 标题行（跨页重复）并加粗，数据行不加粗
const tablePath = join(WORK, 'table.docx')
writeFileSync(tablePath, await markdownToDocx({ content: '| 表头甲 | `代码头` | ![图标](x.png) |\n|---|---|---|\n| 格一 | 格二 | 格三 |\n', sourcePath: null }))
const tableXml = readDocxDocumentXml(tablePath)
const rows = tableXml.match(/<w:tr>(?:(?!<\/w:tr>).)*<\/w:tr>/gs) ?? []
const [headerRow = '', dataRow = ''] = rows
// 每段文字所在的 run 是否加粗：表头里普通字、行内代码、图片替代文字都要加粗。
const runOf = (row, text) => new RegExp(`<w:r>(?:(?!</w:r>).)*${text}(?:(?!</w:r>).)*</w:r>`, 's').exec(row)?.[0] ?? ''
check('表格导出两行', rows.length === 2 && dataRow.includes('格一'), String(rows.length))
check('表头行跨页重复', /<w:tblHeader\/>/.test(headerRow) && headerRow.includes('表头甲'), headerRow.slice(0, 200))
check('表头文字、代码、图片替代文字都加粗', ['表头甲', '代码头', '\\[图标\\]'].every(text => /<w:b\/>/.test(runOf(headerRow, text))), headerRow.slice(0, 400))
check('数据行不加粗也不重复', !/<w:b\/>/.test(dataRow) && !/<w:tblHeader\/>/.test(dataRow))
mkdirSync(WORK, { recursive: true })

// 7. 行距与页幅对齐：所有段落行距均为 AT_LEAST 绝对 twips，页幅与 PDF @page 一致
const docxRequire = createRequire(require_.resolve('docx'))
const JSZip = docxRequire('jszip')
async function readAllXml(docxFile) {
  const zip = await JSZip.loadAsync(readFileSync(docxFile))
  const files = {}
  for (const name of Object.keys(zip.files)) {
    if (/\.(xml|rels)$/.test(name)) files[name] = await zip.file(name).async('string')
  }
  return files
}
function xmlWellFormed(xml) {
  const clean = xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  const stack = []
  for (const m of clean.matchAll(/<(\/?)([A-Za-z0-9_:-]+)((?:\s+[A-Za-z0-9_:-]+="[^"]*")*)\s*(\/?)>/g)) {
    if (m[1] === '/') { if (stack.pop() !== m[2]) return false } else if (m[4] !== '/') stack.push(m[2])
  }
  return stack.length === 0
}
const allOutXml = await readAllXml(docxPath)
check('docx 包内所有 XML/rels 良构', Object.values(allOutXml).every(xmlWellFormed))
check('正文/引用行距为 16×1.75=28px=420 twips 且 AT_LEAST，无 AUTO 行距残留',
  xml.includes('w:line="420"') && !xml.includes('w:lineRule="auto"'), xml.match(/<w:spacing[^>]*>/g)?.slice(0, 4).join(' '))
check('代码行距 14px×1.6=22.4px=336 twips 且 AT_LEAST', xml.includes('w:line="336"') && xml.includes('w:lineRule="atLeast"'))
check('页面为 A4 且页边距与 PDF 15mm/20mm 一致', xml.includes('<w:pgSz w:w="11906" w:h="16838"')
  && /<w:pgMar(?=[^>]*w:top="850")(?=[^>]*w:left="1134")(?=[^>]*w:right="1134")/.test(xml), xml.match(/<w:pgSz[^>]*>|<w:pgMar[^>]*>/g)?.join(' '))
check('正文字体带中文 eastAsia 槽位', fontSlots.some((slot) => /w:ascii="Segoe UI"/.test(slot) && /w:eastAsia="Microsoft YaHei"/.test(slot)))
check('文档首块标题 spaceBefore=0', /<w:body>(<w:p>[\s\S]*?<\/w:p>)/.exec(xml)?.[1].includes('w:before="0"'))

// 8. 表格行距 AT_LEAST + 固定布局；图片缩放不超版心/格宽、徽章图嵌在链接内
import { deflateSync } from 'node:zlib'
const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c }
  return t
})()
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0 }
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
  const t = Buffer.from(type, 'ascii'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
  return Buffer.concat([len, t, data, crc])
}
function makePngDataURL(width, height) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  const row = Buffer.alloc(1 + width * 3, 0x7f)
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return `data:image/png;base64,${Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')}`
}
const widePng = makePngDataURL(2000, 1000)
const badgePng = makePngDataURL(80, 20)
const imgDocPath = join(WORK, 'images.docx')
writeFileSync(imgDocPath, await markdownToDocx({
  sourcePath: null,
  content: [
    `![大图](${widePng})`, '',
    `徽章 [![badge](${badgePng})](https://example.com/badge) 后缀文字`, '',
    `<img src="${widePng}" width="120" alt="指定宽图" />`, '',
    '| 图 | 文 |', '|---|---|', `| ![表格图](${widePng}) | 内容 |`, '',
  ].join('\n'),
}))
const imgAllXml = await readAllXml(imgDocPath)
const imgXml = imgAllXml['word/document.xml']
const imgRels = imgAllXml['word/_rels/document.xml.rels']
check('图片 docx XML 良构', Object.values(imgAllXml).every(xmlWellFormed))
check('表格使用固定布局、版心 DXA 宽度，单元格行距 AT_LEAST 无 AUTO',
  /<w:tblLayout(?=[^>]*w:type="fixed")/.test(imgXml) && /<w:tblW(?=[^>]*w:w="9638")/.test(imgXml)
    && !imgXml.includes('w:lineRule="auto"'))
const extents = [...imgXml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => ({ cx: Number(m[1]), cy: Number(m[2]) }))
const contentWidthEmu = 9638 * 635
const colWidthEmu = Math.floor(9638 / 2) * 635
check('4 张图片都嵌成真实 drawing', extents.length >= 4, `extents=${extents.length}`)
check('独立大图等比缩到版心宽度内', extents[0] && extents[0].cx > 0 && extents[0].cx <= contentWidthEmu && Math.abs(extents[0].cy / extents[0].cx - 0.5) < 0.01, JSON.stringify(extents[0]))
check('徽章图包在超链接内且不丢周边文字、不退化成占位文本',
  /<w:hyperlink [^>]*>[\s\S]*?<w:drawing>[\s\S]*?<\/w:drawing>[\s\S]*?<\/w:hyperlink>/.test(imgXml)
    && imgXml.includes('后缀文字') && !imgXml.includes('[badge]') && imgRels.includes('https://example.com/badge'))
check('HTML <img width="120"> 按指定宽度等比落版', extents.some((e) => Math.abs(e.cx - Math.round(120 * 9525)) < 10000 && Math.abs(e.cy / e.cx - 0.5) < 0.02))
check('表格内图片宽度不超过扣除内边距后的格宽', (extents[extents.length - 1]?.cx ?? Infinity) < colWidthEmu, JSON.stringify(extents[extents.length - 1]))

// 9. verify-tables 的表格内代码竖线/反引号链接与引用内表格契约（纯 node 跑同一份逻辑）
const S = '\\\\'
const pipesSource = '| A | B |\n|---|---|\n' + [0, 1, 2, 3].map((c) => `| \`a${S.repeat(c)}|b\` | end |`).join('\n') + '\n\n'
  + '> 引用前文\n>\n> - | A | B |\n>   |---|---|\n>   | [link](https://example.com/`a|b`) | END |\n>   | <span title="`c|d`">text</span> | html-end |\n>   | [引用标签][reference] | ref-end |\n>\n> 引用后文\n\n[reference]: https://example.com/reference\n'
const pipesPath = join(WORK, 'pipes.docx')
writeFileSync(pipesPath, await markdownToDocx({ content: pipesSource, sourcePath: null }))
const pipesAll = await readAllXml(pipesPath)
const pipesXml = pipesAll['word/document.xml']
const pipesRels = pipesAll['word/_rels/document.xml.rels']
const wordRows = [...pipesXml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((row) => [...row[0].matchAll(/<w:tc[ >]([\s\S]*?)<\/w:tc>/g)].map((cell) => [...cell[1].matchAll(/<w:t(?:\s[^>]*)?>(.*?)<\/w:t>/g)].map((t) => t[1]).join('')))
check('代码内竖线与反斜杠在 Word 表格里保持两列不失真',
  JSON.stringify(wordRows.slice(0, 5)) === JSON.stringify([['A', 'B'], ...[0, 1, 2, 3].map((c) => [`a${S.repeat(c)}|b`, 'end'])]), JSON.stringify(wordRows))
const pipesQuotePs = [...pipesXml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((m) => m[0]).filter((p) => /引用前文|引用后文/.test(p))
check('引用内表格按原顺序成行、链接地址不拆格、引用段带边框与斜体',
  JSON.stringify(wordRows.slice(5)) === JSON.stringify([['A', 'B'], ['link', 'END'], ['text', 'html-end'], ['引用标签', 'ref-end']])
    && pipesRels.includes('https://example.com/`a|b`')
    && pipesQuotePs.length === 2 && pipesQuotePs.every((p) => p.includes('<w:pBdr>') && /<w:i[\s/>]/.test(p)),
  JSON.stringify(wordRows.slice(5)))

// 10. 页面背景色与 computed 字体/字号/行高计算透传
const bgPath = join(WORK, 'bg.docx')
writeFileSync(bgPath, await markdownToDocx({
  content: '# 标题字号\n\n正文行距\n\n```\ncode\n```\n',
  sourcePath: null,
  style: {
    background: '1E1E2E',
    text: 'E6E1DC',
    bodySize: 15,
    lineHeight: 1.8,
    codeSizeScale: 0.875,
    codeLineHeightRatio: 1.7,
    headingScales: [2, 1.5, 1.25, 1, 1, 1],
    headingLineHeights: [1.25, 1.3, 1.4, 1.5, 1.5, 1.5],
    headingColors: ['FFAA33', '11AA22', '123456', '000000', '000000', '000000'],
  },
}))
const bgAll = await readAllXml(bgPath)
const bgXml = bgAll['word/document.xml']
const bgSettings = bgAll['word/settings.xml']
check('页面背景色与 displayBackgroundShape 写入 docx',
  bgXml.includes('<w:background w:color="1E1E2E"') && bgSettings.includes('<w:displayBackgroundShape/>'))
check('15px×1.8 正文行高换算 405 twips AT_LEAST', bgXml.includes('w:line="405"') && bgXml.includes('w:lineRule="atLeast"'))
check('代码字号按 codeSizeScale（13.125px→20 半磅）与行高 335 twips', /<w:sz w:val="20"\/>/.test(bgXml) && bgXml.includes('w:line="335"'))
check('标题字号 30px→45 半磅、行高 563 twips、自定义颜色生效',
  bgXml.includes('w:sz w:val="45"') && bgXml.includes('w:line="563"') && bgXml.includes('w:color w:val="FFAA33"'),
  (bgXml.match(/<w:spacing[^>]*>/g) ?? []).slice(0, 2).join(' '))
check('暗色背景下 XML 依然良构', Object.values(bgAll).every(xmlWellFormed))

// 11. 字体栈解析：引号内含逗号不拆碎、CJK 与拉丁槽分离、sc/tc 裸子串不误判、带引号 generic 保留
const fontCases = [
  { name: '含逗号引号字体名', stack: '"Foo, Bar", "Noto Sans SC", serif', ascii: 'Foo, Bar', eastAsia: 'Noto Sans SC' },
  { name: '中文排首位拉丁槽同样按栈序取首位', stack: '"LXGW WenKai", Georgia, serif', ascii: 'LXGW WenKai', eastAsia: 'LXGW WenKai' },
  { name: '裸 fangsong 通用关键字映射为 FangSong', stack: 'fangsong, "Inter", "Noto Serif SC", Georgia, serif', ascii: 'FangSong', eastAsia: 'FangSong' },
  { name: '筛掉未安装字体后标题落到微软雅黑', stack: '"Microsoft YaHei", sans-serif', ascii: 'Microsoft YaHei', eastAsia: 'Microsoft YaHei' },
  { name: '拉丁名含子串不误判 CJK', stack: '"Chakra Petch", "PinkScript", "PingFang SC", sans-serif', ascii: 'Chakra Petch', eastAsia: 'PingFang SC' },
  { name: '带引号 FangSong 写入中文槽', stack: '"Fangsong", serif', eastAsia: 'Fangsong' },
]
for (const [index, fc] of fontCases.entries()) {
  const fPath = join(WORK, `font-${index}.docx`)
  writeFileSync(fPath, await markdownToDocx({ content: '字体测试', sourcePath: null, style: { bodyFontStack: fc.stack } }))
  const fXml = (await readAllXml(fPath))['word/document.xml']
  const slot = fXml.match(/<w:rFonts [^/>]*\/>/)?.[0] ?? ''
  check(`字体栈解析：${fc.name}`,
    (!fc.ascii || slot.includes(`w:ascii="${fc.ascii}"`)) && slot.includes(`w:eastAsia="${fc.eastAsia}"`), slot)
}

// 11b. 带 TC/HK 区域后缀的字体：当前系统能找到就保留原名，找不到才映射到原生同语义字体
const tcCases = [
  { source: 'PingFang TC', stack: '"PingFang TC", "Noto Sans TC", sans-serif', win32: 'Microsoft YaHei', darwin: 'PingFang SC', linux: 'Noto Sans CJK SC' },
  { source: 'Songti TC', stack: '"Songti TC", serif', win32: 'SimSun', darwin: 'Songti SC', linux: 'Noto Serif CJK SC' },
  { source: 'Kaiti TC', stack: '"Kaiti TC", serif', win32: 'KaiTi', darwin: 'Kaiti SC', linux: 'AR PL UKai CN' },
  { source: 'STFangsong TC', stack: '"STFangsong TC", serif', win32: 'FangSong', darwin: 'STFangsong', linux: 'Noto Serif CJK SC' },
  { source: 'Heiti HK', stack: '"Heiti HK", sans-serif', win32: 'Microsoft YaHei', darwin: 'PingFang SC', linux: 'Noto Sans CJK SC' },
]
const realPlatform = process.platform
const hostInstalled = await installedFontFamilies()
for (const [index, tc] of tcCases.entries()) {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const tcPath = join(WORK, `font-tc-${index}-${platform}.docx`)
    const prevPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    try {
      writeFileSync(tcPath, await markdownToDocx({
        content: '**加粗** *斜体* 正文',
        sourcePath: null,
        style: { bodyFontStack: tc.stack, bodySize: 18 },
      }))
    } finally {
      Object.defineProperty(process, 'platform', { value: prevPlatform, configurable: true })
    }
    const tcXml = (await readAllXml(tcPath))['word/document.xml']
    const tcSlots = [...tcXml.matchAll(/<w:rFonts ([^/>]*)\/>/g)].map((m) => m[1])
    const kept = platform === realPlatform && hostInstalled?.has(tc.source.toLowerCase()) === true
    const expected = kept ? tc.source : tc[platform]
    const residue = tcSlots.filter((slot) => /(?:^|[\s"'])(?:TC|HK)(?=$|[\s"'])/i.test(slot))
    check(`TC 字体在 ${platform} ${kept ? '已安装保留原名' : `映射到 ${expected}`}`,
      tcSlots.length > 0
      && tcSlots.every((slot) => slot.includes(`w:ascii="${expected}"`) && slot.includes(`w:eastAsia="${expected}"`))
      && (kept || residue.length === 0),
      residue[0] ?? tcSlots[0])
    if (platform === 'win32' && index === 0) {
      const runs = [...tcXml.matchAll(/<w:r>[\s\S]*?<\/w:r>/g)].map((m) => m[0])
      const boldRun = runs.find((run) => run.includes('加粗')) ?? ''
      const italicRun = runs.find((run) => run.includes('斜体')) ?? ''
      check('TC 字体替换保留字号、加粗与斜体',
        boldRun.includes(`w:ascii="${expected}"`) && boldRun.includes('<w:b/>') && boldRun.includes('<w:sz w:val="27"/>')
        && italicRun.includes(`w:ascii="${expected}"`) && italicRun.includes('<w:i/>'),
        `${boldRun.slice(0, 220)} | ${italicRun.slice(0, 220)}`)
    }
  }
}
// 找到的字体不映射；未找到的才映射（用可控字体集合直接验证两条分支）
const foundKept = normalizeFontFamily('PingFang TC', false, new Set(['pingfang tc']))
const missingMapped = normalizeFontFamily('PingFang TC', false, new Set(['microsoft yahei']))
check('已安装的 TC 字体保留原名不映射', foundKept === 'PingFang TC', foundKept)
check('未安装的 TC 字体映射为当前系统原生字体',
  missingMapped !== 'PingFang TC' && !/(?:^|[\s"'])(?:TC|HK)(?=$|[\s"'])/i.test(missingMapped),
  missingMapped)

// 12. 分组件行距/字号/对齐/缩进与标题边框、字体槽
const compPath = join(WORK, 'components.docx')
writeFileSync(compPath, await markdownToDocx({
  content: '# 标题\n\n正文段落\n\n- 列表一\n\n> 引用文字\n\n| H | I |\n|---|---|\n| A | B |\n',
  sourcePath: null,
  style: {
    bodySize: 16,
    lineHeight: 1.75,
    paragraphGapPx: 8,
    textIndentPx: 32,
    listLineTwips: 360,
    listSizeScale: 0.875,
    quoteLineTwips: 390,
    quoteSizeScale: 0.875,
    quoteItalic: false,
    quoteColor: '334455',
    tableCellLineTwips: 345,
    tableCellSizeScale: 0.875,
    tableHeaderSizeScale: 1,
    headingAligns: ['center', 'left', 'left', 'left', 'left', 'left'],
    headingFontStacks: ['"Georgia", "Noto Serif SC", serif', ...Array(5).fill('"LXGW WenKai", Georgia, serif')],
    headingBorderBottoms: [{ style: 'single', size: 12, color: 'C44B2B' }, null, null, null, null, null],
    headingSpaceBeforePx: [18, 16, 14, 12, 12, 12],
    headingSpaceAfterPx: [6, 6, 5, 5, 5, 5],
  },
}))
const compXml = (await readAllXml(compPath))['word/document.xml']
const paraOf = (text) => compXml.match(new RegExp(`<w:p\\b(?:(?!</w:p>).)*${text}(?:(?!</w:p>).)*</w:p>`, 's'))?.[0] ?? ''
const compH = paraOf('标题')
const compP = paraOf('正文段落')
const compLi = paraOf('列表一')
const compQuote = paraOf('引用文字')
const tcOf = (text) => compXml.match(new RegExp(`<w:tc>(?:(?!</w:tc>).)*?<w:t[^>]*>${text}</w:t>(?:(?!</w:tc>).)*</w:tc>`, 's'))?.[0] ?? ''
const compTd = tcOf('A')
const compTh = tcOf('H')
check('标题居中带下边框与标题字体槽', compH.includes('w:val="center"') && compH.includes('w:color="C44B2B"')
  && compH.includes('w:ascii="Georgia"') && compH.includes('w:eastAsia="Noto Serif SC"'), compH.slice(0, 500))
check('正文首行缩进 32px=480 twips、段后 8px=120 twips、行高 420 AT_LEAST',
  compP.includes('w:firstLine="480"') && compP.includes('w:after="120"') && compP.includes('w:line="420"'), compP.slice(0, 400))
check('列表行距 360 twips、字号 14px→21 半磅',
  compLi.includes('w:line="360"') && compLi.includes('w:lineRule="atLeast"') && compLi.includes('<w:sz w:val="21"/>'), compLi.slice(0, 400))
check('引用行距 390 twips、字号 14px、非斜体、自定义颜色 334455',
  compQuote.includes('w:line="390"') && compQuote.includes('<w:sz w:val="21"/>') && !/<w:i\/>/.test(compQuote) && compQuote.includes('w:val="334455"'), compQuote.slice(0, 500))
check('表格数据格行距 345 twips、字号 14px（21 半磅），不套用正文 420',
  compTd.includes('w:line="345"') && compTd.includes('w:lineRule="atLeast"') && compTd.includes('<w:sz w:val="21"/>'), compTd.slice(0, 400))
check('表格表头字号独立取 tableHeaderSizeScale（16px→24 半磅）', compTh.includes('<w:sz w:val="24"/>'), compTh.slice(0, 400))

// 13. 表格按主题真实边框：无竖线时 insideV/left 为 none，表头独立底边框、内边距与垂直居中
const borderPath = join(WORK, 'borders.docx')
writeFileSync(borderPath, await markdownToDocx({
  content: '| 表头 | 第二列 |\n|---|---|\n| 甲 | 乙 |\n',
  sourcePath: null,
  style: {
    tableBorders: {
      top: { style: 'single', size: 12, color: '111111' },
      bottom: { style: 'single', size: 12, color: '111111' },
      left: { style: 'none', size: 0, color: 'D0D7DE' },
      right: { style: 'none', size: 0, color: 'D0D7DE' },
      insideHorizontal: { style: 'single', size: 6, color: '222222' },
      insideVertical: { style: 'none', size: 0, color: 'D0D7DE' },
    },
    tableHeaderBorderBottom: { style: 'double', size: 8, color: 'C44B2B' },
    tableCellMarginsTwips: { top: 100, bottom: 100, left: 160, right: 160 },
    tableHeaderMarginsTwips: { top: 140, bottom: 140, left: 160, right: 160 },
    tableVerticalAlign: 'center',
  },
}))
const borderAll = await readAllXml(borderPath)
const borderXml = borderAll['word/document.xml']
const tblBordersXml = borderXml.match(/<w:tblBorders>[\s\S]*?<\/w:tblBorders>/)?.[0] ?? ''
const headerTc = borderXml.match(/<w:tc>(?:(?!<\/w:tc>).)*?表头(?:(?!<\/w:tc>).)*<\/w:tc>/s)?.[0] ?? ''
check('无竖线主题不画 insideV 与外左竖线',
  tblBordersXml.includes('w:val="none"') && /<w:insideV [^>]*w:val="none"/.test(tblBordersXml) && /<w:left [^>]*w:val="none"/.test(tblBordersXml), tblBordersXml)
check('表头独立双线下边框、内边距 140 与垂直居中',
  headerTc.includes('w:val="double"') && headerTc.includes('w:color="C44B2B"') && /<w:top[^>]*w:w="140"/.test(headerTc) && headerTc.includes('<w:vAlign w:val="center"/>'), headerTc.slice(0, 600))
check('数据格内边距 100、所有产物 XML 良构',
  /<w:top[^>]*w:w="100"/.test(borderXml) && Object.values(borderAll).every(xmlWellFormed))

rmSync(WORK, { recursive: true, force: true })
console.log(`\n${passed} passed / ${failed} failed`)
if (failed > 0) process.exitCode = 1
