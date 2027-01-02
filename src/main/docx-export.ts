import { nativeImage, type NativeImage } from 'electron'
import { execFile } from 'child_process'
import { basename, dirname, extname, isAbsolute, resolve } from 'path'
import { fileURLToPath } from 'url'
import { promisify } from 'util'
// 表格格线由 Lezer 按编辑器规则判定（代码里的竖线、链接地址里的竖线不拆格），
// 再由 remark 解析每格原始行内内容（见 markdown-for-word.ts）。
import { parseMarkdownForWord, type MarkdownNode } from './markdown-for-word'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type IParagraphOptions,
  type IRunStylePropertiesOptions,
  type ISpacingProperties,
  type ParagraphChild,
} from 'docx'

type FontSlots = { ascii: string; hAnsi: string; eastAsia: string; cs: string }
interface ImageBox { width: number; height: number }

// 与 PDF 导出的 @page { margin: 15mm 20mm }、A4 纸完全一致（打印时 .cm-content 上/左/右内边距清零）。
const PAGE_WIDTH_TWIPS = 11906
const PAGE_HEIGHT_TWIPS = 16838
const PAGE_MARGIN_TWIPS = { top: 850, right: 1134, bottom: 850, left: 1134 }
const CONTENT_WIDTH_TWIPS = PAGE_WIDTH_TWIPS - PAGE_MARGIN_TWIPS.left - PAGE_MARGIN_TWIPS.right

export interface DocxBorderToken {
  style: 'single' | 'double' | 'dashed' | 'dotted' | 'none'
  size: number
  color: string
}

type DocxMargins = { top: number; bottom: number; left: number; right: number }

// 主题令牌。颜色一律不带 `#`；字体是 CSS 字体栈，落到 Word 前会挑一个具体字体名。
// 形状与 src/preload/index.ts 的 DocxStyle 保持一致。
export interface DocxStyle {
  text: string
  secondaryText: string
  link: string
  bodyFontStack: string
  monoFontStack: string
  bodySize: number
  lineHeight: number
  inlineCodeBackground: string
  codeBlockBackground: string
  codeBlockText: string
  highlightBackground: string
  blockquoteBorder: string
  blockquoteBackground: string | null
  border: string
  tableHeaderBackground: string
  /** 页面背景色（六位 hex），与 PDF 的 @page 背景一致。 */
  background?: string
  /** 六级标题相对正文的字号倍率（由渲染端 computed fontSize 算得）。 */
  headingScales?: number[]
  /** 六级标题行高倍率（computed lineHeight px / 标题字号 px）。 */
  headingLineHeights?: number[]
  headingColors?: string[]
  codeSizeScale?: number
  codeLineHeightRatio?: number
  inlineCodeSizeScale?: number
  strongColor?: string
  inlineCodeColor?: string
  paragraphGapPx?: number
  textIndentPx?: number
  listLineTwips?: number
  listSizeScale?: number
  quoteLineTwips?: number
  quoteSizeScale?: number
  quoteColor?: string
  quoteItalic?: boolean
  quoteFontStack?: string
  quoteBorderSize?: number
  quoteIndentTwips?: number
  headingFontStacks?: string[]
  headingAligns?: string[]
  headingBorderBottoms?: (DocxBorderToken | null)[]
  headingSpaceBeforePx?: number[]
  headingSpaceAfterPx?: number[]
  tableCellLineTwips?: number
  tableCellSizeScale?: number
  tableHeaderSizeScale?: number
  tableHeaderBorderBottom?: DocxBorderToken | null
  tableBorders?: {
    top: DocxBorderToken
    bottom: DocxBorderToken
    left: DocxBorderToken
    right: DocxBorderToken
    insideHorizontal: DocxBorderToken
    insideVertical: DocxBorderToken
  }
  tableCellMarginsTwips?: DocxMargins
  tableHeaderMarginsTwips?: DocxMargins
  tableVerticalAlign?: string
}

export interface DocxExportInput {
  content: string
  sourcePath: string | null
  // Diagrams the renderer drew for this export, keyed by the name the rewritten
  // Markdown points at (`![示意图](colamd-diagram-1.png)`). They arrive as PNG
  // data URLs because they exist only in memory.
  images?: Record<string, string>
  // 图片在 Word 里的目标尺寸（CSS 像素）。公式截图按这个尺寸落版，普通图片没有
  // 这条记录，沿用原来的 560×420 缩放。
  imageSizes?: unknown
  style?: unknown
}

// 没有拿到渲染进程的令牌时（例如脚本直接调用），仍然生成一份完整的浅色文档。
const DEFAULT_STYLE: DocxStyle = {
  text: '24292F',
  secondaryText: '656D76',
  link: '0969DA',
  bodyFontStack: 'Segoe UI, Helvetica, Arial, sans-serif',
  monoFontStack: 'Consolas, Menlo, monospace',
  bodySize: 16,
  lineHeight: 1.75,
  inlineCodeBackground: 'EFF1F3',
  codeBlockBackground: 'F6F8FA',
  codeBlockText: '24292F',
  highlightBackground: 'FFF3BF',
  blockquoteBorder: 'D0D7DE',
  blockquoteBackground: null,
  border: 'D0D7DE',
  tableHeaderBackground: 'F6F8FA',
}

// 未传 computed 标题字号时的回落倍率（正常导出由 readDocxStyle 提供编辑器实测倍率，与 PDF 标题一致）。
const HEADING_SCALE = [1.9, 1.55, 1.3, 1.12, 1, 1]

interface DocxContext {
  style: DocxStyle
  bodyFont: string
  monoFont: string
  bodyFontSlots: FontSlots
  monoFontSlots: FontSlots
  headingFontSlots: FontSlots[]
  quoteFontSlots: FontSlots
  bodySizeHalf: number
  paragraphLine: number
  listLine: number
  listSizeHalf: number
  quoteLine: number
  quoteSizeHalf: number
  tableCellLine: number
  tableCellSizeHalf: number
  tableHeaderSizeHalf: number
  codeSizeHalf: number
  /** 脚注标识 → Word 脚注 id，按正文首次引用的顺序编号。 */
  footnoteIds: Map<string, number>
  sourcePath: string | null
  images?: Record<string, string>
  imageSizes?: Record<string, { width: number; height: number }>
}

function hexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const raw = value.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(raw)) return raw.split('').map((digit) => digit + digit).join('').toUpperCase()
  if (/^[0-9a-f]{6}$/i.test(raw)) return raw.toUpperCase()
  if (/^[0-9a-f]{8}$/i.test(raw)) return raw.slice(0, 6).toUpperCase()
  return fallback
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function numberValue(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

function numberArray(value: unknown, length: number, min: number, max: number): number[] | undefined {
  if (!Array.isArray(value) || value.length < length) return undefined
  const items = value.slice(0, length).map((entry) => {
    const n = typeof entry === 'number' ? entry : NaN
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : NaN
  })
  return items.some(Number.isNaN) ? undefined : items
}

function colorArray(value: unknown, length: number): string[] | undefined {
  if (!Array.isArray(value) || value.length < length) return undefined
  const items = value.slice(0, length).map((entry) => hexColor(entry, ''))
  return items.some((entry) => !entry) ? undefined : items
}

function stringArray(value: unknown, length: number): string[] | undefined {
  if (!Array.isArray(value) || value.length < length) return undefined
  const items = value.slice(0, length).map((entry) => typeof entry === 'string' ? entry.trim() : '')
  return items.some((entry) => !entry) ? undefined : items
}

function optionalNumber(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined
}

function borderTokenOf(value: unknown): DocxBorderToken | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const style = raw.style
  if (style !== 'single' && style !== 'double' && style !== 'dashed' && style !== 'dotted' && style !== 'none') return undefined
  const size = optionalNumber(raw.size, 0, 96)
  if (size === undefined) return undefined
  return { style, size: Math.round(size), color: hexColor(raw.color, 'D0D7DE') }
}

function borderTokenOrNullArray(value: unknown, length: number): (DocxBorderToken | null)[] | undefined {
  if (!Array.isArray(value) || value.length < length) return undefined
  const items = value.slice(0, length).map((entry): DocxBorderToken | null | undefined => {
    if (entry === null) return null
    return borderTokenOf(entry)
  })
  return items.some((entry) => entry === undefined) ? undefined : (items as (DocxBorderToken | null)[])
}

function marginsOf(value: unknown): DocxMargins | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const top = optionalNumber(raw.top, 0, 2000)
  const bottom = optionalNumber(raw.bottom, 0, 2000)
  const left = optionalNumber(raw.left, 0, 2000)
  const right = optionalNumber(raw.right, 0, 2000)
  if (top === undefined || bottom === undefined || left === undefined || right === undefined) return undefined
  return { top: Math.round(top), bottom: Math.round(bottom), left: Math.round(left), right: Math.round(right) }
}

