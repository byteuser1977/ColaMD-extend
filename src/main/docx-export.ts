import { nativeImage, type NativeImage } from 'electron'
import { basename, dirname, extname, isAbsolute, resolve } from 'path'
import { fileURLToPath } from 'url'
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
  WidthType,
  type IParagraphOptions,
  type IRunStylePropertiesOptions,
  type ISpacingProperties,
  type ParagraphChild,
} from 'docx'

type FontSlots = { ascii: string; hAnsi: string; eastAsia: string; cs: string }
interface ImageBox { width: number; height: number }

// 与 PDF 导出的 @page { margin: 20mm 18mm }、A4 纸完全一致：Word 原先默认 Letter + 1 英寸
// 页边距，版心宽度、换行位置与图片最大宽度都与 PDF 不同。
const PAGE_WIDTH_TWIPS = 11906
const PAGE_HEIGHT_TWIPS = 16838
const PAGE_MARGIN_TWIPS = { top: 1134, right: 1020, bottom: 1134, left: 1020 }
const CONTENT_WIDTH_TWIPS = PAGE_WIDTH_TWIPS - PAGE_MARGIN_TWIPS.left - PAGE_MARGIN_TWIPS.right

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
  bodySizeHalf: number
  paragraphLine: number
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
  }
}

/**
 * 从 CSS 字体栈里挑一个 Word 认得的字体名。
 *
 * Word 只接受一个字体名，而主题给的是整条回退栈（雅致甚至是 LXGW WenKai）。
 * 先按平台偏好挑，挑不到再用第一个具体字体族；`serif`/`sans-serif` 这类通用名
 * 不能直接交给 Word。
 */
