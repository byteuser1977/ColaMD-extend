// Word 导出用的样式令牌。
//
// Word 没有 CSS：颜色、背景、字体、字号与行高必须在生成 docx 时写成显式样式。
// 这里把当前主题实际算出来的 computed 值读出来交给主进程。桌面 PDF 打印的就是
// 编辑器窗口本身（.cm-content + .cm-md-*），所以探针直接挂在 #editor 下的隐藏
// .cm-content 里，读到什么行高/字号/颜色，PDF 和 Word 就是同一套。

export interface DocxBorderToken {
  style: 'single' | 'double' | 'dashed' | 'dotted' | 'none'
  size: number
  color: string
}

/** 主题色板。字段与 preload 的 DocxStyle 对齐，调用处的类型检查会兜底。 */
interface Palette {
  text: string
  secondaryText: string
  link: string
  inlineCodeBackground: string
  codeBlockBackground: string
  codeBlockText: string
  highlightBackground: string
  blockquoteBorder: string
  blockquoteBackground: string | null
  border: string
  tableHeaderBackground: string
}

/** 与 themes/light.css 一致。颜色一律不带 `#`，方便直接写进 docx。 */
const LIGHT: Palette = {
  text: '24292F',
  secondaryText: '656D76',
  link: '0969DA',
  inlineCodeBackground: 'EFF1F3',
  codeBlockBackground: 'F6F8FA',
  codeBlockText: '24292F',
  highlightBackground: 'FFF3BF',
  blockquoteBorder: 'D0D7DE',
  blockquoteBackground: null,
  border: 'D0D7DE',
  tableHeaderBackground: 'F6F8FA',
}

/** 把一个 CSS 颜色按浏览器的方式合成到底色上（默认白纸），返回不带 `#` 的十六进制。 */
function painted(value: string, underlayHex?: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'transparent') return null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d')
    if (!context) return null
    context.fillStyle = underlayHex ? `#${underlayHex}` : '#ffffff'
    context.fillRect(0, 0, 1, 1)
    // 无效值会被浏览器忽略，fillStyle 保持上一次赋值；用一个哨兵值区分。
    context.fillStyle = '#010203'
    context.fillStyle = trimmed
    if (context.fillStyle === '#010203' && trimmed.toLowerCase() !== '#010203') return null
    context.fillRect(0, 0, 1, 1)
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data
    return [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('').toUpperCase()
  } catch {
    return null
  }
}

function color(value: string, fallback: string): string {
  return painted(value) ?? fallback
}

function positivePx(raw: string): number | null {
  const px = Number.parseFloat(raw)
  return Number.isFinite(px) && px > 0 ? px : null
}

function nonNegativePx(raw: string): number {
  const px = Number.parseFloat(raw)
  return Number.isFinite(px) && px >= 0 ? px : 0
}

function lineTwips(cs: CSSStyleDeclaration): number | undefined {
  const px = positivePx(cs.lineHeight)
  return px !== null ? Math.max(20, Math.round(px * 15)) : undefined
}

function sizeScale(cs: CSSStyleDeclaration, bodySize: number): number | undefined {
  const px = positivePx(cs.fontSize)
  return px !== null && bodySize > 0 ? px / bodySize : undefined
}

function borderToken(cs: CSSStyleDeclaration, side: 'Top' | 'Right' | 'Bottom' | 'Left', underlayHex: string): DocxBorderToken {
  const lower = side.toLowerCase()
  const rawStyle = cs.getPropertyValue(`border-${lower}-style`).trim()
  const widthPx = positivePx(cs.getPropertyValue(`border-${lower}-width`)) ?? 0
  const isNone = rawStyle === 'none' || rawStyle === 'hidden' || widthPx === 0
  const style = isNone
    ? 'none'
    : rawStyle === 'double' || rawStyle === 'dashed' || rawStyle === 'dotted'
      ? rawStyle
      : 'single'
  const borderColor = painted(cs.getPropertyValue(`border-${lower}-color`), underlayHex) ?? 'D0D7DE'
  return {
    style,
    // Word w:sz 单位是 1/8 pt，1px = 0.75pt = 6 个单位。
    size: isNone ? 0 : Math.max(2, Math.round(widthPx * 6)),
    color: borderColor,
  }
}