function tableBordersOf(value: unknown): DocxStyle['tableBorders'] {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const top = borderTokenOf(raw.top)
  const bottom = borderTokenOf(raw.bottom)
  const left = borderTokenOf(raw.left)
  const right = borderTokenOf(raw.right)
  const insideHorizontal = borderTokenOf(raw.insideHorizontal)
  const insideVertical = borderTokenOf(raw.insideVertical)
  if (!top || !bottom || !left || !right || !insideHorizontal || !insideVertical) return undefined
  return { top, bottom, left, right, insideHorizontal, insideVertical }
}

/**
 * 文件开头的属性区（YAML frontmatter）到哪结束。
 *
 * 规则与编辑器里的 `frontmatterRange`（src/renderer/editor/math-scan.ts）保持一致：
 * 只有开头 `---`、闭合 `---`/`...` 之间真的有一行 `key:` 时才算属性区；否则开头那行
 * 更可能是分隔线，不能被吃掉。两边要一起改。
 */
const FRONTMATTER_MAPPING = /^[ \t]*(?:[\p{L}\p{N}_][\p{L}\p{N}_.-]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')[ \t]*:([ \t]|$)/mu

function frontmatterEnd(text: string): number {
  if (!text.startsWith('---')) return 0
  const firstLineEnd = text.indexOf('\n')
  if (firstLineEnd === -1) return 0
  if (text.slice(0, firstLineEnd).trim() !== '---') return 0

  const rest = text.slice(firstLineEnd + 1)
  const close = /^(?:---|\.\.\.)[ \t]*$/m.exec(rest)
  if (!close) return 0
  const body = rest.slice(0, close.index)
  if (!FRONTMATTER_MAPPING.test(body)) return 0
  return firstLineEnd + 1 + close.index + close[0].length
}

function normalizeImageSizes(raw: unknown): Record<string, { width: number; height: number }> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const sizes: Record<string, { width: number; height: number }> = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const width = (value as { width?: unknown }).width
    const height = (value as { height?: unknown }).height
    if (
      typeof width === 'number' && Number.isFinite(width) && width > 0
      && typeof height === 'number' && Number.isFinite(height) && height > 0
    ) {
      sizes[name] = { width: Math.min(4000, width), height: Math.min(4000, height) }
    }
  }
  return Object.keys(sizes).length > 0 ? sizes : undefined
}

function normalizeStyle(raw: unknown): DocxStyle {
  const source = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const blockquoteBackground = typeof source.blockquoteBackground === 'string'
    ? hexColor(source.blockquoteBackground, '')
    : ''

  return {
    text: hexColor(source.text, DEFAULT_STYLE.text),
    secondaryText: hexColor(source.secondaryText, DEFAULT_STYLE.secondaryText),
    link: hexColor(source.link, DEFAULT_STYLE.link),
    bodyFontStack: stringValue(source.bodyFontStack, DEFAULT_STYLE.bodyFontStack),
    monoFontStack: stringValue(source.monoFontStack, DEFAULT_STYLE.monoFontStack),
    bodySize: numberValue(source.bodySize, DEFAULT_STYLE.bodySize, 8, 72),
    lineHeight: numberValue(source.lineHeight, DEFAULT_STYLE.lineHeight, 1, 3),
    inlineCodeBackground: hexColor(source.inlineCodeBackground, DEFAULT_STYLE.inlineCodeBackground),
    codeBlockBackground: hexColor(source.codeBlockBackground, DEFAULT_STYLE.codeBlockBackground),
    codeBlockText: hexColor(source.codeBlockText, DEFAULT_STYLE.codeBlockText),
    highlightBackground: hexColor(source.highlightBackground, DEFAULT_STYLE.highlightBackground),
    blockquoteBorder: hexColor(source.blockquoteBorder, DEFAULT_STYLE.blockquoteBorder),
    blockquoteBackground: blockquoteBackground !== '' ? blockquoteBackground : null,
    border: hexColor(source.border, DEFAULT_STYLE.border),
    tableHeaderBackground: hexColor(source.tableHeaderBackground, DEFAULT_STYLE.tableHeaderBackground),
    background: hexColor(source.background, 'FFFFFF'),
    headingScales: numberArray(source.headingScales, 6, 0.5, 4),
    headingLineHeights: numberArray(source.headingLineHeights, 6, 0.8, 3.5),
    headingColors: colorArray(source.headingColors, 6),
    codeSizeScale: numberValue(source.codeSizeScale, 0.875, 0.4, 2),
    codeLineHeightRatio: numberValue(source.codeLineHeightRatio, 1.6, 1, 3),
    inlineCodeSizeScale: numberValue(source.inlineCodeSizeScale, 0.875, 0.4, 2),
    strongColor: typeof source.strongColor === 'string' && source.strongColor.trim() ? hexColor(source.strongColor, '') || undefined : undefined,
    inlineCodeColor: typeof source.inlineCodeColor === 'string' && source.inlineCodeColor.trim() ? hexColor(source.inlineCodeColor, '') || undefined : undefined,
    paragraphGapPx: optionalNumber(source.paragraphGapPx, 0, 200),
    textIndentPx: optionalNumber(source.textIndentPx, 0, 300),
    listLineTwips: optionalNumber(source.listLineTwips, 20, 2000),
    listSizeScale: optionalNumber(source.listSizeScale, 0.4, 3),
    quoteLineTwips: optionalNumber(source.quoteLineTwips, 20, 2000),
    quoteSizeScale: optionalNumber(source.quoteSizeScale, 0.4, 3),
    quoteColor: typeof source.quoteColor === 'string' && source.quoteColor.trim() ? hexColor(source.quoteColor, '') || undefined : undefined,
    quoteItalic: typeof source.quoteItalic === 'boolean' ? source.quoteItalic : undefined,
    quoteFontStack: typeof source.quoteFontStack === 'string' && source.quoteFontStack.trim() ? source.quoteFontStack.trim() : undefined,
    quoteBorderSize: optionalNumber(source.quoteBorderSize, 2, 96),
    quoteIndentTwips: optionalNumber(source.quoteIndentTwips, 0, 2000),
    headingFontStacks: stringArray(source.headingFontStacks, 6),
    headingAligns: stringArray(source.headingAligns, 6),
    headingBorderBottoms: borderTokenOrNullArray(source.headingBorderBottoms, 6),
    headingSpaceBeforePx: headingSpaceArray(source.headingSpaceBeforePx, 6),
    headingSpaceAfterPx: headingSpaceArray(source.headingSpaceAfterPx, 6),
    tableCellLineTwips: optionalNumber(source.tableCellLineTwips, 20, 2000),
    tableCellSizeScale: optionalNumber(source.tableCellSizeScale, 0.4, 3),
    tableHeaderSizeScale: optionalNumber(source.tableHeaderSizeScale, 0.4, 3),
    tableHeaderBorderBottom: source.tableHeaderBorderBottom === null ? null : borderTokenOf(source.tableHeaderBorderBottom),
    tableBorders: tableBordersOf(source.tableBorders),
    tableCellMarginsTwips: marginsOf(source.tableCellMarginsTwips),
    tableHeaderMarginsTwips: marginsOf(source.tableHeaderMarginsTwips),
    tableVerticalAlign: source.tableVerticalAlign === 'center' || source.tableVerticalAlign === 'bottom' || source.tableVerticalAlign === 'top'
      ? source.tableVerticalAlign
      : undefined,
  }
}

function headingSpaceArray(value: unknown, length: number): number[] | undefined {
  if (!Array.isArray(value) || value.length < length) return undefined
  const items = value.slice(0, length).map((entry) => optionalNumber(entry, 0, 300))
  return items.some((entry) => entry === undefined) ? undefined : (items as number[])
}

/**
 * 从 CSS 字体栈里挑一个 Word 认得的字体名。
 *
 * Word 只接受一个字体名，而主题给的是整条回退栈（雅致甚至是 LXGW WenKai）。
 * 先按平台偏好挑，挑不到再用第一个具体字体族；`serif`/`sans-serif` 这类通用名
 * 不能直接交给 Word。
 */
function splitFontStack(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: string | null = null
  let depth = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    if (quote) {
      current += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')' && depth > 0) depth -= 1
    if (ch === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  parts.push(current)
  return parts
}

const GENERIC_FONT_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'system-ui', 'ui-sans-serif', 'ui-serif',
  'ui-monospace', 'ui-rounded', 'cursive', 'fantasy', 'emoji', 'math', 'fangsong',
])

