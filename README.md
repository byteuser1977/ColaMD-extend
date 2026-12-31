# ColaMD Extend

> A free, elegant Markdown editor anyone can pick up. No toolbars, no clutter, and the file on disk is always what you see.

**Language / 语言: [English](README.md) · [中文](README_CN.md)** · [Website](https://colamd-extend.traesite.cn/)

ColaMD is an open-source, free, elegant Markdown editor for writing, notes, and documentation. It is built for people who just want to write: no toolbars, no status bar, nothing to configure: just your text and a file list, with a tab strip only when you open a second document.

It offers true WYSIWYG editing, 12 built-in themes, rich-text copy, smart line breaks, search and replace, a document outline, PDF / HTML / Word export, and support for macOS, Windows, and Linux.

Whatever writes the file (an AI agent such as Claude Code or Codex, a script, or another editor), ColaMD shows the new content right away. No reopening, no manual refresh.

**This repository (ColaMD-extend) is an extended fork of [marswaveai/ColaMD](https://github.com/marswaveai/colamd)**, currently based on upstream v2.8.5. Everything upstream offers is here; the fork ports its own features on top, see [Extend Features](#extend-features) and the [porting roadmap](#porting-roadmap-extend).

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Upstream](https://img.shields.io/badge/upstream-v2.8.5-blue)](https://github.com/marswaveai/colamd)
[![GitHub release](https://img.shields.io/github/release/byteuser1977/ColaMD-extend.svg)](https://github.com/byteuser1977/ColaMD-extend/releases)

[Download](#download) | [Features](#features)

---

## Screenshots

<p align="center">
  <img src="docs/images/tasks-en.png" alt="ColaMD showing an interactive task list" width="49%">
  <img src="docs/images/rendering-en.png" alt="ColaMD rendering a table and inline code" width="49%">
</p>

<p align="center"><em>Interactive task lists, and Markdown rendered as you type: headings, links, tables and inline code.</em></p>

## Themes

Twelve built-in themes, six light, six dark, inspired by Bear, Notion, iA Writer, Kindle, Solarized, Nord, Gruvbox, and Dracula. Every one of them is also a standalone CSS file in [`themes/`](themes/), with a guide to [writing your own](themes/README.md) and a commented [template](themes/template.css) to copy.

<p align="center">
  <img src="docs/images/theme-swatches.svg" alt="ColaMD themes" width="92%">
</p>

## Features

- **Always in Sync**: Whenever the file changes on disk (an AI agent, a script, another editor), the editor updates immediately. No reopening, no manual refresh.
- **True WYSIWYG Editing**: Type Markdown and see rich text directly. No split-pane preview.
- **Files & Outline**: Browse Markdown files in the selected folder, or switch to a document outline for focused heading navigation.
- **Source Mode**: Switch to the raw Markdown source whenever you need to inspect or edit it directly. The source is syntax-highlighted in the current theme, and switching modes keeps your caret, undo history and scroll position.
- **Task Lists**: Click checkboxes to complete tasks, or use the keyboard shortcut.
- **Highlights & LaTeX**: Write `==highlighted text==` and render mathematical formulas with KaTeX.
- **Mermaid Diagrams**: Mermaid code blocks render as diagrams, and a diagram wider than the reading column can be zoomed (Ctrl/⌘ + scroll wheel, or the buttons in its corner) and dragged to pan. The renderer is loaded only when a document contains one, and clicking a diagram opens its source.
- **Search & Replace**: Find anything in the current document with ⌘/Ctrl+F, then replace the current match or all matches.
- **Smart Line Breaks**: Single newlines render as line breaks, matching how people and AI tools write Markdown.
- **Rich Text Copy**: Copy content with formatting preserved into WeChat, email, and other rich-text editors.
- **Themes**: Twelve built-in themes for focused writing in light or dark environments.
- **Recent Files & Session Restore**: Jump back to the last 10 documents from the File menu, and reopen where you left off at launch.
- **Editor Font Settings**: Pick any installed system font and size for the editor; your choice wins over theme defaults.
- **Multiple Windows**: Independent editor windows, each with its own save queue and close protection.
- **Save Status Hint**: A quiet titlebar indicator shows unsaved/saved, then fades away.
- **Heading Anchors**: Click intra-document anchor links to jump between headings, CJK included.
- **Version Changelog**: The first launch after an update opens the built-in changelog once, so you can see what changed without repeated prompts.
- **PDF, HTML & Word Export**: Turn your Markdown document into a themed PDF, self-contained HTML, or editable Word document.
- **Image Export**: Share Markdown as one continuous PNG at the desktop or mobile reading width; longer documents continue as numbered pages.
- **Portable Image Paths**: Local images use safe `file://` URLs for display and return to relative paths when saved.
- **Minimal by Design**: No toolbar, no permanent sidebar, no distractions.
- **Cross-Platform**: Available for macOS, Windows, and Linux.

## Extend Features

Built and planned on top of upstream (progress in the [porting roadmap](#porting-roadmap-extend)):

- **Display plugin system**: unified style management for math and Mermaid diagrams, applied consistently to clipboard copy and exports (PDF / HTML / Word)
- **More custom themes**: academic-paper (GB/T 7713), Swiss Design, Forest Ink, Guizang, Pixso Design — shipped as importable theme files, each with Mermaid color adaptation planned
- **i18n completion**: fill the remaining menu and UI coverage on top of upstream language switching
- **Library renderer & theme contract**: `@bytechain.cn/colamd/renderer` ships the 2.x renderer as a browser ESM build (`createColaMDEditor`, `applyTheme`, `setMarkdown`, `ensureAllPluginsRendered`, `buildExportHTML`), so external tools such as theme exporters render with the same editor and CSS as the app. `themes/contract.json` publishes the machine-readable theme contract, and `npx colamd-verify-themes themes/*.css` runs the selector-hit check outside this repository
- **Mobile**: a Capacitor-based Android build is in place: open a `.md` from the system file manager, a native menu that follows the theme, and a phone-width layout. Build an APK with `npm run dist:android`; it lands in `release/`. iOS is not started.

## Branches

| Branch | Purpose |
|--------|---------|
| `main` | Upstream mirror: follows [marswaveai/ColaMD](https://github.com/marswaveai/colamd), no fork commits |
| `extend/2.x` | Main development line: ports develop features onto upstream 2.x (current branch) |
| `develop` | v1.5.2 archive: complete feature reference on the old (1.x) architecture, frozen |
| `release/1.5.2` / `mobile` | Release and mobile backups of the old version, read-only |

## Works with your Markdown workflow

ColaMD does not ask you to change your habits. It works well alongside Obsidian, Typora, VS Code, and other Markdown apps, all sharing the same `.md` files, with each tool doing what it does best.

## Download

> Check the [Extend releases](https://github.com/byteuser1977/ColaMD-extend/releases) for the latest builds; upstream builds live at [marswaveai/ColaMD Releases](https://github.com/marswaveai/colamd/releases).

| Platform | Format |
|----------|--------|
| macOS    | `.dmg` |
| Windows  | `.exe` |
| Linux    | `.AppImage` / `.deb` |

On macOS the community-maintained Homebrew cask follows each release: `brew install --cask colamd`.

## Roadmap

### Porting roadmap (Extend)

develop (v1.5.2) features are built on the old 1.x architecture and cannot be merged directly; they are re-adapted onto the 2.x core in this order:

1. ✅ Custom themes: 5 pure-CSS themes (academic-paper, Swiss Design, Forest Ink, Guizang, Pixso Design) ship with the app under `templates/themes` and are loaded via Theme > Import Theme (no menu registration)
2. Plugin style management: upstream 2.x already ships KaTeX and Mermaid; focus on unified style injection and export adaptation
3. i18n completion: compare with upstream language switching and fill the gaps
4. ✅ npm library build: `dist/lib/colamd-renderer.js` plus `colamd.css` are published through `exports["./renderer"]`; `themes/contract.json` and the `colamd-verify-themes` bin ship in the same package
5. Mobile: Android is usable (system file-manager opening, native menu, phone-width layout, APK produced by `scripts/cap-android.mjs`); iOS is not started

### Upstream roadmap

ColaMD will keep growing as a focused, free Markdown editor:

- v1.1: Live file reload, file associations, drag & drop, themes
- v1.2: New icon
- v1.3: Agent activity indicator, Cmd+click links, rich text copy, smart line breaks, PDF export, theme persistence
- v1.6: Robust live sync: atomic-save (rename) detection, watcher self-recovery, spellcheck off
- v1.6.1: Editable task lists (click / ⌘+Enter), ==highlight== syntax, Markdown cheatsheet
- v1.6.2: Temporarily remove HTML export
- v1.7: Same-directory file list: switch files in place, live updates when agents create/remove files; search (⌘F) + LaTeX (⌘⇧E) from community PR #14
- v1.7.1: Task checkbox click fix, centered SVG checkmark, titlebar file-panel toggle button
- v1.7.2: Playable demo page: Help → 新功能演示 (⌘⇧D), a real directory showcasing each release's features
- v1.7.3: Demo page becomes a cumulative changelog: resources/demo/changelog.md records every release and opens straight into it
- v1.7.4: Community-feedback release: file panel improvements, source mode, HTML export, Windows image paths, and a VS Code integration MVP
- v1.8.0: Portable image paths for Markdown and HTML images, plus editing fixes from community feedback
- v1.8.1: Refined first-launch experience and macOS icon; removed Mermaid rendering so code blocks remain native and editable
- v1.9.0: Word export, desktop and mobile reading-page image export, a document outline, themed PDF pages, and leaner startup loading
- v2.0.0: 1000-star release: Mermaid diagrams return with luminance-aware colors, recent files & session restore, editor font settings, heading anchors, multiple windows, and a save status hint
- v2.0.1: Universal macOS build for Apple silicon and Intel Macs, plus custom-theme restoration, Mermaid render recovery, and Windows updater fixes
- v2.0.2: Resizable file panel (180–420px, remembered) and an outline progress view that highlights the current heading and flashes the landing point after a jump
- v2.3.0: Folders expand in place in the file list, one root and downward, so nested documents are one click away. Plus a round of shell tightening: the tab strip starts on the panel's edge line, resizing the panel lights up the divider itself, long names in the list appear as a hover label instead of scrolling past the icon, and the title-bar controls express state through weight instead of boxes
- v2.8.3-fix1: Upstream v2.8.3's list layout and selection fixes: top-level lists start at the same column as body text, ordered numbers hang in digit-width steps, triple-click selects only the current line, selections in indented lines are drawn against each line's own left edge, and tabs default to twice the width. The extend fork also fixes HTML image paths: relative `<img>` sources inside HTML blocks and inline HTML resolve against the document folder, Word export resolves them before screenshotting, and PDF/slides export waits for images before printing. Published as 2.8.3-fix1 because the 2.8.3 version number was already published and deprecated on npm
- v2.8.2: In-place table editing merged in: click a cell and type instead of exposing the whole table's source, with Tab / Cmd+Enter key bindings and IME composition protection, and per-cell math, colored spans and highlights that no longer pair across column separators; double-click an ordered list number to edit the start value, with continuation indentation aligned to the previous item; the file list gains right-click renaming (#195); fixes for outline navigation and find scrolling in source mode (#189) and empty quote lines leaking `>` (#206); exports hide HTML comments, and Word export fixes paragraph order when a list item starts with a table or code block (#209). The same release fixes slide export page starts, which used to land on the blank line after `---` and get replaced by separator widgets, so multi-page decks collapsed onto one sheet; the presentation's top safe area now lives on the page container at 24px per 1080p for both presentation and export, and section pages align to the top
- v2.8.1: The npm package can launch the app directly. A new `colamd` bin runs `npx @bytechain.cn/colamd [file]`, preferring a local Electron install and falling back to an npx-installed electron@44; the published package now ships the bundled demo documents and theme templates, so Help examples, cheat sheets and importable themes are present; and a startup that exits within seconds prints a hint about security software blocking Electron by process name, along with the `ELECTRON_BIN` workaround
- v2.8.0: List interaction rewritten. List mode now only triggers after a space following the marker, so typing `1.` or `-` and pressing Tab no longer drops you into a list; deleting or replacing the first ordered item renumbers the rest back to `1.` in the same operation; Tab and Shift+Tab move the whole subtree together, including multi-line selections; and the ordered prefix is protected as a unit, with wrapped lines aligned by a hanging indent. Also fixed: typing `-` under a paragraph is no longer mistaken for a Setext heading underline, and fenced code blocks and HTML blocks no longer mis-render. Export gains a missing piece: tables, Mermaid diagrams and block formulas attached directly to the editor root used to fall back to raw Markdown, and now enter the PDF / HTML / Word export fully rendered
- v2.7.13-fix1: Slide export now matches the projector. PDF sheets are 1920×1080 instead of 1280×720, so type sizes and margins scale with the same design space the slideshow uses (body 25.92px, side margins 115.2px, 1.5× overall); export no longer centres every page vertically — only cover, section and closing keep the projector's full-page centring, while other pages start from the top safe area; images and Mermaid diagrams use the same height budget as the slideshow (72vh, or 66vh on figure pages), figure pages regain their 70% image width, and content lines run the full text column instead of being squeezed by the lead/default-page percentages; export now waits for diagrams to finish drawing rather than printing the "Rendering diagram…" placeholder; and the pink-script-dark template theme drops its 1280×720 export calibration
- v2.7.13: Slide layouts. Each page declares its layout and page copy with one header block after `---` (`<!-- slide: cover` on the first line, then `kicker / label / chapter`); eleven layouts ship built in (cover, section, agenda, KPI cards, timeline, steps, card matrix, two-column, figure, quote, closing, after dsh-ppt's role taxonomy), and pages without a layout fall back to a denser article style. See [docs/slides.md](docs/slides.md) for the full configuration guide. The first heading is the page title, the first paragraph after it becomes the lead, and a paragraph just before it is the kicker fallback; covers use an h1 title plus an h2 subtitle. A page can fine-tune with `<!-- slide-css -->` or attach a `<!-- slide-js -->` presentation script (it runs in a sandboxed iframe that cannot touch the editor; PDF export never executes it). The deck is redrawn in a magazine style: full-bleed 16:9 pages, a PPT-sized heading scale, serif headings with monospace chrome, and hairlines instead of color blocks. One `<!-- deck … -->` block at the top configures logo, brand, title and date; chrome stays on covers and section pages and fades only on the closing page, and the logo accepts paths relative to the document. Layout colors read theme variables only, so switching themes reskins every layout; `.cm-md-slide-*`, `.cm-md-page-title` and `.cm-md-page-lead` are a public contract, and the `--slide-*` design tokens let an imported theme CSS define slide titles, sizes and chrome character directly; `resources/templates/slides.md` is the standard template and `resources/demo/slides-demo.md` shows one page per layout
- v2.7.13-rc.1: Maintenance release: export fixes, verification scripts on Windows, and dependency upkeep. The verification scripts now run on Windows (`verify:links` no longer needs a writable system TEMP, `verify:docx` no longer shells out to `npx` or `unzip` — esbuild goes through its JS API, PowerShell Expand-Archive covers docx unpacking, and work dirs live under `node_modules/.cache`); the Word export regains the `noProof` flag lost in the theme-aware rewrite, so code blocks and inline code no longer show spell-check squiggles (#202 regression); and dependency security is cleared: `npm audit` goes from 17 vulnerabilities to 0 — electron 44.11.3 (4 highs), katex 0.19.1 (prototype pollution, formula rendering verified unchanged), @capacitor/cli 8.6.2 (the critical tar chain, Android runtime stays on 6.x), and electron-builder's minimatch chain aligned via overrides. Export fixes ride along: Android PDF export waits for the native print job to finish (explicit A4 attributes, a full-document layout pass, and no diagram zoom controls), so a long document comes out as several pages instead of one; block formulas, tables and diagrams are no longer exported as raw Markdown (the clean-export snapshot ignores the caret, and mobile PDF turns that state on); exported HTML keeps each theme's own colors because strong, inline code, table headers, rules and line height now read per-theme export variables consumed by document.css; Mermaid colors in exported HTML and Word are derived from the page surface rather than the code block, which fixes elegant and bear painting light lines on light paper; and printed or captured output no longer carries the diagram zoom buttons
- v2.7.12: List edge cases from upstream v2.7.12 (typing after leaving a list stays flush left instead of continuing it, `1.` without a trailing space no longer indents early, Backspace before a list item's first character removes the marker cleanly — a task item unwraps its box, an indented item moves up a level — quote-embedded lists support Tab indent, backspace and checkbox clicks), plus the large-document copy fix: drag-selecting in a long document no longer recomputes decorations every frame and copying viewport content completes synchronously (#201). The extend fork also lands its Android fixes: the menu's Open now uses the system file picker on the same native read path as opening a file from the file manager, so a Markdown file actually reaches the editor; and the phone build is single-document — no tab strip — because a phone reads one note at a time
- v2.7.11: Typing feel and coordinate alignment from upstream v2.7.10 / v2.7.11 (`#` becomes a heading only after a space, Enter and Backspace hand off to CodeMirror's commands, list indents halved, clicking below a table no longer lands one row off, diagrams re-measure after they finish drawing), plus four export fixes from the extend fork: inline formulas no longer wrap in exported Word, Mermaid colors in the Word and HTML exports follow the theme, and PDF exports no longer carry the diagram zoom buttons
- v2.7.0: The editor core is rewritten around a single rule: the editor holds the file's bytes, and rendering is a layer drawn on top of them. Characters you never touched can no longer change on save (table delimiter rows and `*`, `$`, `_` used to come back rewritten), long documents export whole instead of one screenful, and images, links, footnotes, inline HTML, Mermaid diagrams, code highlighting, copy buttons and list continuation are all back on the new core
- v2.6.0: Mermaid diagrams are drawn into exported Word documents (light themes follow the theme's own colors; dark themes render light, because Word is a white page), the reading column has three widths in View → Text Width (640 / 780 / 1080, honoured by source mode and by the HTML and PDF exports), unsaved work is copied to `~/.colamd/recovered` before it is discarded, and the tab close button answers a 24×24 target while staying 16×16 on screen
- v2.5.0: The document becomes a slideshow (View → Play Slideshow, ⌘⇧P): one `---` per page, full screen, starting at your caret, with the theme's typography, tables, formulas and diagrams on every slide. The same deck exports as a 16:9 PDF. Empty lines you type are written as blank lines instead of `<br />` tags, and a mixed `---`/`***` document keeps the rule marker it mostly uses
- v2.4.4: YAML frontmatter survives a save byte for byte (opening a note and saving it used to rewrite the block into invalid YAML and overwrite the file), CRLF files stay CRLF, wide tables stop losing their last column in PDF exports, the find panel clears the window controls in the top row, a document opened from outside the app lands in the window you are looking at, and the file list can sit on either side from the View menu
- v2.4.3: The Windows window buttons finally follow the theme. The colour handed to the system was a CSS Color 4 value it cannot parse, so the whole update was rejected and the buttons kept the colours from window creation (a light strip over a black row)
- v2.4.2: Windows refinements to the one row: the system's window buttons are drawn in the row icons' grey instead of the document's ink, and the menu button moves to the row's left end with even spacing on both sides
- v2.4.1: Full screen stops reserving room for traffic lights that are not there; Windows gets a shell of one row instead of three stacked bars, with the menu as the row's fourth icon; the shell's focus ring follows the theme instead of the system accent; the Window menu speaks the interface language; and a new tab is ready to type in
- v2.4.0: The top row rebuilt. The left belongs to the document and the right is one column, with the file panel docked under the three controls that open it. Tabs fill the row as full-height columns and never collapse below twice the row height; every seam in the shell is one opaque hairline; the new-tab button keeps its place when the row fills up; and the panel shortcut is now `⌘\`
- v2.2.0: One top row: the tab strip is always there and a single document is a tab too. Opened files land as tabs instead of new windows, the window remembers its size and zoom, PDF export gets page margins painted with the theme, plus a Format submenu, footnote hover previews, and colours that follow the theme everywhere
- v2.1.2: A quieter tab strip: the first tab sits flush with the window edge, and the theme colour line on the active tab is gone. The editor is a canvas, the shell stays out of the way
- v2.1.1: Tabs get their plus back, at the end of the tab strip; a right-click menu on tabs (close, close others, close to the right, copy path, reveal); and a quieter hover hint that waits a second and shows only the shortcut
- v2.1.0: Tabs: keep several documents open in one window, each with its own content, undo history, unsaved state and scroll position. Open one with ⌘T, from the File menu, or with ⌘-click in the file list; with a single document the tab strip does not appear at all
- v2.0.7: Per-architecture macOS downloads (216 MB down to about 82 MB), a Windows zip build that runs without installing, a context menu in the file panel, and a document title that stays centred
- v2.0.6: Titlebar fixes: reveal-in-file-manager works again, tooltips paint above the document instead of showing through, and the top-right controls align with the top edge
- v2.0.5: The reveal-in-file-manager button is now reachable, hovering the document title brings it out
- v2.0.4: PDF export no longer captures app overlays, undo can no longer cross documents, rich-text copy no longer adds blank lines in chat apps, source mode no longer overflows with the file panel open, a reveal-in-file-manager action next to the document title, and the heuristic agent activity dot removed
- v2.0.3: Find & replace, UI language switch, large-document source-mode fallback, update download progress with retry, and differential (blockmap) updates
- v2.8.4: Faster editing, search and word counts for long documents, outline tracking while scrolling, reliable slide breaks in exported PDFs, and fixes for table input and export. The extend fork also keeps exported fonts in sync with the editor theme (including reloading edited custom themes) and installs the Windows build for all users without asking.
- v2.8.5 brings faster editing in long lists and block quotes, more predictable paragraph breaks and table navigation, and less white flash when opening a window with a built-in theme. The extend fork also keeps the official website sources in `site/`.
- v2.8.6 aligns Word and PDF export with theme styling and page geometry: theme background colors, per-component line heights and font sizes read from editor computed styles, real theme table borders, and unified A4 margins (15mm top/bottom, 20mm left/right). A unified CJK/Latin font rule expands CSS local() aliases, skips uninstalled fonts, and picks locally installed Latin and CJK fonts separately for Word's font slots.
- Future: More themes, editor integrations, and smoother Markdown workflows

## License

[MIT](LICENSE), Free forever.


---

ColaMD is built by [Cola.app](https://cola.app) and maintained by [orange2ai](https://github.com/orange2ai). Issues, ideas and pull requests are welcome.

The Extend fork (ColaMD-extend) is maintained by [byteuser1977](https://github.com/byteuser1977).