function fontName(stack: string, mono: boolean): string {
  const generic = new Set([
    'serif', 'sans-serif', 'monospace', 'system-ui', 'ui-sans-serif', 'ui-monospace',
    'cursive', 'fantasy', '-apple-system', 'blinkmacsystemfont',
  ])
  const families = stack
    .split(',')
    .map((family) => family.trim().replace(/^["']|["']$/g, ''))
    .filter((family) => family !== '' && !generic.has(family.toLowerCase()))

  const platform = process.platform
  const preferred = mono
    ? platform === 'win32'
      ? ['consolas', 'cascadia code', 'fira code', 'menlo']
      : platform === 'darwin'
        ? ['menlo', 'sf mono', 'fira code', 'consolas']
        : ['dejavu sans mono', 'liberation mono', 'noto sans mono']
    : platform === 'win32'
      ? ['segoe ui', 'microsoft yahei', 'noto sans']
      : platform === 'darwin'
        ? ['helvetica neue', 'helvetica', 'noto sans']
        : ['noto sans', 'dejavu sans']

  for (const name of preferred) {
    const hit = families.find((family) => family.toLowerCase() === name)
    if (hit) return hit
  }
  if (families[0]) return families[0]
  if (mono) return platform === 'win32' ? 'Consolas' : platform === 'darwin' ? 'Menlo' : 'DejaVu Sans Mono'
  return platform === 'win32' ? 'Segoe UI' : platform === 'darwin' ? 'Helvetica Neue' : 'Noto Sans'
}

/** 字体槽位：ascii/hAnsi/cs 用西文/等宽字体，eastAsia 单独给中文字体，避免中文落进西文字体槽。 */
function fontSlotsOf(stack: string, ascii: string): FontSlots {
  const families = stack
    .split(',')
    .map((family) => family.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
  const cjkHit = families.find((family) =>
    /(?:\b(?:sc|tc|cjk)\b|yahei|pingfang|simsun|simhei|noto sans (?:sc|cjk)|noto serif (?:sc|cjk)|wenkai|lxgw|宋|黑|雅黑|思源)/i.test(family)
  )
  const eastAsia = cjkHit ?? (process.platform === 'darwin' ? 'PingFang SC' : process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC')
  return { ascii, hAnsi: ascii, eastAsia, cs: ascii }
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
  return AlignmentType.LEFT
}

function tableForNode(node: MarkdownNode, context: DocxContext): Table {
  const border = { style: BorderStyle.SINGLE, size: 6, color: context.style.border }
  const rows = node.children ?? []
  const columnCount = Math.max(1, ...rows.map((row) => row.children?.length ?? 0))
  const columnWidth = Math.floor(CONTENT_WIDTH_TWIPS / columnCount)
  const cellMargins = { top: 120, bottom: 120, left: 180, right: 180 }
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
    borders: {
      top: border,
      bottom: border,
      left: border,
      right: border,
      insideHorizontal: border,
      insideVertical: border,
    },
    rows: rows.map((row, rowIndex) => new TableRow({
      // 表头在跨页时重复，并且带主题底色。
      tableHeader: rowIndex === 0,
      children: Array.from({ length: columnCount }, (_, cellIndex) => {
        const cell = row.children?.[cellIndex]
        return new TableCell({
          width: { size: columnWidth, type: WidthType.DXA },
          shading: rowIndex === 0 ? { fill: context.style.tableHeaderBackground } : undefined,
          margins: cellMargins,
          children: [new Paragraph({
            alignment: alignmentFor(node.align?.[cellIndex]),
            // 原先单元格写死 line: 240 + AUTO（单倍行距），与正文 1.75 倍 CSS 行高脱节。
            spacing: { before: 0, after: 0, line: context.paragraphLine, lineRule: LineRuleType.AT_LEAST },
            children: inlineRuns(cell?.children, context, rowIndex === 0 ? { bold: true } : {}, cellImageBox),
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
 * 边框、底色、次要文字色都来自主题；每段独立成 `<w:p>`，段距按 document.css 的
 * `blockquote p { margin: 0.4em 0 }`，行距与正文同一 CSS 行高（AT_LEAST）。
 * 引用里的列表项、代码块与表格都按原顺序输出，不再把表格压成纯文本。
 */
function blockquoteNodes(
  node: MarkdownNode,
  context: DocxContext,
): Array<Paragraph | Table> {
  const quoteBorder = {
    left: { color: context.style.blockquoteBorder, space: 12, style: BorderStyle.SINGLE, size: 24 },
  }
  const quoteFrame: IParagraphOptions = {
    border: quoteBorder,
    indent: { left: 240 },
    shading: context.style.blockquoteBackground ? { fill: context.style.blockquoteBackground } : undefined,
  }
  const childStyle: IRunStylePropertiesOptions = { color: context.style.secondaryText, italics: true }
  const outerBefore = emTwips(context.style.bodySize, 0.75)
  const outerAfter = emTwips(context.style.bodySize, 0.75)
  const innerGap = emTwips(context.style.bodySize, 0.4)
  const lineSpacing = { line: context.paragraphLine, lineRule: LineRuleType.AT_LEAST }
  const output: Array<Paragraph | Table> = []

  const pushQuoteParagraph = (children: ParagraphChild[], isFirst: boolean, isLast: boolean, indentLeft = 240) => {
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
          indent: { left: 600, hanging: 240 },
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
  return {
    before: emTwips(px, 1.4),
    after: emTwips(px, 0.6),
    line: Math.max(20, Math.round(px * ratio * 15)),
    lineRule: LineRuleType.AT_LEAST,
  }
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
      output.push(new Paragraph({
        heading: headingForDepth(depth),
        // 对齐 CSS :first-child { margin-top: 0 }：文档第一个标题不顶出一大段空白。
        ...(topFlush ? { spacing: { ...headingSpacing(depth, context), before: 0 } } : {}),
        children: inlineRuns(node.children, context, {
          font: context.bodyFontSlots,
          size: halfPoints(headingPx(depth, context)),
          bold: true,
          color: headingColorAt(depth, context),
        }),
      }))
    } else if (node.type === 'paragraph') {
      const image = node.children?.length === 1 && node.children[0]?.type === 'image' ? node.children[0] : null
      output.push(image
        ? imageParagraph(image, context)
        : new Paragraph({
            // 段前 0、段后 0.75em，避免 Word 把相邻段落的 before+after 叠加成 1em 以上；
            // 行距显式跟随 CSS 换算 twips（AT_LEAST）。
            spacing: { before: 0, after: emTwips(context.style.bodySize, 0.75), line: context.paragraphLine, lineRule: LineRuleType.AT_LEAST },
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
          line: context.paragraphLine,
          lineRule: LineRuleType.AT_LEAST,
        }
        if (typeof item.checked === 'boolean') {
          // 任务项不参与编号，勾选框直接用编辑器里那两个字形。
          output.push(new Paragraph({
            children: [
              new TextRun({
                text: item.checked ? '☑ ' : '☐ ',
                color: item.checked ? context.style.link : context.style.secondaryText,
              }),
              ...inlineRuns(first?.children, context),
            ],
            indent: { left: 360 + listDepth * 360, hanging: 240 },
            spacing: itemSpacing,
          }))
        } else {
          output.push(new Paragraph({
            children: inlineRuns(first?.children, context),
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
      run: { font, bold: true, color: headingColorAt(level, context), size: halfPoints(px) },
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

  const bodyFont = fontName(style.bodyFontStack, false)
  const monoFont = fontName(style.monoFontStack, true)
  const context: DocxContext = {
    style,
    bodyFont,
    monoFont,
    bodyFontSlots: fontSlotsOf(style.bodyFontStack, bodyFont),
    monoFontSlots: fontSlotsOf(style.monoFontStack, monoFont),
    bodySizeHalf: halfPoints(style.bodySize),
    // 行距按编辑器 CSS 换算成绝对 twips（lineHeight × 字号 px，1px = 15 twips），
    // 全部配合 AT_LEAST 使用。AUTO 是「单倍行距的倍数」，会把字体自身的度量
    // （雅黑约 1.32em）再乘一遍，1.75 倍在 Word 里相当于编辑器的 2.1 倍以上。
    paragraphLine: Math.max(20, Math.round(style.lineHeight * style.bodySize * 15)),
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