// 区域后缀按整词匹配（SC/TC/JP/KR/GB 等），避免把拉丁字体名里的 sc/tc 子串误判成中文字体。
const CJK_FONT_RE =
  /(?:\b(?:sc|tc|hk|jp|kr|cjk|gb)\b|simsun|nsimsun|simhei|simkai|fangsong|kaiti|yahei|dengxian|jhenghei|mingliu|pmingliu|youyuan|stkaiti|stsong|stheiti|stxihei|stfangsong|songti|heiti|pingfang|hiragino|yuanti|weibei|wawati|lantinghei|hannotate|hanzipen|xingkai|baoli|libian|source[- ]han|noto (?:sans|serif) (?:sc|tc|hk|jp|kr|cjk)|noto sans mono cjk|lxgw|wenkai|yozai|sarasa|klee|fandol|wenquanyi|alimama|fangyuan|zcool|harmonyos|mi sans|oppo ?sans|vivo ?sans|smiley sans|meiryo|yu gothic|ms gothic|malgun|batang|gulim|dotum|宋|黑|楷|仿宋|雅黑|等线|华文|方正|思源|站酷)/i

function concreteFamilies(stack: string): string[] {
  const families: string[] = []
  for (const raw of splitFontStack(stack)) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const quoted = (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))
    const family = (quoted ? trimmed.slice(1, -1) : trimmed).trim()
    if (!family) continue
    const lower = family.toLowerCase()
    if (lower.startsWith('-') || lower.startsWith('ui-') || lower === 'blinkmacsystemfont') continue
    // Chrome 会把 "Fangsong" 序列化成不带引号的通用关键字 fangsong；它本质就是仿宋。
    if (!quoted && lower === 'fangsong') {
      families.push('FangSong')
      continue
    }
    // 只有未加引号的 generic 关键字才跳过：带引号的 "Fangsong" 是 Windows 字体名。
    if (!quoted && GENERIC_FONT_FAMILIES.has(lower)) continue
    families.push(family)
  }
  return families
}

type HostPlatform = 'win32' | 'darwin' | 'linux'
type NativeFontKey = 'sans' | 'serif' | 'mono' | 'cjkSans' | 'cjkSerif' | 'cjkKai' | 'cjkFangsong'

function hostPlatform(): HostPlatform {
  if (process.platform === 'win32') return 'win32'
  if (process.platform === 'darwin') return 'darwin'
  return 'linux'
}

// 各系统原生字体：同一语义（无衬线/衬线/等宽、中文黑/宋/楷/仿宋）在各平台的标准替代。
const NATIVE_FONTS: Record<HostPlatform, Record<NativeFontKey, string>> = {
  win32: {
    sans: 'Segoe UI',
    serif: 'Times New Roman',
    mono: 'Consolas',
    cjkSans: 'Microsoft YaHei',
    cjkSerif: 'SimSun',
    cjkKai: 'KaiTi',
    cjkFangsong: 'FangSong',
  },
  darwin: {
    sans: 'Helvetica Neue',
    serif: 'Georgia',
    mono: 'Menlo',
    cjkSans: 'PingFang SC',
    cjkSerif: 'Songti SC',
    cjkKai: 'Kaiti SC',
    cjkFangsong: 'STFangsong',
  },
  linux: {
    sans: 'Noto Sans',
    serif: 'Noto Serif',
    mono: 'DejaVu Sans Mono',
    cjkSans: 'Noto Sans CJK SC',
    cjkSerif: 'Noto Serif CJK SC',
    cjkKai: 'AR PL UKai CN',
    cjkFangsong: 'Noto Serif CJK SC',
  },
}

function nativeFont(key: NativeFontKey): string {
  return NATIVE_FONTS[hostPlatform()][key]
}

const execFileAsync = promisify(execFile)
type InstalledFontSet = Set<string> | null
const installedFontCache = new Map<HostPlatform, Promise<InstalledFontSet>>()

function fontLookupKey(name: string): string {
  return name.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').toLowerCase()
}

/** 列出当前系统已安装的字体族名（含本地化名）；查询失败返回空数组，由调用方按「未找到」处理。 */
async function listInstalledFontNames(platform: HostPlatform): Promise<string[]> {
  if (platform === 'win32') {
    const names: string[] = []
    for (const key of [
      'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
      'HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
    ]) {
      try {
        const { stdout } = await execFileAsync('reg', ['query', key], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 10000 })
        for (const line of String(stdout).split(/\r?\n/)) {
          const idx = line.indexOf('REG_SZ')
          if (idx < 0) continue
          const raw = line.slice(0, idx).trim()
          if (!raw) continue
          const cleaned = raw.replace(/\s*\((?:TrueType|OpenType|All res|Vector|Raster|Bitmap)\)\s*$/i, '')
          for (const part of cleaned.split(/\s+&\s+/)) {
            const name = part.trim()
            if (name) names.push(name)
          }
        }
      } catch { /* 某个注册表分支不存在时忽略 */ }
    }
    return names
  }
  if (platform === 'darwin') {
    const script = [
      'ObjC.import("AppKit")',
      'const fm = $.NSFontManager.sharedFontManager',
      'const out = []',
      'for (const f of fm.availableFontFamilies.js) {',
      '  out.push(String(f))',
      '  try { const loc = fm.localizedNameForFamilyFace($(f), $()); const s = loc && loc.js ? String(loc.js) : ""; if (s) out.push(s) } catch (e) {}',
      '}',
      'out.join("\\n")',
    ].join('; ')
    try {
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], { maxBuffer: 8 * 1024 * 1024, timeout: 15000 })
      return String(stdout).split(/\r?\n/)
    } catch {
      return []
    }
  }
  try {
    const { stdout } = await execFileAsync('fc-list', ['--format=%{family}\\n'], { maxBuffer: 8 * 1024 * 1024, timeout: 10000 })
    const names: string[] = []
    for (const line of String(stdout).split(/\r?\n/)) {
      for (const part of line.split(',')) {
        const name = part.trim()
        if (name) names.push(name)
      }
    }
    return names
  } catch {
    return []
  }
}

function installedFontsFor(platform: HostPlatform): Promise<InstalledFontSet> {
  const cached = installedFontCache.get(platform)
  if (cached) return cached
  const promise = (async () => {
    const names = await listInstalledFontNames(platform)
    const set = new Set<string>()
    for (const name of names) {
      const key = fontLookupKey(name)
      if (key) set.add(key)
    }
    return set.size > 0 ? set : null
  })()
  installedFontCache.set(platform, promise)
  return promise
}

/** 供验收脚本查询当前系统已安装字体；生产路径同样复用这份结果。 */
export async function installedFontFamilies(): Promise<Set<string> | null> {
  return installedFontsFor(hostPlatform())
}

// 区域后缀按整词匹配（TC/HK），避免把拉丁字体名里的 sc/tc 子串（如 Chakra Petch）误判。
const TRADITIONAL_REGION_RE = /(?:^|[\s,;/_-])(?:TC|HK)(?=$|[\s,;/_-])/i

function nativeFontKeyFor(name: string, mono: boolean): NativeFontKey {
  if (mono) return 'mono'
  const lower = name.toLowerCase()
  if (/(fangsong|仿宋)/i.test(lower)) return 'cjkFangsong'
  if (/(kaiti|stkaiti|simkai|ukai|wenkai|yozai|楷)/i.test(lower)) return 'cjkKai'
  if (/(songti|stsong|simsun|nsimsun|mingliu|pmingliu|source han serif|noto serif|思源宋|宋)/i.test(lower)) return 'cjkSerif'
  if (/(pingfang|heiti|stheiti|stxihei|hiragino|yahei|jhenghei|simhei|dengxian|yuanti|source han sans|noto sans|思源黑|雅黑|黑体|等线)/i.test(lower)) return 'cjkSans'
  if (/(mono|courier|consolas|menlo|monaco|cascadia|code)/i.test(lower)) return 'mono'
  if (/(georgia|times|garamond|cambria|palatino|serif)/i.test(lower)) return 'serif'
  if (/(sans|helvetica|arial|segoe|inter|roboto)/i.test(lower)) return 'sans'
  return 'cjkSans'
}

/**
 * Word 会把 rFonts 里的字体名原样交给打开文档的系统查找。带 TC/HK 区域后缀的
 * 繁体区域字体（PingFang TC、Songti TC、Noto Sans TC 等）若在当前系统找不到，
 * 直接写进 docx 后 Word 只能回退到默认字体，出现缺字或中西文错位。这里只在
 * 当前系统确实没有该字体时才按原生字体表换成同语义字体（黑→黑、宋→宋、楷→楷、
 * 仿宋→仿宋）；能找到的字体保持原名。只替换字体名，字号、字重、斜体等 run 属性
 * 保持不动。其他字体名原样保留。
 */
