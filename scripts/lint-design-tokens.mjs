// lint:design-tokens — 检测 CSS / SCSS / Vue <style> 中的硬编码颜色
//
// 规则（见 docs/architecture/styles.md）：
// - UI chrome 背景色应走海拔变量 var(--surface-N)，不硬编码
// - 主题色应走 var(--md-primary-color) / var(--md-doc-primary-color)
// - 允许：var(--xxx, #fallback) 中的 fallback 值（CSS 变量降级）
// - 允许：color-mix(in srgb, var(--xxx, #fallback) ...) 中的 fallback
// - 允许：rgba(0,0,0,0.08) 等海拔配套叠加层（--surface-border / --surface-hover 等
//   已定义为变量，但部分局部覆盖仍用直写 rgba，属存量技术债，baseline 记录）
//
// 检测对象：src/**/*.css + src/**/*.scss + src/**/*.vue 的 <style> 块
// 退出码：0 = 通过（或仅 baseline 内的违规），1 = 发现 baseline 外的新违规
//
// 初次运行用 --baseline 生成 baseline 文件，后续运行对比 baseline 防新增
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const projectRoot = path.resolve(__dirname, '..')
const srcDir = path.resolve(projectRoot, 'src')
const baselineFile = path.resolve(projectRoot, 'scripts/lint-design-tokens-baseline.json')

// ── 颜色正则 ──────────────────────────────────────────────
const COLOR_PATTERNS = [
  // #hex (3/4/6/8 位)
  { regex: /#([0-9a-fA-F]{3,8})\b/g, label: 'hex' },
  // rgb(...) / rgba(...)（完整括号表达式，兼容逗号与 CSS Color 4 空格+斜杠写法）
  { regex: /\brgba?\(\s*[\d.][^)]*\)/gi, label: 'rgb' },
  // hsl(...) / hsla(...)
  { regex: /\bhsla?\(\s*[\d.][^)]*\)/gi, label: 'hsl' },
]

function normalizeWhitespace(color) {
  return color
    .trim()
    .toLowerCase()
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s+/g, ' ')
}

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function toHexByte(n) {
  return clampByte(n).toString(16).padStart(2, '0')
}

function formatAlpha(a) {
  const clamped = Math.max(0, Math.min(1, a))
  return Number(clamped.toFixed(4)).toString()
}

function formatRgba(r, g, b, a) {
  if (a >= 1) {
    return { color: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`, type: 'hex' }
  }
  return {
    color: `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${formatAlpha(a)})`,
    type: 'rgb',
  }
}

function parseRgbChannel(token) {
  if (token.endsWith('%')) {
    const p = parseFloat(token.slice(0, -1))
    return Number.isFinite(p) ? p * 2.55 : NaN
  }
  return parseFloat(token)
}

function parseAlpha(token) {
  if (token === undefined) return 1
  if (token.endsWith('%')) {
    const p = parseFloat(token.slice(0, -1))
    return Number.isFinite(p) ? p / 100 : NaN
  }
  return parseFloat(token)
}

function parseHueDeg(token) {
  if (token.endsWith('deg')) return parseFloat(token.slice(0, -3))
  if (token.endsWith('rad')) return (parseFloat(token.slice(0, -3)) * 180) / Math.PI
  if (token.endsWith('grad')) return parseFloat(token.slice(0, -4)) * 0.9
  if (token.endsWith('turn')) return parseFloat(token.slice(0, -4)) * 360
  return parseFloat(token)
}

function hslToRgb(hDeg, sPct, lPct) {
  const h = ((hDeg % 360) + 360) % 360
  const s = Math.max(0, Math.min(100, sPct)) / 100
  const l = Math.max(0, Math.min(100, lPct)) / 100
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (h < 60) [r1, g1, b1] = [c, x, 0]
  else if (h < 120) [r1, g1, b1] = [x, c, 0]
  else if (h < 180) [r1, g1, b1] = [0, c, x]
  else if (h < 240) [r1, g1, b1] = [0, x, c]
  else if (h < 300) [r1, g1, b1] = [x, 0, c]
  else [r1, g1, b1] = [c, 0, x]
  return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255]
}

// 统一色值表达：不透明色归一为 6 位小写 #rrggbb，半透明色归一为去尾零的 rgba(r, g, b, a)
function canonicalizeColor(raw, label) {
  const trimmed = raw.trim()
  if (label === 'hex') {
    const h = trimmed.slice(1).toLowerCase()
    if (h.length === 3) {
      return { color: `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`, type: 'hex' }
    }
    if (h.length === 6) {
      return { color: `#${h}`, type: 'hex' }
    }
    if (h.length === 4 || h.length === 8) {
      const full = h.length === 4
        ? `${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`
        : h
      const r = parseInt(full.slice(0, 2), 16)
      const g = parseInt(full.slice(2, 4), 16)
      const b = parseInt(full.slice(4, 6), 16)
      const a = parseInt(full.slice(6, 8), 16) / 255
      return formatRgba(r, g, b, a)
    }
    return { color: trimmed.toLowerCase(), type: 'hex' }
  }

  const innerMatch = trimmed.match(/^(?:rgba?|hsla?)\(([^)]+)\)$/i)
  if (innerMatch) {
    const inner = innerMatch[1].trim()
    let mainTokens
    let alphaToken
    if (inner.includes('/')) {
      const [mainPart, alphaPart] = inner.split('/')
      mainTokens = mainPart.trim().split(/[\s,]+/).filter(Boolean)
      alphaToken = alphaPart.trim()
    } else {
      const allTokens = inner.split(/[\s,]+/).filter(Boolean)
      mainTokens = allTokens.slice(0, 3)
      alphaToken = allTokens[3]
    }
    if (mainTokens.length === 3) {
      const a = parseAlpha(alphaToken)
      if (label === 'rgb') {
        const r = parseRgbChannel(mainTokens[0])
        const g = parseRgbChannel(mainTokens[1])
        const b = parseRgbChannel(mainTokens[2])
        if ([r, g, b, a].every(Number.isFinite)) {
          return formatRgba(r, g, b, a)
        }
      } else if (label === 'hsl') {
        const h = parseHueDeg(mainTokens[0])
        const s = mainTokens[1].endsWith('%') ? parseFloat(mainTokens[1].slice(0, -1)) : NaN
        const l = mainTokens[2].endsWith('%') ? parseFloat(mainTokens[2].slice(0, -1)) : NaN
        if ([h, s, l, a].every(Number.isFinite)) {
          const [r, g, b] = hslToRgb(h, s, l)
          return formatRgba(r, g, b, a)
        }
      }
    }
  }

  return { color: normalizeWhitespace(trimmed), type: label }
}

