// Word 导出用的样式令牌。
//
// Word 没有 CSS：颜色、背景、字体、字号与行高必须在生成 docx 时写成显式样式。
// 这里把当前主题实际算出来的 computed 值读出来交给主进程（页面背景与 PDF 的
// @page 背景一致，文字与底纹配色同主题；代码块/表格等组件底色单独着色保证对比度）。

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

/**
 * 编辑器正文的字体/字号/行高，以及六级标题、代码块、行内代码的计算值。
 *
 * 主题可以直接在 `#editor .cm-content` 或 `.cm-md-*` 类上写规则，所以不能只看变量：
 * 用一根不可见的 `.cm-content` 容器装探针元素，读到什么就是 PDF 打印时的真实字号与行高。
 * 源码模式下 `.cm-content` 会被等宽字体规则接管，读取期间临时摘掉 `source-mode` 并在
 * finally 还原（同一帧内完成，不会画到屏幕上）。
 */
function editorTypography(backgroundHex: string) {
  const editor = document.getElementById('editor')
  const fallbackBody = {
    fontStack: getComputedStyle(document.body).fontFamily,
    monoStack: '',
    bodySize: 16,
    lineHeight: 1.75,
    headingScales: undefined as number[] | undefined,
    headingLineHeights: undefined as number[] | undefined,
    headingColors: undefined as string[] | undefined,
    codeSizeScale: 0.875,
    codeLineHeightRatio: 1.6,
    inlineCodeSizeScale: 0.875,
    inlineCodeColor: undefined as string | undefined,
  }
  if (!editor) return fallbackBody

  const probe = document.createElement('div')
  probe.className = 'cm-content'
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = 'position:absolute;left:-20000px;top:0;width:600px;height:0;visibility:hidden;pointer-events:none;overflow:visible'
  const addChild = (className: string, tag = 'div', text = 'Aa中') => {
    const el = document.createElement(tag)
    el.className = className
    el.textContent = text
    probe.appendChild(el)
    return el
  }
  const headingProbes = [1, 2, 3, 4, 5, 6].map((n) => addChild(`cm-line cm-md-atxheading${n}`))
  const codeProbe = addChild('cm-md-codeblock cm-md-codeblock-first cm-md-codeblock-last')
  const inlineLine = addChild('cm-line', 'div', '')
  const inlineProbe = document.createElement('span')
  inlineProbe.className = 'cm-md-inlinecode'
  inlineProbe.textContent = 'Aa'
  inlineLine.appendChild(inlineProbe)

  const body = document.body
  const sourceMode = body.classList.contains('source-mode')
  if (sourceMode) body.classList.remove('source-mode')
  try {
    editor.appendChild(probe)
    const computed = getComputedStyle(probe)
    const fontStack = computed.fontFamily
    const fontSizePx = Number.parseFloat(computed.fontSize)
    const lineHeightPx = Number.parseFloat(computed.lineHeight)
    const bodySize = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 16
    const lineHeight = Number.isFinite(lineHeightPx) && lineHeightPx > 0 ? lineHeightPx / bodySize : 1.75

    const headingScales: number[] = []
    const headingLineHeights: number[] = []
    const headingColors: string[] = []
    let headingsOk = true
    headingProbes.forEach((el, i) => {
      const cs = getComputedStyle(el)
      const size = Number.parseFloat(cs.fontSize)
      const lh = Number.parseFloat(cs.lineHeight)
      if (Number.isFinite(size) && size > 0 && Number.isFinite(lh) && lh > 0) {
        headingScales.push(size / bodySize)
        headingLineHeights.push(lh / size)
        headingColors.push(painted(cs.color, backgroundHex) ?? '24292F')
      } else {
        headingsOk = false
        headingScales.push([2, 1.5, 1.25, 1, 1, 1][i]!)
        headingLineHeights.push([1.25, 1.3, 1.4, 1.5, 1.5, 1.5][i]!)
        headingColors.push('24292F')
      }
    })

    const codeCs = getComputedStyle(codeProbe)
    const codeFontPx = Number.parseFloat(codeCs.fontSize)
    const codeLinePx = Number.parseFloat(codeCs.lineHeight)
    const codeSizeScale = Number.isFinite(codeFontPx) && codeFontPx > 0 ? codeFontPx / bodySize : 0.875
    const codeLineHeightRatio = Number.isFinite(codeLinePx) && codeLinePx > 0 && codeFontPx > 0
      ? codeLinePx / codeFontPx
      : 1.6

    const inlineCs = getComputedStyle(inlineProbe)
    const inlineFontPx = Number.parseFloat(inlineCs.fontSize)
    const inlineCodeSizeScale = Number.isFinite(inlineFontPx) && inlineFontPx > 0 ? inlineFontPx / bodySize : codeSizeScale
    const inlineCodeColor = painted(inlineCs.color, backgroundHex) ?? undefined

    return {
      fontStack,
      monoStack: codeCs.fontFamily,
      bodySize,
      lineHeight,
      headingScales: headingsOk ? headingScales : undefined,
      headingLineHeights: headingsOk ? headingLineHeights : undefined,
      headingColors: headingsOk ? headingColors : undefined,
      codeSizeScale,
      codeLineHeightRatio,
      inlineCodeSizeScale,
      inlineCodeColor,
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
  const palette: Palette = {
    text: color(token('--text-color'), LIGHT.text),
    secondaryText: color(token('--text-secondary') || token('--text-muted'), LIGHT.secondaryText),
    link: color(token('--link-color'), LIGHT.link),
    inlineCodeBackground: painted(token('--code-bg'), background) ?? LIGHT.inlineCodeBackground,
    codeBlockBackground: painted(token('--code-block-bg'), background) ?? LIGHT.codeBlockBackground,
    codeBlockText: color(token('--code-block-text') || token('--text-color'), LIGHT.codeBlockText),
    highlightBackground: painted(token('--highlight-bg'), background) ?? LIGHT.highlightBackground,
    blockquoteBorder: color(token('--blockquote-border'), LIGHT.blockquoteBorder),
    blockquoteBackground: token('--blockquote-bg') ? painted(token('--blockquote-bg'), background) : null,
    border: color(token('--border-color'), LIGHT.border),
    tableHeaderBackground: painted(token('--table-header-bg'), background) ?? LIGHT.tableHeaderBackground,
  }

  const typography = editorTypography(background)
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
    codeSizeScale: typography.codeSizeScale,
    codeLineHeightRatio: typography.codeLineHeightRatio,
    inlineCodeSizeScale: typography.inlineCodeSizeScale,
    strongColor: strongToken ? color(strongToken, palette.text) : undefined,
    inlineCodeColor: typography.inlineCodeColor,
  }
}