export function normalizeFontFamily(name: string, mono: boolean, installed: InstalledFontSet): string {
  if (!TRADITIONAL_REGION_RE.test(name)) return name
  if (installed && installed.has(fontLookupKey(name))) return name
  return nativeFont(nativeFontKeyFor(name, mono))
}

function fontName(stack: string, mono: boolean, installed: InstalledFontSet): string {
  // 栈里已是渲染端筛过的可用字体（或调用方直接传入的字体栈）：严格按栈序取第一个，
  // 与 CSS font-family 回退顺序一致，不拿平台偏好越过前面的字族。
  const families = concreteFamilies(stack)
  if (families[0]) return normalizeFontFamily(families[0], mono, installed)
  return nativeFont(mono ? 'mono' : 'sans')
}

/** 字体槽位：ascii/hAnsi/cs 用西文/等宽字体，eastAsia 单独给中文字体，避免中文落进西文字体槽。 */
function fontSlotsOf(stack: string, ascii: string, installed: InstalledFontSet): FontSlots {
  const families = concreteFamilies(stack)
  const cjkHit = families.find((family) => CJK_FONT_RE.test(family))
  const eastAsia = cjkHit ? normalizeFontFamily(cjkHit, false, installed) : nativeFont('cjkSans')
  return { ascii, hAnsi: ascii, eastAsia, cs: ascii }
}

function toDocxBorder(token: DocxBorderToken): { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; color: string } {
  if (token.style === 'none' || token.size <= 0) return { style: BorderStyle.NONE, size: 0, color: 'auto' }
  const style = token.style === 'double'
    ? BorderStyle.DOUBLE
    : token.style === 'dashed'
      ? BorderStyle.DASHED
      : token.style === 'dotted'
        ? BorderStyle.DOTTED
        : BorderStyle.SINGLE
  return { style, size: token.size, color: token.color }
}

function verticalAlignOf(value: string | undefined) {
  if (value === 'center') return VerticalAlign.CENTER
  if (value === 'bottom') return VerticalAlign.BOTTOM
  return VerticalAlign.TOP
}

function pageImageBox(): ImageBox {
  const printableHeightPx = (PAGE_HEIGHT_TWIPS - PAGE_MARGIN_TWIPS.top - PAGE_MARGIN_TWIPS.bottom) / 15
  return {
    width: Math.max(32, Math.floor(CONTENT_WIDTH_TWIPS / 15) - 4),
    height: Math.max(80, Math.floor(printableHeightPx * 0.75)),
  }
}

/** px → Word 的半磅值。 */
function halfPoints(px: number): number {
  return Math.max(2, Math.round(px * 1.5))
}

/** em 距离 → twips（1px = 15 twips）。 */
function emTwips(px: number, em: number): number {
  return Math.round(px * em * 15)
}

function headingForDepth(depth: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  const headings = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ]
  return headings[Math.max(0, Math.min(5, depth - 1))] as (typeof HeadingLevel)[keyof typeof HeadingLevel]
}

function textContent(node: MarkdownNode): string {
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') return node.value ?? ''
  if (node.type === 'break') return '\n'
  return node.children?.map(textContent).join('') ?? ''
}

/**
 * `==高亮==` 在编辑器里是 `<mark>`，但 remark 不认识它。文本节点里把它拆成
 * 带底纹的 run，否则导出会留下两个等号。文本里的换行拆成 `<w:br/>`，避免 `\r\n`
 * 原样写进 `<w:t>` 被 Word 吞掉。
 */
function textRuns(text: string, context: DocxContext, style: IRunStylePropertiesOptions): ParagraphChild[] {
  const lines = text.split(/\r\n|\r|\n/)
  const runs: ParagraphChild[] = []
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    if (lineIndex > 0) runs.push(new TextRun({ break: 1, ...style }))
    const segment = lines[lineIndex]!
    if (!segment) continue
    if (!segment.includes('==')) {
      runs.push(new TextRun({ text: segment, ...style }))
      continue
    }
    const pattern = /==([^=\n]+)==/g
    let cursor = 0
    for (const match of segment.matchAll(pattern)) {
      const index = match.index ?? 0
      if (index > cursor) runs.push(new TextRun({ text: segment.slice(cursor, index), ...style }))
      runs.push(new TextRun({
        text: match[1] ?? '',
        ...style,
        shading: { fill: context.style.highlightBackground },
      }))
      cursor = index + match[0].length
    }
    if (cursor === 0) runs.push(new TextRun({ text: segment, ...style }))
    if (cursor < segment.length) runs.push(new TextRun({ text: segment.slice(cursor), ...style }))
  }
  return runs
}

function htmlAttr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined
}

function cssLengthPx(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(raw)
  if (!m) return undefined
  const value = Number(m[1])
  return value > 0 ? value : undefined
}

interface HtmlImageInfo {
  url: string
  alt: string
  width?: number
  height?: number
}

function parseHtmlImages(html: string): HtmlImageInfo[] {
  const images: HtmlImageInfo[] = []
  for (const tagMatch of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = tagMatch[0]
    const url = htmlAttr(tag, 'src')
    if (!url) continue
    const style = htmlAttr(tag, 'style') ?? ''
    const styleWidth = /(?:^|;)\s*width\s*:\s*([^;]+)/i.exec(style)?.[1]
    const styleHeight = /(?:^|;)\s*height\s*:\s*([^;]+)/i.exec(style)?.[1]
    images.push({
      url,
      alt: htmlAttr(tag, 'alt') ?? '',
      width: cssLengthPx(htmlAttr(tag, 'width')) ?? cssLengthPx(styleWidth),
      height: cssLengthPx(htmlAttr(tag, 'height')) ?? cssLengthPx(styleHeight),
    })
  }
  return images
}

function htmlTargetSize(image: NativeImage, info: { width?: number; height?: number }): ImageBox | undefined {
  if (!info.width && !info.height) return undefined
  const natural = image.getSize()
  if (info.width && info.height) return { width: info.width, height: info.height }
  if (info.width) return { width: info.width, height: info.width * (natural.height / Math.max(1, natural.width)) }
  const height = info.height!
  return { width: height * (natural.width / Math.max(1, natural.height)), height }
}

function inlineImageRun(
  node: { url?: string; alt?: string },
  context: DocxContext,
  style: IRunStylePropertiesOptions,
  imageBox: ImageBox,
  explicitTarget?: ImageBox,
): ParagraphChild {
  const loaded = loadImage(node as MarkdownNode, context)
  if (loaded) {
    return new ImageRun({
      type: 'png',
      data: loaded.image.toPNG(),
      transformation: imageSize(loaded.image, explicitTarget ?? loaded.target, imageBox),
      altText: node.alt ? { name: node.alt } : undefined,
    })
  }
  // 图片加载失败才回退占位文字；保留 style 里的字重（表头里的替代文字也应加粗）。
  return new TextRun({
    text: node.alt ? `[${node.alt}]` : '[image]',
    italics: true,
    ...style,
  })
}

function inlineRuns(
  nodes: MarkdownNode[] | undefined,
  context: DocxContext,
  style: IRunStylePropertiesOptions = {},
  imageBox: ImageBox = pageImageBox(),
): ParagraphChild[] {
  if (!nodes) return []
  const runs: ParagraphChild[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      runs.push(...textRuns(node.value ?? '', context, style))
    } else if (node.type === 'break') {
      runs.push(new TextRun({ break: 1, ...style }))
    } else if (node.type === 'inlineCode') {
      const lines = (node.value ?? '').replace(/\r\n?/g, '\n').split('\n')
      // CSS 行内代码字号是 0.875em（相对父元素字号），按当前 run 半磅字号等比换算。
      const parentSize = typeof style.size === 'number' ? style.size : context.bodySizeHalf
      const inlineSize = Math.max(12, Math.round(parentSize * (context.style.inlineCodeSizeScale ?? 0.875)))
      lines.forEach((line, index) => {
        if (index > 0) runs.push(new TextRun({ break: 1, ...style }))
        if (line) runs.push(new TextRun({
          text: line,
          shading: { fill: context.style.inlineCodeBackground },
          // 代码不是自然语言，关掉 Word 的拼写检查红波浪线（#202）
          noProof: true,
          ...style,
          size: inlineSize,
          ...(context.style.inlineCodeColor ? { color: context.style.inlineCodeColor } : {}),
          font: context.monoFontSlots,
        }))
      })
    } else if (node.type === 'strong') {
      const strongColor = context.style.strongColor && !style.bold ? { color: context.style.strongColor } : {}
      runs.push(...inlineRuns(node.children, context, { ...style, ...strongColor, bold: true }, imageBox))
    } else if (node.type === 'emphasis') {
      runs.push(...inlineRuns(node.children, context, { ...style, italics: true }, imageBox))
    } else if (node.type === 'delete') {
      runs.push(...inlineRuns(node.children, context, { ...style, strike: true }, imageBox))
    } else if (node.type === 'link' && node.url) {
      runs.push(new ExternalHyperlink({
        link: node.url,
        // document.css 链接默认无下划线（hover 才显示），徽章图片链接也可点击
        children: inlineRuns(node.children, context, {
          ...style,
          color: context.style.link,
        }, imageBox),
      }))
    } else if (node.type === 'footnoteReference') {
      const id = node.identifier ? context.footnoteIds.get(node.identifier) : undefined
      runs.push(id
        ? new FootnoteReferenceRun(id)
        : new TextRun({ text: node.label ?? '', superScript: true }))
    } else if (node.type === 'html') {
      // 行内 HTML：标签本身不输出，`<br>` 换成换行，`<img>` 换成图片；
      // 其它标签之间的文字本来就是独立的 text 节点，会照常留下来。
      const value = node.value ?? ''
      if (/^<br\b/i.test(value)) {
        runs.push(new TextRun({ break: 1, ...style }))
      } else {
        for (const info of parseHtmlImages(value)) {
          const loaded = loadImage({ type: 'image', url: info.url, alt: info.alt }, context)
          const target = loaded ? htmlTargetSize(loaded.image, info) : undefined
          runs.push(inlineImageRun({ url: info.url, alt: info.alt }, context, style, imageBox, target))
        }
      }
    } else if (node.type === 'image') {
      runs.push(inlineImageRun(node, context, style, imageBox))
    } else {
      runs.push(...inlineRuns(node.children, context, style, imageBox))
    }
  }
  return runs
}