// ── 文件收集 ──────────────────────────────────────────────
function collectFiles(dir, exts) {
  const extList = Array.isArray(exts) ? exts : [exts]
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, extList))
    } else if (entry.isFile() && extList.some((ext) => full.endsWith(ext))) {
      results.push(full)
    }
  }
  return results
}

// 从 Vue SFC 中提取 <style> 块的内容及其起始行号
function extractStyleBlocks(content) {
  const blocks = []
  const styleRegex = /<style[^>]*>/g
  let match
  while ((match = styleRegex.exec(content)) !== null) {
    const startTagEnd = match.index + match[0].length
    const closeTag = content.indexOf('</style>', startTagEnd)
    if (closeTag === -1) break
    const styleContent = content.substring(startTagEnd, closeTag)
    const startLine = content.substring(0, startTagEnd).split('\n').length
    blocks.push({ content: styleContent, startLine })
  }
  return blocks
}

// 移除 var(...) 调用（支持嵌套括号，如 var(--x, rgba(0, 0, 0, 0.5))），
// 返回等长掩码文本 + 被移除的字符范围
function stripVarCalls(line) {
  const ranges = []
  const chars = line.split('')
  const varRe = /\bvar\(/g
  let m
  while ((m = varRe.exec(line)) !== null) {
    const start = m.index
    let depth = 0
    let end = -1
    for (let i = start + 3; i < line.length; i++) {
      if (line[i] === '(') depth++
      else if (line[i] === ')') {
        depth--
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }
    if (end !== -1) {
      ranges.push([start, end])
      for (let i = start; i < end; i++) chars[i] = ' '
      varRe.lastIndex = end
    }
  }
  return { stripped: chars.join(''), ranges }
}

// 检查某位置是否在 var() 范围内
function isInsideVar(pos, varRanges) {
  return varRanges.some(([start, end]) => pos >= start && pos < end)
}

// 剥离单行中的注释（支持跨行 /* ... */ 与 //），返回等长掩码字符串及更新后的块注释状态
function maskComments(line, inBlockComment) {
  let out = ''
  let i = 0
  let inBlock = inBlockComment
  while (i < line.length) {
    if (inBlock) {
      if (line[i] === '*' && line[i + 1] === '/') {
        out += '  '
        i += 2
        inBlock = false
      } else {
        out += ' '
        i += 1
      }
      continue
    }
    if (line[i] === '/' && line[i + 1] === '*') {
      out += '  '
      i += 2
      inBlock = true
      continue
    }
    if (line[i] === '/' && line[i + 1] === '/') {
      out += ' '.repeat(line.length - i)
      break
    }
    out += line[i]
    i += 1
  }
  return { masked: out, inBlockComment: inBlock }
}

function scanLines(lines, relPath, startLine, violations) {
  let inBlockComment = false
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]
    const commentResult = maskComments(rawLine, inBlockComment)
    inBlockComment = commentResult.inBlockComment
    const { stripped, ranges } = stripVarCalls(commentResult.masked)

    for (const { regex, label } of COLOR_PATTERNS) {
      const localRegex = new RegExp(regex.source, regex.flags)
      let match
      while ((match = localRegex.exec(stripped)) !== null) {
        const pos = match.index
        if (isInsideVar(pos, ranges)) continue
        const canonical = canonicalizeColor(match[0], label)
        violations.push({
          file: relPath,
          line: startLine + i,
          col: pos + 1,
          raw: match[0],
          color: canonical.color,
          type: canonical.type,
          content: rawLine.trim(),
        })
      }
    }
  }
}

