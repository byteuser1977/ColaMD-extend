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
  'ui-monospace', 'ui-rounded', 'cursive', 'fantasy', 'emoji', 'math', 'fangsong',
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

interface LocalFontCaps {
  installed: boolean
  latin: boolean
  cjk: boolean
}

const localFontCapsCache = new Map<string, LocalFontCaps>()
const sleepMs = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/**
 * 从样式表收集纯 local() 的 @font-face 虚拟别名（如 PinkScript Latin → Inter/Barlow/Arial…）。
 * Word 不读 CSS 的 @font-face，别名写进 docx 没有意义；带 url() 的远程字体规则不展开，
 * 留给 local() 探针判断用户 OS 是否实际安装了同名实体字体。
 */
function localAliasFaces(): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try { rules = sheet.cssRules } catch { continue }
    if (!rules) continue
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue
      const src = rule.style.getPropertyValue('src')
      if (!src || /\burl\(/.test(src)) continue
      const rawFamily = rule.style.getPropertyValue('font-family').trim().replace(/^["']|["']$/g, '')
      if (!rawFamily) continue
      const locals: string[] = []
      for (const m of src.matchAll(/local\(\s*([^)]+?)\s*\)/g)) {
        const name = m[1]!.trim().replace(/^["']|["']$/g, '').trim()
        if (name) locals.push(name)
      }
      if (!locals.length) continue
      const key = rawFamily.toLowerCase()
      map.set(key, [...(map.get(key) ?? []), ...locals])
    }
  }
  return map
}

function expandFontCandidates(stack: string, aliases: Map<string, string[]>, depth = 0): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (name: string) => {
    const k = name.toLowerCase()
    if (!seen.has(k)) { seen.add(k); out.push(name) }
  }
  for (const raw of splitFontList(stack)) {
    const quoted = (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
    const lowerRaw = raw.toLowerCase()
    if (!quoted && lowerRaw === 'fangsong') { add('FangSong'); continue }
    if (!quoted && GENERIC_KEYWORDS.has(lowerRaw)) continue
    const name = (quoted ? raw.slice(1, -1) : raw).trim()
    const lower = name.toLowerCase()
    if (!name || lower.startsWith('-') || lower.startsWith('ui-') || lower === 'blinkmacsystemfont') continue
    const locals = depth < 3 ? aliases.get(lower) : undefined
    if (locals?.length) {
      for (const sub of expandFontCandidates(locals.map((l) => `"${l}"`).join(', '), aliases, depth + 1)) add(sub)
    } else {
      add(name)
    }
  }
  return out
}

/**
 * 用一次性的私有 @font-face（src: local("...")）探测 OS 真实安装的字体。
 *
 * 为什么不直接测 family 名：canvas/document.fonts 会命中 @font-face 的 url() 网络字体或
 * local() 别名，且网络字体没加载完时测宽不稳定。用 src: local(name) 强制只查 OS 本地字体，
 * 再 await document.fonts.load 完成后，用不存在的字体名作基线测拉丁与 CJK 字宽是否来自它。
 */
async function probeLocalFonts(names: string[]): Promise<Map<string, LocalFontCaps>> {
  const result = new Map<string, LocalFontCaps>()
  const missing: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const hit = localFontCapsCache.get(key)
    if (hit) result.set(key, hit)
    else missing.push(name)
  }
  if (!missing.length || !document.fonts) return result

  const style = document.createElement('style')
  style.setAttribute('data-colamd-font-probe', '1')
  const refPool = ['Georgia', 'Courier New', 'Times New Roman', 'Consolas', 'SimSun', 'Microsoft YaHei', 'Songti SC', 'PingFang SC']
  let refIdx = 0
  const refAlias = (family: string) => {
    const alias = `__colamd_ref_${refIdx++}__`
    style.textContent += `@font-face { font-family: "${alias}"; src: local("${family}"); }\n`
    return alias
  }
  // 双参考判别：X 若覆盖样本，全部用 X 绘制（与参考 A/B 无关）→ 两次哈希相等；缺字才会分别落到 A/B。
  const latinPairNames = [['Georgia', 'Courier New'], ['Times New Roman', 'Consolas']]
  const cjkPairNames = [['SimSun', 'Microsoft YaHei'], ['Songti SC', 'PingFang SC']]
  const refAliases = new Map<string, string>()
  for (const fam of refPool) if (!refAliases.has(fam)) refAliases.set(fam, refAlias(fam))

  const aliases = missing.map((name, i) => {
    const alias = `__colamd_local_${i}__`
    const clean = name.replace(/["\\]/g, '')
    style.textContent += `@font-face { font-family: "${alias}"; src: local("${clean}"); }\n`
    return { name, key: name.toLowerCase(), alias }
  })
  let timedOut = false
  try {
    document.head.appendChild(style)
    const loadOnce = async (alias: string) => {
      try {
        const loaded = await Promise.race([
          document.fonts.load(`64px "${alias}"`, 'Aa中文'),
          sleepMs(4000).then(() => { timedOut = true; return null }),
        ])
        return Array.isArray(loaded) && loaded.length > 0
      } catch {
        return false
      }
    }
    const loadOne = async (alias: string) => (await loadOnce(alias)) || (await loadOnce(alias))
    const loadedFlags = await Promise.all(aliases.map((a) => loadOne(a.alias)))
    await Promise.all(Array.from(refAliases.values()).map(loadOne))

    const canvas = document.createElement('canvas')
    canvas.width = 1200
    canvas.height = 96
    const ctx = canvas.getContext('2d')
    const hashOf = (fontStack: string, sample: string): number => {
      if (!ctx) return 0
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#000'
      ctx.textBaseline = 'top'
      ctx.font = `64px ${fontStack}`
      ctx.fillText(sample, 2, 4)
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      let h = 2166136261
      for (let p = 3; p < data.length; p += 4) {
        h ^= data[p]!
        h = Math.imul(h, 16777619)
      }
      return h >>> 0
    }
    const latinSample = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklm0123456789'
    const cjkSample = '中文汉字测试仿宋黑体宋體寫作標題'
    const pickPair = (pairs: string[][], sample: string) => {
      for (const [pa, pb] of pairs) {
        const a = refAliases.get(pa!)
        const b = refAliases.get(pb!)
        if (!a || !b) continue
        const ha = hashOf(`"${a}"`, sample)
        const hb = hashOf(`"${b}"`, sample)
        if (ha !== hb) return { a, b }
      }
      return null
    }
    const latinPair = pickPair(latinPairNames, latinSample)
    const cjkPair = pickPair(cjkPairNames, cjkSample)

    aliases.forEach(({ key, alias }, i) => {
      const loadedOk = loadedFlags[i] === true
      const covers = (pair: { a: string; b: string } | null, sample: string) => {
        if (!pair) return loadedOk
        const ha = hashOf(`"${alias}", "${pair.a}"`, sample)
        const hb = hashOf(`"${alias}", "${pair.b}"`, sample)
        return ha === hb
      }
      const latin = loadedOk && covers(latinPair, latinSample)
      const cjk = loadedOk && covers(cjkPair, cjkSample)
      const caps: LocalFontCaps = { installed: loadedOk && (latin || cjk), latin, cjk }
      result.set(key, caps)
      if (!timedOut) localFontCapsCache.set(key, caps)
    })
  } catch {
    for (const name of missing) {
      if (!result.has(name.toLowerCase())) result.set(name.toLowerCase(), { installed: false, latin: false, cjk: false })
    }
  } finally {
    style.remove()
  }
  return result
}

/**
 * Word 中英文字体统一规则：把 CSS 字体栈转成 Word 的「西文 + 中文」双槽字体栈。
 *
 * 1. 展开纯 local() 的 @font-face 别名，裸 fangsong 通用关键字映射为 FangSong；
 * 2. 只保留本机 OS 实际安装的实体字体（src: local() 探针验证），并按字形覆盖区分拉丁与 CJK；
 * 3. 各自按原栈顺序回退：西文槽取第一个本机且覆盖拉丁字形的字体，中文槽取第一个本机且覆盖
 *    CJK 字形的字体。返回 "拉丁字体", "中文字体" 给主进程拆成 w:ascii 与 w:eastAsia。
 */
async function resolveWordFontStack(stack: string): Promise<string> {
  const expanded = expandFontCandidates(stack, localAliasFaces())
  const caps = await probeLocalFonts(expanded)
  const capOf = (name: string) => caps.get(name.toLowerCase())
  const latin = expanded.find((n) => { const c = capOf(n); return c?.installed && c.latin })
  const cjk = expanded.find((n) => { const c = capOf(n); return c?.installed && c.cjk })
  if (latin && cjk) return latin === cjk ? `"${latin}"` : `"${latin}", "${cjk}"`
  if (latin) return `"${latin}"`
  if (cjk) return `"${cjk}"`
  return ''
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
async function editorTypography(backgroundHex: string): Promise<EditorTypography> {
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
    const rawBodyFontStack = computed.fontFamily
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
      headingFontStacks.push(cs.fontFamily)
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
    const rawQuoteFontStack = quoteCs.fontFamily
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

    // 同步 DOM 读取全部完成后再解析字体：按栈序把纯 local() 别名展开并用 OS 本地探针验证，
    // 拉丁槽与中文槽分别取第一个本机已安装且字形覆盖匹配的字体。
    const fontStack = await resolveWordFontStack(rawBodyFontStack)
    const monoStack = await resolveWordFontStack(codeCs.fontFamily)
    const resolvedHeadingFontStacks: string[] = []
    for (const rawStack of headingFontStacks) resolvedHeadingFontStacks.push(await resolveWordFontStack(rawStack))
    const quoteFontStack = await resolveWordFontStack(rawQuoteFontStack)

    return {
      fontStack,
      monoStack,
      bodySize,
      lineHeight,
      headingScales: headingsOk ? headingScales : undefined,
      headingLineHeights: headingsOk ? headingLineHeights : undefined,
      headingColors: headingsOk ? headingColors : undefined,
      headingFontStacks: resolvedHeadingFontStacks,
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
export async function readDocxStyle() {
  const computed = getComputedStyle(document.body)
  const token = (name: string): string => computed.getPropertyValue(name).trim()

  // 与 PDF 的 @page { background: bodyBg } 同一来源：取 body 的实际背景色。
  // 页面底色跟随主题后，正文/标题/代码颜色也用主题自己的配色，暗色主题才不会深底深字。
  const background = painted(computed.backgroundColor) ?? color(token('--bg-color'), 'FFFFFF')
  const typography = await editorTypography(background)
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