function imagePath(url: string, sourcePath: string | null): string | null {
  if (/^(https?:|data:|blob:)/i.test(url)) return null
  try {
    if (url.startsWith('file:')) return fileURLToPath(url)
  } catch {
    return null
  }
  if (!sourcePath) return null
  return isAbsolute(url) ? url : resolve(dirname(sourcePath), decodeURIComponent(url))
}

const REMOTE_TIMEOUT_MS = 15000
const REMOTE_MAX_BYTES = 20 * 1024 * 1024

/** 远程图片下载单次尝试：4xx（非 429）不重试，5xx/超时/网络错误允许重试。 */
async function downloadImageOnce(url: string): Promise<{ data: string | null; retryable: boolean }> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      headers: { 'User-Agent': 'ColaMD', Accept: 'image/*' },
    })
    if (!response.ok) return { data: null, retryable: response.status === 429 || response.status >= 500 }
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > REMOTE_MAX_BYTES) return { data: null, retryable: false }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length === 0 || buffer.length > REMOTE_MAX_BYTES) return { data: null, retryable: true }
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) return { data: null, retryable: false }
    return { data: `data:image/png;base64,${image.toPNG().toString('base64')}`, retryable: false }
  } catch {
    return { data: null, retryable: true }
  }
}

/** 远程图片：最多 3 次短退避重试（避免临时网络波动丢图），失败才保留占位文字。 */
async function downloadImage(url: string): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await downloadImageOnce(url)
    if (result.data) return result.data
    if (!result.retryable || attempt === 2) return null
    await new Promise((resolvePause) => setTimeout(resolvePause, 250 * (attempt + 1)))
  }
  return null
}

function collectRemoteImageUrls(nodes: MarkdownNode[] | undefined, urls: Set<string>): void {
  for (const node of nodes ?? []) {
    if (node.type === 'image' && node.url && /^https?:/i.test(node.url)) urls.add(node.url)
    if (node.type === 'html' && node.value) {
      // 行内 <img src="..."> 也要走下载；块级 HTML 交给截图窗口自己加载。
      for (const info of parseHtmlImages(node.value)) {
        if (/^https?:/i.test(info.url)) urls.add(info.url)
      }
    }
    collectRemoteImageUrls(node.children, urls)
  }
}

async function remoteImagesFor(tree: MarkdownNode): Promise<Record<string, string>> {
  const collected = new Set<string>()
  collectRemoteImageUrls(tree.children, collected)
  const urls = [...collected]
  if (urls.length === 0) return {}
  // 并发上限 4，避免徽章密集的 README 同时建连被服务器限流。
  const result: Record<string, string> = {}
  let cursor = 0
  const workers = Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (cursor < urls.length) {
      const url = urls[cursor++]!
      const data = await downloadImage(url)
      if (data) result[url] = data
    }
  })
  await Promise.all(workers)
  return result
}

function loadImage(node: MarkdownNode, context: DocxContext) {
  const inlineData = node.url && /^data:image\//i.test(node.url) ? node.url : undefined
  const dataURL = node.url ? (context.images?.[node.url] ?? inlineData) : undefined
  const image = dataURL
    ? nativeImage.createFromDataURL(dataURL)
    : (() => {
        const path = node.url ? imagePath(node.url, context.sourcePath) : null
        return path ? nativeImage.createFromPath(path) : null
      })()
  if (!image || image.isEmpty()) return null
  return { image, target: node.url ? context.imageSizes?.[node.url] : undefined }
}

function imageSize(
  image: NativeImage,
  target?: { width: number; height: number },
  targetMax: ImageBox = pageImageBox(),
): { width: number; height: number } {
  const base = target ?? image.getSize()
  // 统一按调用方传入的最大宽/高缩放（截图目标尺寸、版心宽度或表格单元格内宽），
  // 等比缩小不放大，原先非 target 分支写死 560×420 会忽略版心与单元格宽度。
  const scale = Math.min(1, targetMax.width / Math.max(1, base.width), targetMax.height / Math.max(1, base.height))
  return {
    width: Math.max(1, Math.round(base.width * scale)),
    height: Math.max(1, Math.round(base.height * scale)),
  }
}

function imageParagraph(node: MarkdownNode, context: DocxContext): Paragraph {
  const loaded = loadImage(node, context)
  const box = pageImageBox()
  if (!loaded) {
    return new Paragraph({
      spacing: { before: 0, after: emTwips(context.style.bodySize, 0.75), line: context.paragraphLine, lineRule: LineRuleType.AT_LEAST },
      children: [new TextRun({
        text: node.alt ? `[${node.alt}]` : '[image]',
        italics: true,
        font: context.bodyFontSlots,
        size: context.bodySizeHalf,
        color: context.style.secondaryText,
      })],
    })
  }

  const url = node.url ?? ''
  // HTML 块通常比公式高，高度上限放宽到 800px；宽度一律受版心宽度约束。
  const size = imageSize(
    loaded.image,
    loaded.target,
    /colamd-html-/.test(url) ? { width: box.width, height: Math.max(box.height, 800) } : box,
  )
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: emTwips(context.style.bodySize, 1), after: emTwips(context.style.bodySize, 1), line: context.paragraphLine, lineRule: LineRuleType.AT_LEAST },
    children: [new ImageRun({
      type: 'png',
      data: loaded.image.toPNG(),
      transformation: size,
      altText: node.alt ? { name: node.alt } : undefined,
    })],
  })
}

function alignmentFor(align: string | null | undefined): (typeof AlignmentType)[keyof typeof AlignmentType] {
  if (align === 'center') return AlignmentType.CENTER
  if (align === 'right') return AlignmentType.RIGHT
  if (align === 'justify') return AlignmentType.JUSTIFIED
  return AlignmentType.LEFT
}