function marginsTwips(cs: CSSStyleDeclaration): { top: number; bottom: number; left: number; right: number } {
  return {
    top: Math.round(nonNegativePx(cs.paddingTop) * 15),
    bottom: Math.round(nonNegativePx(cs.paddingBottom) * 15),
    left: Math.round(nonNegativePx(cs.paddingLeft) * 15),
    right: Math.round(nonNegativePx(cs.paddingRight) * 15),
  }
}

function alignToken(value: string): string {
  return value === 'center' || value === 'right' || value === 'justify' ? value : 'left'
}

const GENERIC_KEYWORDS = new Set([
  'serif', 'sans-serif', 'monospace', 'system-ui', 'ui-sans-serif', 'ui-serif',
  'ui-monospace', 'ui-rounded', 'cursive', 'fantasy', 'emoji', 'math',
])

function splitFontList(stack: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote = ''
  for (const ch of stack) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
    } else if (ch === ',') {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const fontAvailabilityCache = new Map<string, boolean>()
let fontProbeCanvas: HTMLCanvasElement | null = null

/**
 * 用 canvas 测量判断字体是否真实可用。
 * 不能用 document.fonts.check：Chromium 对未安装的系统字体会误报 true。
 * 方法：分别搭配 monospace/sans-serif/serif 基线测宽，若三次宽度都与纯基线一致，
 * 说明该 family 没有提供任何字形（浏览器直接落到了基线字体）。
 */
function isFontAvailable(family: string): boolean {
  const cached = fontAvailabilityCache.get(family)
  if (cached !== undefined) return cached
  let ok = false
  try {
    fontProbeCanvas ??= document.createElement('canvas')
    const ctx = fontProbeCanvas.getContext('2d')
    if (!ctx) {
      fontAvailabilityCache.set(family, true)
      return true
    }
    const sample = 'AaMmQq1234567890中文字体测试仿宋黑体'
    const size = '64px'
    const bases = ['monospace', 'sans-serif', 'serif']
    const baseWidths = bases.map((b) => {
      ctx.font = `${size} ${b}`
      return ctx.measureText(sample).width
    })
    const quoted = `"${family.replace(/"/g, '')}"`
    ok = bases.some((b, i) => {
      ctx.font = `${size} ${quoted}, ${b}`
      return Math.abs(ctx.measureText(sample).width - baseWidths[i]!) > 0.5
    })
  } catch {
    ok = true
  }
  fontAvailabilityCache.set(family, ok)
  return ok
}

/**
 * 模拟浏览器回退：从 computed font-family 里筛出本机（含已加载 @font-face）实际存在的字体。
 *
 * Word 的 w:ascii / w:eastAsia 每槽只能写一个字体名，不像 CSS 能沿栈逐个回退。
 * 若把未安装的 "Heiti TC" / "Noto Serif SC" 原样写进 Word，整段都会退化成 Word 默认字体；
 * 过滤后栈首就是浏览器预览真正用到的那个字体。
 * 另注意 Chrome 会把 "Fangsong" 序列化成不带引号的 CSS 通用关键字 fangsong，这里映射为 FangSong。
 */
function availableFontStack(stack: string): string {
  const resolved: string[] = []
  for (const raw of splitFontList(stack)) {
    const lowerRaw = raw.toLowerCase()
    const quoted = (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
    if (!quoted && lowerRaw === 'fangsong') {
      if (!resolved.includes('FangSong')) resolved.push('FangSong')
      continue
    }
    if (!quoted && GENERIC_KEYWORDS.has(lowerRaw)) continue
    const name = (quoted ? raw.slice(1, -1) : raw).trim()
    const lower = name.toLowerCase()
    if (!name || lower.startsWith('-') || lower.startsWith('ui-') || lower === 'blinkmacsystemfont') continue
    if (isFontAvailable(name) && !resolved.includes(name)) resolved.push(name)
  }
  return resolved.map((name) => `"${name}"`).join(', ')
}

interface EditorTypography {
  fontStack: string
  monoStack: string
  bodySize: number
  lineHeight: number
  headingScales?: number[]
  headingLineHeights?: number[]
  headingColors?: string[]
  headingFontStacks?: string[]
  headingAligns?: string[]
  headingBorderBottoms?: (DocxBorderToken | null)[]
  headingSpaceBeforePx?: number[]
  headingSpaceAfterPx?: number[]
  codeSizeScale: number
  codeLineHeightRatio: number
  inlineCodeSizeScale: number
  inlineCodeColor?: string
  inlineCodeBackground?: string
  strongColor?: string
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
  quoteBorder?: string
  quoteBackground?: string
  tableCellLineTwips?: number
  tableCellSizeScale?: number
  tableHeaderSizeScale?: number
  tableHeaderBorderBottom?: DocxBorderToken | null
  tableBorders?: NonNullable<EditorTypographyTableBorders>
  tableHeaderBackground?: string
  tableCellMarginsTwips?: { top: number; bottom: number; left: number; right: number }
  tableHeaderMarginsTwips?: { top: number; bottom: number; left: number; right: number }
  tableVerticalAlign?: string
}

interface EditorTypographyTableBorders {
  top: DocxBorderToken
  bottom: DocxBorderToken
  left: DocxBorderToken
  right: DocxBorderToken
  insideHorizontal: DocxBorderToken
  insideVertical: DocxBorderToken
}

/**
 * 编辑器正文的字体/字号/行高，以及标题、引用、列表、代码、表格等组件的计算值。
 *
 * 主题可以直接在 `#editor .cm-content` 或 `.cm-md-*` 类上写规则，所以不能只看变量：
 * 用一根不可见的 `.cm-content` 容器装探针元素，读到什么就是 PDF 打印时的真实值。
 * 源码模式下 `.cm-content` 会被等宽字体规则接管，读取期间临时摘掉 `source-mode` 并在
 * finally 还原（同一帧内完成，不会画到屏幕上）。
 */
function editorTypography(backgroundHex: string): EditorTypography {
  const editor = document.getElementById('editor')
  const fallbackBody: EditorTypography = {
    fontStack: getComputedStyle(document.body).fontFamily,
    monoStack: '',
    bodySize: 16,
    lineHeight: 1.75,
    codeSizeScale: 0.875,
    codeLineHeightRatio: 1.6,
    inlineCodeSizeScale: 0.875,
  }
  if (!editor) return fallbackBody

  const probe = document.createElement('div')
  probe.className = 'cm-content'
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = 'position:absolute;left:-20000px;top:0;width:600px;height:0;visibility:hidden;pointer-events:none;overflow:visible'
  const addChild = (parent: HTMLElement, className: string, tag = 'div', text = 'Aa中') => {
    const el = document.createElement(tag)
    el.className = className
    el.textContent = text
    parent.appendChild(el)
    return el
  }

  const headingProbes = [1, 2, 3, 4, 5, 6].map((n) => addChild(probe, `cm-line cm-md-atxheading${n}`))
  const paragraphProbe = addChild(probe, 'cm-line cm-md-flow-paragraph')
  const listProbe = addChild(probe, 'cm-line cm-md-li cm-md-li-unordered cm-md-li-0')
  const quoteProbe = addChild(probe, 'cm-line cm-md-blockquote')
  const codeProbe = addChild(probe, 'cm-md-codeblock cm-md-codeblock-first cm-md-codeblock-last')
  const strongLine = addChild(probe, 'cm-line')
  addChild(strongLine, 'cm-md-strong', 'span', 'Aa')
  const inlineLine = addChild(probe, 'cm-line', 'div', '')
  const inlineProbe = addChild(inlineLine, 'cm-md-inlinecode', 'span', 'Aa')

  // 编辑器表格是 div.cm-md-table-widget（display: table）+ 行/格类名，不是原生 table/td。
  // 表头行带 cm-md-table-header，第 0 列带 data-column="0" 才有左边框，边框都画在格上。
  const tableWidget = addChild(probe, 'cm-md-table-widget', 'div', '')
  const makeTableRow = (extraClass: string) => {
    const row = addChild(tableWidget, `cm-line cm-md-table-row${extraClass ? ` ${extraClass}` : ''}`)
    const c0 = addChild(row, 'cm-md-table-cell', 'span', 'Aa')
    c0.setAttribute('data-column', '0')
    const c1 = addChild(row, 'cm-md-table-cell', 'span', 'Bb')
    c1.setAttribute('data-column', '1')
    return { row, c0, c1 }
  }
  const headerTableRow = makeTableRow('cm-md-table-header')
  const dataTableRow = makeTableRow('')
  const lastTableRow = makeTableRow('cm-md-table-last')

  const body = document.body
  const sourceMode = body.classList.contains('source-mode')
  if (sourceMode) body.classList.remove('source-mode')
  try {
    editor.appendChild(probe)
    const computed = getComputedStyle(probe)
    const fontStack = availableFontStack(computed.fontFamily)
    const bodySize = positivePx(computed.fontSize) ?? 16
    const lineHeightPx = positivePx(computed.lineHeight)
    const lineHeight = lineHeightPx !== null ? lineHeightPx / bodySize : 1.75

    const headingScales: number[] = []
    const headingLineHeights: number[] = []
    const headingColors: string[] = []
    const headingFontStacks: string[] = []
    const headingAligns: string[] = []
    const headingBorderBottoms: (DocxBorderToken | null)[] = []
    const headingSpaceBeforePx: number[] = []
    const headingSpaceAfterPx: number[] = []
    let headingsOk = true
    headingProbes.forEach((el, i) => {
      const cs = getComputedStyle(el)
      const size = positivePx(cs.fontSize)
      const lh = positivePx(cs.lineHeight)
      if (size !== null && lh !== null) {
        headingScales.push(size / bodySize)
        headingLineHeights.push(lh / size)
        headingColors.push(painted(cs.color, backgroundHex) ?? '24292F')
      } else {
        headingsOk = false
        headingScales.push([2, 1.5, 1.25, 1, 1, 1][i]!)
        headingLineHeights.push([1.25, 1.3, 1.4, 1.5, 1.5, 1.5][i]!)
        headingColors.push('24292F')
      }
      headingFontStacks.push(availableFontStack(cs.fontFamily))
      headingAligns.push(alignToken(cs.textAlign))
      const hb = borderToken(cs, 'Bottom', backgroundHex)
      headingBorderBottoms.push(hb.style === 'none' ? null : hb)
      headingSpaceBeforePx.push(nonNegativePx(cs.paddingTop))
      headingSpaceAfterPx.push(nonNegativePx(cs.paddingBottom))
    })

    const codeCs = getComputedStyle(codeProbe)
    const codeFontPx = positivePx(codeCs.fontSize)
    const codeLinePx = positivePx(codeCs.lineHeight)
    const codeSizeScale = codeFontPx !== null ? codeFontPx / bodySize : 0.875
    const codeLineHeightRatio = codeLinePx !== null && codeFontPx !== null ? codeLinePx / codeFontPx : 1.6

    const inlineCs = getComputedStyle(inlineProbe)
    const inlineFontPx = positivePx(inlineCs.fontSize)
    const inlineCodeSizeScale = inlineFontPx !== null ? inlineFontPx / bodySize : codeSizeScale
    const inlineCodeColor = painted(inlineCs.color, backgroundHex) ?? undefined
    const inlineBgRaw = inlineCs.backgroundColor.trim()
    const inlineCodeBackground = inlineBgRaw && inlineBgRaw !== 'rgba(0, 0, 0, 0)'
      ? painted(inlineBgRaw, backgroundHex) ?? undefined
      : undefined

    const strongCs = getComputedStyle(strongLine.firstElementChild as HTMLElement)
    const strongColor = painted(strongCs.color, backgroundHex) ?? undefined

    const paraCs = getComputedStyle(paragraphProbe)
    const paragraphGapPx = positivePx(paraCs.paddingTop) ?? undefined
    const textIndentPx = positivePx(paraCs.textIndent) ?? undefined

    const listCs = getComputedStyle(listProbe)
    const listLineTwips = lineTwips(listCs)
    const listSizeScale = sizeScale(listCs, bodySize)

    const quoteCs = getComputedStyle(quoteProbe)
    const quoteLineTwips = lineTwips(quoteCs)
    const quoteSizeScale = sizeScale(quoteCs, bodySize)
    const quoteColor = painted(quoteCs.color, backgroundHex) ?? undefined
    const quoteItalic = quoteCs.fontStyle === 'italic'
    const quoteFontStack = availableFontStack(quoteCs.fontFamily)
    const quoteBorderLeftPx = positivePx(quoteCs.borderLeftWidth)
    const quoteBorderSize = quoteBorderLeftPx !== null && quoteCs.borderLeftStyle !== 'none'
      ? Math.max(2, Math.round(quoteBorderLeftPx * 6))
      : undefined
    const quoteBorder = painted(quoteCs.borderLeftColor, backgroundHex) ?? undefined
    const quoteIndentTwips = Math.round(nonNegativePx(quoteCs.paddingLeft) * 15)
    const quotePseudoBg = getComputedStyle(quoteProbe, '::before').backgroundColor.trim()
    const quoteBackground = quotePseudoBg && quotePseudoBg !== 'rgba(0, 0, 0, 0)'
      ? painted(quotePseudoBg, backgroundHex) ?? undefined
      : undefined

    const thCellCs = getComputedStyle(headerTableRow.c0)
    const tdCell0Cs = getComputedStyle(dataTableRow.c0)
    const tdCell1Cs = getComputedStyle(dataTableRow.c1)
    const lastCellCs = getComputedStyle(lastTableRow.c0)
    const headerAfterBg = getComputedStyle(headerTableRow.row, '::after').backgroundColor.trim()
    const tableHeaderBackground = headerAfterBg && headerAfterBg !== 'rgba(0, 0, 0, 0)'
      ? painted(headerAfterBg, backgroundHex) ?? undefined
      : (painted(thCellCs.backgroundColor, backgroundHex) ?? undefined)
    const headerBottom = borderToken(thCellCs, 'Bottom', backgroundHex)
    const vaRaw = tdCell0Cs.verticalAlign

    return {
      fontStack,
      monoStack: availableFontStack(codeCs.fontFamily),
      bodySize,
      lineHeight,
      headingScales: headingsOk ? headingScales : undefined,
      headingLineHeights: headingsOk ? headingLineHeights : undefined,
      headingColors: headingsOk ? headingColors : undefined,
      headingFontStacks,
      headingAligns,
      headingBorderBottoms,
      headingSpaceBeforePx,
      headingSpaceAfterPx,
      codeSizeScale,
      codeLineHeightRatio,
      inlineCodeSizeScale,
      inlineCodeColor,
      inlineCodeBackground,
      strongColor,
      paragraphGapPx,
      textIndentPx,
      listLineTwips,
      listSizeScale,
      quoteLineTwips,
      quoteSizeScale,
      quoteColor,
      quoteItalic,
      quoteFontStack,
      quoteBorderSize,
      quoteIndentTwips,
      quoteBorder,
      quoteBackground,
      tableCellLineTwips: lineTwips(tdCell0Cs),
      tableCellSizeScale: sizeScale(tdCell0Cs, bodySize),
      tableHeaderSizeScale: sizeScale(thCellCs, bodySize),
      tableHeaderBorderBottom: headerBottom.style === 'none' ? null : headerBottom,
      tableBorders: {
        top: borderToken(thCellCs, 'Top', backgroundHex),
        bottom: borderToken(lastCellCs, 'Bottom', backgroundHex),
        left: borderToken(tdCell0Cs, 'Left', backgroundHex),
        right: borderToken(tdCell1Cs, 'Right', backgroundHex),
        insideHorizontal: borderToken(tdCell0Cs, 'Bottom', backgroundHex),
        insideVertical: borderToken(tdCell0Cs, 'Right', backgroundHex),
      },
      tableHeaderBackground,
      tableCellMarginsTwips: marginsTwips(tdCell0Cs),
      tableHeaderMarginsTwips: marginsTwips(thCellCs),
      tableVerticalAlign: vaRaw === 'middle' ? 'center' : vaRaw === 'bottom' ? 'bottom' : 'top',
    }
  } catch {
    return fallbackBody
  } finally {
    probe.remove()
    if (sourceMode) body.classList.add('source-mode')
  }
}

/** 读出当前主题的 Word 样式：页面背景、调色板、字体、字号与行高都跟当前预览保持一致。 */
export function readDocxStyle() {
  const computed = getComputedStyle(document.body)
  const token = (name: string): string => computed.getPropertyValue(name).trim()

  // 与 PDF 的 @page { background: bodyBg } 同一来源：取 body 的实际背景色。
  // 页面底色跟随主题后，正文/标题/代码颜色也用主题自己的配色，暗色主题才不会深底深字。
  const background = painted(computed.backgroundColor) ?? color(token('--bg-color'), 'FFFFFF')
  const typography = editorTypography(background)
  const palette: Palette = {
    text: color(token('--text-color'), LIGHT.text),
    secondaryText: color(token('--text-secondary') || token('--text-muted'), LIGHT.secondaryText),
    link: color(token('--link-color'), LIGHT.link),
    inlineCodeBackground: typography.inlineCodeBackground ?? painted(token('--code-bg'), background) ?? LIGHT.inlineCodeBackground,
    codeBlockBackground: painted(token('--code-block-bg'), background) ?? LIGHT.codeBlockBackground,
    codeBlockText: color(token('--code-block-text') || token('--text-color'), LIGHT.codeBlockText),
    highlightBackground: painted(token('--highlight-bg'), background) ?? LIGHT.highlightBackground,
    blockquoteBorder: typography.quoteBorder ?? color(token('--blockquote-border'), LIGHT.blockquoteBorder),
    blockquoteBackground: typography.quoteBackground ?? (token('--blockquote-bg') ? painted(token('--blockquote-bg'), background) : null),
    border: color(token('--border-color'), LIGHT.border),
    tableHeaderBackground: typography.tableHeaderBackground ?? painted(token('--table-header-bg'), background) ?? LIGHT.tableHeaderBackground,
  }

  const strongToken = token('--doc-strong-color')
  return {
    ...palette,
    background,
    bodyFontStack: typography.fontStack,
    monoFontStack: typography.monoStack || token('--font-mono') || 'Menlo, Consolas, monospace',
    bodySize: typography.bodySize,
    lineHeight: typography.lineHeight,
    headingScales: typography.headingScales,
    headingLineHeights: typography.headingLineHeights,
    headingColors: typography.headingColors,
    headingFontStacks: typography.headingFontStacks,
    headingAligns: typography.headingAligns,
    headingBorderBottoms: typography.headingBorderBottoms,
    headingSpaceBeforePx: typography.headingSpaceBeforePx,
    headingSpaceAfterPx: typography.headingSpaceAfterPx,
    codeSizeScale: typography.codeSizeScale,
    codeLineHeightRatio: typography.codeLineHeightRatio,
    inlineCodeSizeScale: typography.inlineCodeSizeScale,
    strongColor: typography.strongColor ?? (strongToken ? color(strongToken, palette.text) : undefined),
    inlineCodeColor: typography.inlineCodeColor,
    paragraphGapPx: typography.paragraphGapPx,
    textIndentPx: typography.textIndentPx,
    listLineTwips: typography.listLineTwips,
    listSizeScale: typography.listSizeScale,
    quoteLineTwips: typography.quoteLineTwips,
    quoteSizeScale: typography.quoteSizeScale,
    quoteColor: typography.quoteColor,
    quoteItalic: typography.quoteItalic,
    quoteFontStack: typography.quoteFontStack,
    quoteBorderSize: typography.quoteBorderSize,
    quoteIndentTwips: typography.quoteIndentTwips,
    tableCellLineTwips: typography.tableCellLineTwips,
    tableCellSizeScale: typography.tableCellSizeScale,
    tableHeaderSizeScale: typography.tableHeaderSizeScale,
    tableHeaderBorderBottom: typography.tableHeaderBorderBottom,
    tableBorders: typography.tableBorders,
    tableCellMarginsTwips: typography.tableCellMarginsTwips,
    tableHeaderMarginsTwips: typography.tableHeaderMarginsTwips,
    tableVerticalAlign: typography.tableVerticalAlign,
  }
}