// ── 主逻辑 ────────────────────────────────────────────────
function findViolations() {
  const violations = []

  // 扫描 CSS / SCSS 样式表
  const styleFiles = collectFiles(srcDir, ['.css', '.scss'])
  for (const file of styleFiles) {
    const content = fs.readFileSync(file, 'utf8')
    const relPath = path.relative(projectRoot, file).replace(/\\/g, '/')
    scanLines(content.split('\n'), relPath, 1, violations)
  }

  // 扫描 Vue <style> 块
  const vueFiles = collectFiles(srcDir, '.vue')
  for (const file of vueFiles) {
    const content = fs.readFileSync(file, 'utf8')
    const blocks = extractStyleBlocks(content)
    const relPath = path.relative(projectRoot, file).replace(/\\/g, '/')

    for (const block of blocks) {
      scanLines(block.content.split('\n'), relPath, block.startLine, violations)
    }
  }

  return violations
}

// 生成 violation 的唯一门禁 key — 仍按 file + canonicalColor 判定，
// 行号变动不漂移，同时防止已登记的色值在未授权的新文件中被硬编码复用
function pairKey(file, color) {
  return `${file}:${color}`
}

// ── baseline 模式 ─────────────────────────────────────────
const isBaselineMode = process.argv.includes('--baseline')

const violations = findViolations()

if (isBaselineMode) {
  // baseline 按归一化色值聚合，paths 记录允许出现该色值的文件列表
  const byColor = new Map()
  for (const v of violations) {
    let entry = byColor.get(v.color)
    if (!entry) {
      entry = { type: v.type, paths: new Set() }
      byColor.set(v.color, entry)
    }
    entry.paths.add(v.file)
  }
  const sorted = [...byColor.keys()]
    .sort()
    .reduce((obj, color) => {
      const entry = byColor.get(color)
      obj[color] = {
        type: entry.type,
        paths: [...entry.paths].sort(),
      }
      return obj
    }, {})
  const fileCount = new Set(violations.map((v) => v.file)).size
  const uniqueColorCount = Object.keys(sorted).length
  const pairCount = Object.values(sorted).reduce((sum, entry) => sum + entry.paths.length, 0)
  fs.writeFileSync(baselineFile, JSON.stringify(sorted, null, 2) + '\n', 'utf8')
  console.log(
    `\n  \x1b[32m✓\x1b[0m lint:design-tokens — baseline written: ${uniqueColorCount} unique color(s), ${pairCount} file-color pair(s) across ${fileCount} file(s) → ${path.relative(projectRoot, baselineFile)}\n`,
  )
  process.exit(0)
}

// ── 正常模式：对比 baseline ────────────────────────────────
// JSON 按归一化色值聚合，门禁仍按 (color, file) 二元组校验（仅放行 entry.paths 中的文件）
let baseline = {}
if (fs.existsSync(baselineFile)) {
  baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
}

const allowedPairs = new Set()
const knownColors = new Set()
for (const [color, entry] of Object.entries(baseline)) {
  if (entry && Array.isArray(entry.paths)) {
    knownColors.add(color)
    for (const file of entry.paths) {
      allowedPairs.add(pairKey(file, color))
    }
  }
}

const currentPairs = new Set(violations.map((v) => pairKey(v.file, v.color)))
const newViolations = []
const seenPairs = new Set()
for (const v of violations) {
  const key = pairKey(v.file, v.color)
  if (!allowedPairs.has(key) && !seenPairs.has(key)) {
    newViolations.push(v)
    seenPairs.add(key)
  }
}

if (newViolations.length === 0) {
  const uniqueColorCount = new Set(violations.map((v) => v.color)).size
  const fileCount = new Set(violations.map((v) => v.file)).size
  console.log(
    `\n  \x1b[32m✓\x1b[0m lint:design-tokens — no new hardcoded colors (${uniqueColorCount} unique color(s), ${currentPairs.size} file-color pair(s) across ${fileCount} file(s))\n`,
  )
  process.exit(0)
} else {
  console.error(
    `\n  \x1b[31m✖\x1b[0m lint:design-tokens — ${newViolations.length} new hardcoded color(s) outside baseline\n`,
  )
  for (const v of newViolations) {
    const label = v.raw.toLowerCase() === v.color ? v.color : `${v.raw} → ${v.color}`
    const hint = knownColors.has(v.color) ? ' (not allowed in this file)' : ''
    console.error(`  \x1b[31m${v.file}:${v.line}:${v.col}\x1b[0m  ${label}${hint}  \x1b[90m${v.content}\x1b[0m`)
  }
  console.error('')
  console.error('  \x1b[90mRun `npm run lint:design-tokens:baseline` to update baseline after review.\x1b[0m\n')
  process.exit(1)
}