function tableForNode(node: MarkdownNode, context: DocxContext): Table {
  const fallbackBorder = { style: BorderStyle.SINGLE, size: 6, color: context.style.border }
  const tb = context.style.tableBorders
  const tableBorders = tb
    ? {
        top: toDocxBorder(tb.top),
        bottom: toDocxBorder(tb.bottom),
        left: toDocxBorder(tb.left),
        right: toDocxBorder(tb.right),
        insideHorizontal: toDocxBorder(tb.insideHorizontal),
        insideVertical: toDocxBorder(tb.insideVertical),
      }
    : {
        top: fallbackBorder,
        bottom: fallbackBorder,
        left: fallbackBorder,
        right: fallbackBorder,
        insideHorizontal: fallbackBorder,
        insideVertical: fallbackBorder,
      }
  const fallbackMargins = { top: 120, bottom: 120, left: 180, right: 180 }
  const cellMargins = context.style.tableCellMarginsTwips ?? fallbackMargins
  const headerMargins = context.style.tableHeaderMarginsTwips ?? cellMargins
  const verticalAlign = verticalAlignOf(context.style.tableVerticalAlign)
  const hbToken = context.style.tableHeaderBorderBottom
  const headerBottom = hbToken !== undefined
    ? (hbToken ? toDocxBorder(hbToken) : { style: BorderStyle.NONE, size: 0, color: 'auto' })
    : null
  const headerBordersFor = (cellIndex: number, columnCount: number) => {
    if (!tb || !headerBottom) return undefined
    return {
      top: toDocxBorder(tb.top),
      left: cellIndex === 0 ? toDocxBorder(tb.left) : toDocxBorder(tb.insideVertical),
      right: cellIndex === columnCount - 1 ? toDocxBorder(tb.right) : toDocxBorder(tb.insideVertical),
      bottom: headerBottom,
    }
  }
  const rows = node.children ?? []
  const columnCount = Math.max(1, ...rows.map((row) => row.children?.length ?? 0))
  const columnWidth = Math.floor(CONTENT_WIDTH_TWIPS / columnCount)
  // 表格内图片扣除本格左右内边距后再缩放，避免单元格图片把表格撑破版心。
  const cellImageBox: ImageBox = {
    width: Math.max(24, Math.floor((columnWidth - cellMargins.left - cellMargins.right) / 15) - 4),
    height: pageImageBox().height,
  }
  return new Table({
    width: { size: CONTENT_WIDTH_TWIPS, type: WidthType.DXA },
    columnWidths: Array.from({ length: columnCount }, () => columnWidth),
    // 固定表格布局：长代码/URL 不会把列宽撑破页面。
    layout: TableLayoutType.FIXED,
    borders: tableBorders,
    rows: rows.map((row, rowIndex) => new TableRow({
      // 表头在跨页时重复，并且带主题底色。
      tableHeader: rowIndex === 0,
      children: Array.from({ length: columnCount }, (_, cellIndex) => {
        const cell = row.children?.[cellIndex]
        const isHeader = rowIndex === 0
        const runBase: IRunStylePropertiesOptions = {
          font: context.bodyFontSlots,
          size: isHeader ? context.tableHeaderSizeHalf : context.tableCellSizeHalf,
          ...(isHeader ? { bold: true } : {}),
        }
        return new TableCell({
          width: { size: columnWidth, type: WidthType.DXA },
          shading: isHeader ? { fill: context.style.tableHeaderBackground } : undefined,
          ...(isHeader && headerBordersFor(cellIndex, columnCount)
            ? { borders: headerBordersFor(cellIndex, columnCount) }
            : {}),
          margins: isHeader ? headerMargins : cellMargins,
          verticalAlign,
          children: [new Paragraph({
            alignment: alignmentFor(node.align?.[cellIndex]),
            spacing: { before: 0, after: 0, line: context.tableCellLine, lineRule: LineRuleType.AT_LEAST },
            children: inlineRuns(cell?.children, context, runBase, cellImageBox),
          })],
        })
      }),
    })),
  })
}

/**
 * 代码块。
 *
 * 每一行单独一个 run，行间用 `<w:br/>`；把整段塞进一个 `w:t` 时 Word 不会按
 * 行渲染（L2 实测 br 数量为 0）。底色、等宽字体、字号都来自主题。
 */
function codeParagraph(node: MarkdownNode, context: DocxContext, extra: IParagraphOptions = {}): Paragraph {
  const lines = (node.value ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const codeRunBase: IRunStylePropertiesOptions = {
    font: context.monoFontSlots,
    size: context.codeSizeHalf,
    color: context.style.codeBlockText,
    // 代码不是自然语言，关掉 Word 的拼写检查红波浪线（#202）
    noProof: true,
  }
  const children: ParagraphChild[] = lines.map((line, index) => (
    line === ''
      ? new TextRun({ text: '', break: 1, ...codeRunBase })
      : new TextRun({
          text: line,
          break: index > 0 ? 1 : undefined,
          ...codeRunBase,
        })
  ))
  // 行距对齐代码块的 computed line-height（默认 0.875em 字号 × 1.6 行高），按绝对 twips 给 AT_LEAST。
  const codeLine = Math.max(20, Math.round(
    context.style.bodySize
      * (context.style.codeSizeScale ?? 0.875)
      * (context.style.codeLineHeightRatio ?? 1.6)
      * 15,
  ))
  const codePad = emTwips(context.style.bodySize, 1.0)
  const { spacing: extraSpacing, ...extraProps } = extra
  return new Paragraph({
    // 引用里的代码块要保留自己的左边框与缩进，所以 extra 先展开。
    ...extraProps,
    // 显式左对齐：不写的话继承默认样式，默认是两端对齐时每一行都会被拉满行宽
    // （上游 #202 的第 3 条）。
    alignment: AlignmentType.LEFT,
    shading: { fill: context.style.codeBlockBackground },
    spacing: { before: codePad, after: codePad, line: codeLine, lineRule: LineRuleType.AT_LEAST, ...(extraSpacing as ISpacingProperties | undefined) },
    children,
  })
}

/**
 * 引用块。
 *
 * 边框、底色、文字色、字号、斜体与行高都来自引用探针的 computed 值（与 PDF 同源）；
 * 每段独立成 `<w:p>`。引用里的列表项、代码块与表格按原顺序输出。
 */
function blockquoteNodes(
  node: MarkdownNode,
  context: DocxContext,
): Array<Paragraph | Table> {
  const quoteBorder = {
    left: { color: context.style.blockquoteBorder, space: 12, style: BorderStyle.SINGLE, size: context.style.quoteBorderSize ?? 24 },
  }
  const quoteIndent = context.style.quoteIndentTwips ?? 240
  const quoteFrame: IParagraphOptions = {
    border: quoteBorder,
    indent: { left: quoteIndent },
    shading: context.style.blockquoteBackground ? { fill: context.style.blockquoteBackground } : undefined,
  }
  const childStyle: IRunStylePropertiesOptions = {
    color: context.style.quoteColor ?? context.style.secondaryText,
    italics: context.style.quoteItalic ?? true,
    font: context.quoteFontSlots,
    size: context.quoteSizeHalf,
  }
  const outerBefore = emTwips(context.style.bodySize, 0.75)
  const outerAfter = emTwips(context.style.bodySize, 0.75)
  const innerGap = emTwips(context.style.bodySize, 0.4)
  const lineSpacing = { line: context.quoteLine, lineRule: LineRuleType.AT_LEAST }
  const output: Array<Paragraph | Table> = []

  const pushQuoteParagraph = (children: ParagraphChild[], isFirst: boolean, isLast: boolean, indentLeft = quoteIndent) => {
    output.push(new Paragraph({
      ...quoteFrame,
      indent: { left: indentLeft },
      spacing: { before: isFirst ? outerBefore : 0, after: isLast ? outerAfter : innerGap, ...lineSpacing },
      children,
    }))
  }

  const renderChild = (child: MarkdownNode, isFirst: boolean, isLast: boolean): void => {
    if (child.type === 'paragraph' || child.type === 'heading') {
      pushQuoteParagraph(inlineRuns(child.children, context, childStyle), isFirst, isLast)
    } else if (child.type === 'list') {
      const start = child.start ?? 1
      for (const [index, item] of (child.children ?? []).entries()) {
        const itemChildren = item.children ?? []
        const first = itemChildren[0]?.type === 'paragraph' ? itemChildren[0] : undefined
        const prefix = child.ordered ? `${start + index}. ` : '• '
        output.push(new Paragraph({
          ...quoteFrame,
          indent: { left: quoteIndent + 360, hanging: 240 },
          spacing: { before: 0, after: innerGap, ...lineSpacing },
          children: [
            new TextRun({ text: prefix, ...childStyle }),
            ...inlineRuns(first?.children, context, childStyle),
          ],
        }))
        for (const entry of itemChildren.filter((entry) => entry !== first)) renderChild(entry, false, false)
      }
    } else if (child.type === 'table') {
      output.push(tableForNode(child, context))
    } else if (child.type === 'code') {
      output.push(codeParagraph(child, context, quoteFrame))
    } else if (child.type === 'thematicBreak') {
      output.push(new Paragraph({
        ...quoteFrame,
        border: { ...quoteBorder, bottom: { color: context.style.border, space: 1, style: BorderStyle.SINGLE, size: 6 } },
        spacing: { before: innerGap, after: innerGap, ...lineSpacing },
      }))
    } else {
      pushQuoteParagraph([new TextRun({ text: textContent(child), ...childStyle })], isFirst, isLast)
    }
  }

  const children = node.children ?? []
  children.forEach((child, index) => renderChild(child, index === 0, index === children.length - 1))
  return output
}

/** 每个列表拿一个唯一实例；有序列表还要记录起点，生成对应的编号定义。 */
function prepareLists(nodes: MarkdownNode[] | undefined, state: { next: number; starts: Set<number> }): void {
  for (const node of nodes ?? []) {
    if (node.type === 'list') {
      node.instance = state.next
      state.next += 1
      if (node.ordered) state.starts.add(node.start ?? 1)
    }
    prepareLists(node.children, state)
  }
}

function bulletLevels() {
  const marks = ['•', '○', '■']
  return Array.from({ length: 9 }, (_, level) => ({
    level,
    format: LevelFormat.BULLET,
    text: marks[level % marks.length],
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 360 + level * 360, hanging: 240 } } },
  }))
}

function decimalLevels(start: number) {
  return Array.from({ length: 9 }, (_, level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    ...(level === 0 ? { start } : {}),
    style: { paragraph: { indent: { left: 360 + level * 360, hanging: 240 } } },
  }))
}

/** 无序一套 + 每个不同的有序起点各一套；列表实例负责让编号在列表之间重新开始。 */
function numberingConfig(starts: Set<number>) {
  return {
    config: [
      { reference: 'bullet', levels: bulletLevels() },
      ...[...starts].sort((left, right) => left - right).map((start) => ({
        reference: `ordered-${start}`,
        levels: decimalLevels(start),
      })),
    ],
  }
}

/** 脚注按正文首次引用的顺序编号；定义本身不参与扫描。 */
function prepareFootnotes(nodes: MarkdownNode[] | undefined, ids: Map<string, number>): void {
  for (const node of nodes ?? []) {
    if (node.type === 'footnoteDefinition') continue
    if (node.type === 'footnoteReference' && node.identifier && !ids.has(node.identifier)) {
      ids.set(node.identifier, ids.size + 1)
    }
    prepareFootnotes(node.children, ids)
  }
}

function headingPx(level: number, context: DocxContext): number {
  const index = Math.max(1, Math.min(6, level)) - 1
  return context.style.bodySize * (context.style.headingScales?.[index] ?? HEADING_SCALE[index]!)
}

function headingColorAt(level: number, context: DocxContext): string {
  const index = Math.max(1, Math.min(6, level)) - 1
  return context.style.headingColors?.[index] ?? context.style.text
}

/** 标题间距与 documentStyles 的 headingN 定义一致；供文档首块覆盖 spaceBefore=0 时使用。 */
function headingSpacing(level: number, context: DocxContext): ISpacingProperties {
  const px = headingPx(level, context)
  const index = Math.max(1, Math.min(6, level)) - 1
  const ratio = context.style.headingLineHeights?.[index] ?? 1.35
  const beforePx = context.style.headingSpaceBeforePx?.[index]
  const afterPx = context.style.headingSpaceAfterPx?.[index]
  return {
    before: beforePx !== undefined ? Math.round(beforePx * 15) : emTwips(px, 1.4),
    after: afterPx !== undefined ? Math.round(afterPx * 15) : emTwips(px, 0.6),
    line: Math.max(20, Math.round(px * ratio * 15)),
    lineRule: LineRuleType.AT_LEAST,
  }
}

function headingBorderFor(level: number, context: DocxContext): IParagraphOptions['border'] {
  const token = context.style.headingBorderBottoms?.[Math.max(1, Math.min(6, level)) - 1]
  if (!token || token.style === 'none') return undefined
  return { bottom: { ...toDocxBorder(token), space: 4 } }
}

function blockNodes(
  nodes: MarkdownNode[] | undefined,
  context: DocxContext,
  listDepth = 0,
  insideListItem = false,
): Array<Paragraph | Table> {
  if (!nodes) return []
  const output: Array<Paragraph | Table> = []
  for (const node of nodes) {
    const topFlush = listDepth === 0 && !insideListItem && output.length === 0
    if (node.type === 'heading') {
      const depth = node.depth ?? 1
      const hIndex = Math.max(1, Math.min(6, depth)) - 1
      const hAlign = context.style.headingAligns?.[hIndex]
      output.push(new Paragraph({
        heading: headingForDepth(depth),
        ...(hAlign ? { alignment: alignmentFor(hAlign) } : {}),
        ...(headingBorderFor(depth, context) ? { border: headingBorderFor(depth, context) } : {}),
        // 对齐 CSS :first-child { margin-top: 0 }：文档第一个标题不顶出一大段空白。
        ...(topFlush ? { spacing: { ...headingSpacing(depth, context), before: 0 } } : {}),
        children: inlineRuns(node.children, context, {
          font: context.headingFontSlots[hIndex] ?? context.bodyFontSlots,
          size: halfPoints(headingPx(depth, context)),
          bold: true,
          color: headingColorAt(depth, context),
        }),
      }))
    } else if (node.type === 'paragraph') {
      const image = node.children?.length === 1 && node.children[0]?.type === 'image' ? node.children[0] : null
      const indentTwips = context.style.textIndentPx && context.style.textIndentPx > 0
        ? Math.round(context.style.textIndentPx * 15)
        : undefined
      output.push(image
        ? imageParagraph(image, context)
        : new Paragraph({
            // 段前 0、段后取段落 computed 间距（缺省 0.75em）；首行缩进与行距同 PDF 计算值（AT_LEAST）。
            ...(indentTwips !== undefined ? { indent: { firstLine: indentTwips } } : {}),
            spacing: {
              before: 0,
              after: context.style.paragraphGapPx !== undefined
                ? Math.round(context.style.paragraphGapPx * 15)
                : emTwips(context.style.bodySize, 0.75),
              line: context.paragraphLine,
              lineRule: LineRuleType.AT_LEAST,
            },
            children: inlineRuns(node.children, context, { font: context.bodyFontSlots, size: context.bodySizeHalf, color: context.style.text }),
          }))
    } else if (node.type === 'image') {
      output.push(imageParagraph(node, context))
    } else if (node.type === 'blockquote') {
      output.push(...blockquoteNodes(node, context))
    } else if (node.type === 'code') {
      output.push(codeParagraph(node, context, topFlush ? { spacing: { before: 0 } } : {}))
    } else if (node.type === 'list') {
      const start = node.start ?? 1
      for (const item of (node.children ?? [])) {
        // 只有开头那块是段落时才并进符号行；`- | A |` 这类以表格、代码、引用开头的项，
        // 符号单独一行，后面的段落按原顺序跟在它们后面，不能被提到前面去（上游 #209）。
        const firstBlock = item.children?.[0]
        const first = firstBlock?.type === 'paragraph' ? firstBlock : undefined
        // 对齐编辑器 li：margin 0.3em、行距与正文一致。before 显式清零，
        // 否则文档默认样式的段前 60 twips 会泄漏到每个列表项上，项间变松。
        const itemSpacing = {
          before: 0,
          after: emTwips(context.style.bodySize, 0.3),
          line: context.listLine,
          lineRule: LineRuleType.AT_LEAST,
        }
        const itemRunStyle: IRunStylePropertiesOptions = { font: context.bodyFontSlots, size: context.listSizeHalf }
        if (typeof item.checked === 'boolean') {
          // 任务项不参与编号，勾选框直接用编辑器里那两个字形。
          output.push(new Paragraph({
            children: [
              new TextRun({
                text: item.checked ? '☑ ' : '☐ ',
                ...itemRunStyle,
                color: item.checked ? context.style.link : context.style.secondaryText,
              }),
              ...inlineRuns(first?.children, context, itemRunStyle),
            ],
            indent: { left: 360 + listDepth * 360, hanging: 240 },
            spacing: itemSpacing,
          }))
        } else {
          output.push(new Paragraph({
            children: inlineRuns(first?.children, context, itemRunStyle),
            numbering: node.ordered
              ? { reference: `ordered-${start}`, level: listDepth, instance: node.instance ?? 0 }
              : { reference: 'bullet', level: listDepth, instance: 0 },
            spacing: itemSpacing,
          }))
        }
        output.push(...blockNodes(item.children?.filter((child) => child !== first), context, listDepth + 1, true))
      }
    } else if (node.type === 'table') {
      output.push(tableForNode(node, context))
    } else if (node.type === 'thematicBreak') {
      output.push(new Paragraph({ border: { bottom: { color: context.style.border, space: 1, style: BorderStyle.SINGLE, size: 6 } } }))
    } else if (node.type === 'html') {
      const infos = parseHtmlImages(node.value ?? '')
      if (infos.length > 0) {
        // 独立成段的 <img>（README 常见的居中配图）直接嵌成图片，不输出 HTML 标签源码。
        const box = pageImageBox()
        output.push(new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: emTwips(context.style.bodySize, 0.5), after: emTwips(context.style.bodySize, 0.5), line: context.paragraphLine, lineRule: LineRuleType.AT_LEAST },
          children: infos.map((info) => {
            const loaded = loadImage({ type: 'image', url: info.url, alt: info.alt }, context)
            const target = loaded ? htmlTargetSize(loaded.image, info) : undefined
            return inlineImageRun(
              { url: info.url, alt: info.alt },
              context,
              { font: context.bodyFontSlots, size: context.bodySizeHalf, color: context.style.text },
              box,
              target,
            )
          }),
        }))
      } else if ((node.value ?? '').trim()) {
        output.push(new Paragraph({
          children: [new TextRun({ text: node.value ?? '', font: context.monoFontSlots, size: context.codeSizeHalf, color: context.style.secondaryText })],
        }))
      }
    } else if (node.type === 'footnoteDefinition') {
      // 定义只出现在页脚，正文里不输出。
      continue
    } else {
      output.push(...blockNodes(node.children, context, listDepth, insideListItem))
    }
  }
  return output
}

/**
 * 脚注正文。只收正文里真的引用过的定义；定义里的块照常走 blockNodes，
 * 但 Word 的脚注容器只接受段落，嵌在脚注里的表格会被跳过。
 */
function buildFootnotes(
  tree: MarkdownNode,
  context: DocxContext,
): Record<string, { children: Paragraph[] }> | undefined {
  const definitions = (tree.children ?? []).filter((node) => (
    node.type === 'footnoteDefinition' && node.identifier && context.footnoteIds.has(node.identifier)
  ))
  if (definitions.length === 0) return undefined

  const footnotes: Record<string, { children: Paragraph[] }> = {}
  for (const definition of definitions) {
    const id = context.footnoteIds.get(definition.identifier ?? '')
    if (!id) continue
    const children = blockNodes(definition.children, context)
      .filter((child): child is Paragraph => child instanceof Paragraph)
    footnotes[String(id)] = { children: children.length > 0 ? children : [new Paragraph({ children: [] })] }
  }
  return footnotes
}

/** Word 的命名样式：正文默认值 + 六级标题。字号比例与导出 HTML 的文档样式一致。 */
function documentStyles(context: DocxContext) {
  const font = context.bodyFontSlots
  // 标题/脚注行距同样按 CSS 换算成绝对 twips：标题行高 1.35、脚注字号 0.875em
  // 行高 1.6（恰为正文字号 × 1.4），都来自 themes/document.css。
  const footnoteLine = Math.round(context.style.bodySize * 0.875 * 1.6 * 15)
  const bodyPadAfter = emTwips(context.style.bodySize, 0.75)
  const heading = (level: number) => {
    const px = headingPx(level, context)
    return {
      // 显式写 font 槽位：否则 Word 内置 Heading 样式会用主题 majorHAnsi（Calibri Light / 等线）
      run: { font: context.headingFontSlots[level - 1] ?? font, bold: true, color: headingColorAt(level, context), size: halfPoints(px) },
      paragraph: {
        outlineLevel: level - 1,
        keepNext: true,
        keepLines: true,
        spacing: headingSpacing(level, context),
      },
    }
  }

  return {
    default: {
      document: {
        run: { font, size: context.bodySizeHalf, color: context.style.text },
        paragraph: {
          spacing: {
            line: context.paragraphLine,
            lineRule: LineRuleType.AT_LEAST,
            before: 0,
            after: bodyPadAfter,
          },
        },
      },
      heading1: heading(1),
      heading2: heading(2),
      heading3: heading(3),
      heading4: heading(4),
      heading5: heading(5),
      heading6: heading(6),
      footnoteText: {
        run: { font, size: context.codeSizeHalf, color: context.style.secondaryText },
        paragraph: {
          spacing: { after: 60, line: footnoteLine, lineRule: LineRuleType.AT_LEAST },
        },
      },
    },
  }
}

export async function markdownToDocx(input: DocxExportInput): Promise<Buffer> {
  const style = normalizeStyle(input.style)
  const source = input.content
  const frontmatter = frontmatterEnd(source)
  const body = frontmatter > 0 ? source.slice(frontmatter) : source
  // 走编辑器共享表格格线解析：代码里的竖线、带反引号竖线的链接 URL、HTML 属性不拆格。
  const tree = parseMarkdownForWord(body)

  const footnoteIds = new Map<string, number>()
  prepareFootnotes(tree.children, footnoteIds)
  const listState = { next: 0, starts: new Set<number>() }
  prepareLists(tree.children, listState)
  const remoteImages = await remoteImagesFor(tree)

  // 只有字体栈里出现 TC/HK 区域字体时才查询本机已安装字体；已安装则保留原名，找不到才回退映射。
  const fontStacks = [
    style.bodyFontStack,
    style.monoFontStack,
    style.quoteFontStack,
    ...(style.headingFontStacks ?? []),
  ].filter((stack): stack is string => typeof stack === 'string' && stack.trim() !== '')
  const needsInstalledProbe = fontStacks.some((stack) =>
    concreteFamilies(stack).some((family) => TRADITIONAL_REGION_RE.test(family)))
  const installedFonts = needsInstalledProbe ? await installedFontsFor(hostPlatform()) : null

  const bodyFont = fontName(style.bodyFontStack, false, installedFonts)
  const monoFont = fontName(style.monoFontStack, true, installedFonts)
  const quoteFont = style.quoteFontStack ? fontName(style.quoteFontStack, false, installedFonts) : bodyFont
  const headingStacks = style.headingFontStacks
  const paragraphLine = Math.max(20, Math.round(style.lineHeight * style.bodySize * 15))
  const quoteSizePx = style.bodySize * (style.quoteSizeScale ?? 1)
  const context: DocxContext = {
    style,
    bodyFont,
    monoFont,
    bodyFontSlots: fontSlotsOf(style.bodyFontStack, bodyFont, installedFonts),
    monoFontSlots: fontSlotsOf(style.monoFontStack, monoFont, installedFonts),
    headingFontSlots: headingStacks
      ? headingStacks.map((stack) => fontSlotsOf(stack, fontName(stack, false, installedFonts), installedFonts))
      : Array.from({ length: 6 }, () => fontSlotsOf(style.bodyFontStack, bodyFont, installedFonts)),
    quoteFontSlots: style.quoteFontStack ? fontSlotsOf(style.quoteFontStack, quoteFont, installedFonts) : fontSlotsOf(style.bodyFontStack, bodyFont, installedFonts),
    bodySizeHalf: halfPoints(style.bodySize),
    // 行距按编辑器 CSS 换算成绝对 twips（lineHeight × 字号 px，1px = 15 twips），
    // 全部配合 AT_LEAST 使用。AUTO 是「单倍行距的倍数」，会把字体自身的度量
    // （雅黑约 1.32em）再乘一遍，1.75 倍在 Word 里相当于编辑器的 2.1 倍以上。
    paragraphLine,
    listLine: Math.max(20, Math.round(style.listLineTwips ?? paragraphLine)),
    listSizeHalf: halfPoints(style.bodySize * (style.listSizeScale ?? 1)),
    quoteLine: Math.max(20, Math.round(style.quoteLineTwips ?? paragraphLine)),
    quoteSizeHalf: halfPoints(quoteSizePx),
    tableCellLine: Math.max(20, Math.round(style.tableCellLineTwips ?? paragraphLine)),
    tableCellSizeHalf: halfPoints(style.bodySize * (style.tableCellSizeScale ?? 1)),
    tableHeaderSizeHalf: halfPoints(style.bodySize * (style.tableHeaderSizeScale ?? style.tableCellSizeScale ?? 1)),
    codeSizeHalf: halfPoints(style.bodySize * (style.codeSizeScale ?? 0.875)),
    footnoteIds,
    sourcePath: input.sourcePath,
    images: { ...remoteImages, ...input.images },
    imageSizes: normalizeImageSizes(input.imageSizes),
  }

  const footnotes = buildFootnotes(tree, context)
  const pageNumber = new TextRun({
    children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES],
    size: context.codeSizeHalf,
    color: style.secondaryText,
  })

  const document = new Document({
    creator: 'ColaMD',
    title: input.sourcePath ? basename(input.sourcePath, extname(input.sourcePath)) : 'Untitled',
    // docx 库在设置 background 时会同时写 <w:background> 与 <w:displayBackgroundShape/>，
    // 让 Word 打开和导出 PDF 都带上与主题一致的页面背景色。
    ...(style.background ? { background: { color: style.background } } : {}),
    styles: documentStyles(context),
    numbering: numberingConfig(listState.starts),
    ...(footnotes ? { footnotes } : {}),
    sections: [{
      properties: {
        page: {
          size: { width: PAGE_WIDTH_TWIPS, height: PAGE_HEIGHT_TWIPS },
          margin: {
            ...PAGE_MARGIN_TWIPS,
            header: 720,
            footer: 720,
            gutter: 0,
          },
        },
      },
      footers: {
        default: new Footer({
          children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [pageNumber] })],
        }),
      },
      children: blockNodes(tree.children, context),
    }],
  })
  return Packer.toBuffer(document)
}
