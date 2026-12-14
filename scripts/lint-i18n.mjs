// lint:i18n — 国际化完整性与硬编码中文防回归检查
//
// 三项检查：
// 1. 词条对称性：zh-CN 与 en-US 的扁平 Key 集合必须 100% 相等
// 2. 占位符一致性：每个 Key 的 {param} 占位符集合在中英文中必须 100% 相等
// 3. 硬编码中文防回归（Baseline 模式）：扫描 src/ 非测试、非 i18n、非注释代码中的中文字符
//    初次运行或阶段收口用 `--baseline` 更新 scripts/lint-i18n-baseline.json
//    支持行尾或上一行 `i18n-ignore` 注释豁免（例如语言选择器中保留原语言名「简体中文」）
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import ts from 'typescript'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const projectRoot = path.resolve(__dirname, '..')
const srcDir = path.resolve(projectRoot, 'src')
const localesDir = path.resolve(srcDir, 'i18n/locales')
const baselineFile = path.resolve(projectRoot, 'scripts/lint-i18n-baseline.json')

const CJK_REGEX = /[\u4e00-\u9fff]/
const PLACEHOLDER_REGEX = /\{(\w+)\}/g

// ── 检查 1 & 2：词条 AST 解析、对称性与占位符检查 ──────────────────

function unwrapExpression(expr) {
  let current = expr
  while (
    ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isParenthesizedExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function getPropertyName(nameNode) {
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
    return nameNode.text
  }
  return null
}

function extractObjectStrings(objNode, prefix, out, filePath) {
  for (const prop of objNode.properties) {
    if (!ts.isPropertyAssignment(prop)) continue
    const keyName = getPropertyName(prop.name)
    if (!keyName) continue
    const fullKey = prefix ? `${prefix}.${keyName}` : keyName
    const init = unwrapExpression(prop.initializer)
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
      out[fullKey] = init.text
    } else if (ts.isObjectLiteralExpression(init)) {
      extractObjectStrings(init, fullKey, out, filePath)
    } else {
      throw new Error(`Unsupported locale value expression at ${filePath} (${fullKey})`)
    }
  }
}

function loadLocaleCatalog(localeName) {
  const dir = path.join(localesDir, localeName)
  if (!fs.existsSync(dir)) {
    throw new Error(`Locale directory not found: ${dir}`)
  }
  const catalog = {}
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'index.ts').sort()
  for (const file of files) {
    const domain = file.replace(/\.ts$/, '')
    const fullPath = path.join(dir, file)
    const sourceText = fs.readFileSync(fullPath, 'utf8')
    const sf = ts.createSourceFile(fullPath, sourceText, ts.ScriptTarget.Latest, true)
    let foundDefault = false
    for (const stmt of sf.statements) {
      if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
        const expr = unwrapExpression(stmt.expression)
        if (!ts.isObjectLiteralExpression(expr)) {
          throw new Error(`Expected object literal default export in ${fullPath}`)
        }
        extractObjectStrings(expr, domain, catalog, fullPath)
        foundDefault = true
        break
      }
    }
    if (!foundDefault) {
      throw new Error(`Missing default export in ${fullPath}`)
    }
  }
  return catalog
}

function extractPlaceholders(str) {
  const set = new Set()
  let match
  const re = new RegExp(PLACEHOLDER_REGEX.source, 'g')
  while ((match = re.exec(str)) !== null) {
    set.add(match[1])
  }
  return [...set].sort()
}

function checkLocaleSymmetryAndPlaceholders() {
  const errors = []
  const zhCatalog = loadLocaleCatalog('zh-CN')
  const enCatalog = loadLocaleCatalog('en-US')

  const zhKeys = new Set(Object.keys(zhCatalog))
  const enKeys = new Set(Object.keys(enCatalog))

  for (const key of zhKeys) {
    if (!enKeys.has(key)) {
      errors.push(`Missing key in en-US: ${key}`)
    }
  }
  for (const key of enKeys) {
    if (!zhKeys.has(key)) {
      errors.push(`Extra key in en-US (missing in zh-CN): ${key}`)
    }
  }

  for (const key of zhKeys) {
    if (!enKeys.has(key)) continue
    const zhPh = extractPlaceholders(zhCatalog[key])
    const enPh = extractPlaceholders(enCatalog[key])
    if (zhPh.join(',') !== enPh.join(',')) {
      errors.push(
        `Placeholder mismatch for "${key}": zh-CN={${zhPh.join(', ')}} vs en-US={${enPh.join(', ')}}`,
      )
    }
  }

  return { errors, keyCount: zhKeys.size }
}

// ── 检查 3：硬编码中文扫描（TS AST 字符串字面量 + Vue 模板） ──────────

const EXCLUDED_DIRS = new Set(['i18n', '__tests__', 'bench', 'test', 'assets'])
const CONSOLE_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug'])

function collectSourceFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue
      results.push(...collectSourceFiles(path.join(dir, entry.name)))
    } else if (entry.isFile()) {
      const name = entry.name
      if (
        name.endsWith('.test.ts')
        || name.endsWith('.spec.ts')
        || name.endsWith('.bench.ts')
        || name.endsWith('.d.ts')
      ) {
        continue
      }
      if (name.endsWith('.ts') || name.endsWith('.vue')) {
        results.push(path.join(dir, name))
      }
    }
  }
  return results
}

function isInsideConsoleCall(node) {
  let cur = node.parent
  while (cur) {
    if (ts.isCallExpression(cur)) {
      const expr = cur.expression
      if (
        ts.isPropertyAccessExpression(expr)
        && ts.isIdentifier(expr.expression)
        && expr.expression.text === 'console'
        && CONSOLE_METHODS.has(expr.name.text)
      ) {
        return true
      }
    }
    cur = cur.parent
  }
  return false
}

function isInsideKeywordsProp(node) {
  let cur = node.parent
  while (cur) {
    if (ts.isPropertyAssignment(cur) && getPropertyName(cur.name) === 'keywords') {
      return true
    }
    cur = cur.parent
  }
  return false
}

function isIgnoredLine(rawLines, lineIdx) {
  const rawLine = rawLines[lineIdx] ?? ''
  const prevRawLine = lineIdx > 0 ? (rawLines[lineIdx - 1] ?? '') : ''
  return rawLine.includes('i18n-ignore') || prevRawLine.includes('i18n-ignore-next-line')
}

function scanTsCode(code, relPath, rawLines, lineOffset, violations, seenLines) {
  const sf = ts.createSourceFile(relPath, code, ts.ScriptTarget.Latest, true)
  function visit(node) {
    if (
      ts.isStringLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node)
      || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node)
      || ts.isTemplateTail(node)
    ) {
      if (CJK_REGEX.test(node.getText(sf)) && !isInsideConsoleCall(node) && !isInsideKeywordsProp(node)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        const absLine = lineOffset + line
        if (!seenLines.has(absLine) && !isIgnoredLine(rawLines, absLine)) {
          seenLines.add(absLine)
          violations.push({
            file: relPath,
            line: absLine + 1,
            content: (rawLines[absLine] ?? '').trim(),
          })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

function maskHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '))
}

function scanHardcodedChinese() {
  const files = collectSourceFiles(srcDir)
  const violations = []

  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8')
    const relPath = path.relative(projectRoot, file).replace(/\\/g, '/')
    const rawLines = raw.split('\n')
    const seenLines = new Set()

    if (file.endsWith('.ts')) {
      scanTsCode(raw, relPath, rawLines, 0, violations, seenLines)
      continue
    }

    // .vue 文件：<script> 走 TS AST，<template> 去注释后按行扫描，<style> 跳过
    const scriptRe = /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g
    let match
    while ((match = scriptRe.exec(raw)) !== null) {
      const bodyStart = match.index + match[1].length
      const lineOffset = raw.slice(0, bodyStart).split('\n').length - 1
      scanTsCode(match[2], relPath, rawLines, lineOffset, violations, seenLines)
    }

    // 先剥离 <script>，再剥离 <style>（避免 <script> 注释内提及 `<style>` 导致误截断）
    const templateOnly = maskHtmlComments(
      raw
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, m => m.replace(/[^\n]/g, ' '))
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, m => m.replace(/[^\n]/g, ' ')),
    )
    const templateLines = templateOnly.split('\n')
    for (let i = 0; i < templateLines.length; i++) {
      if (!CJK_REGEX.test(templateLines[i])) continue
      if (/:keywords\s*=/.test(templateLines[i])) continue
      if (seenLines.has(i) || isIgnoredLine(rawLines, i)) continue
      seenLines.add(i)
      violations.push({
        file: relPath,
        line: i + 1,
        content: (rawLines[i] ?? '').trim(),
      })
    }
  }

  return violations
}

function violationKey(v) {
  return `${v.file}::${v.content}`
}

// ── 主流程 ──────────────────────────────────────────────────────────

const isBaselineMode = process.argv.includes('--baseline')

const { errors: catalogErrors, keyCount } = checkLocaleSymmetryAndPlaceholders()
if (catalogErrors.length > 0) {
  console.error(`\n  \x1b[31m✖\x1b[0m lint:i18n — ${catalogErrors.length} locale catalog error(s)\n`)
  for (const err of catalogErrors) {
    console.error(`  \x1b[31m•\x1b[0m ${err}`)
  }
  console.error('')
  process.exit(1)
}

const violations = scanHardcodedChinese()

if (isBaselineMode) {
  const baseline = {}
  for (const v of violations) {
    const key = violationKey(v)
    if (!baseline[key]) baseline[key] = true
  }
  const sorted = Object.keys(baseline)
    .sort()
    .reduce((acc, k) => {
      acc[k] = true
      return acc
    }, {})
  const fileCount = new Set(violations.map(v => v.file)).size
  fs.writeFileSync(baselineFile, JSON.stringify(sorted, null, 2) + '\n', 'utf8')
  console.log(
    `\n  \x1b[32m✓\x1b[0m lint:i18n — ${keyCount} locale key(s) verified; baseline written: ${Object.keys(sorted).length} entry(ies) across ${fileCount} file(s) → ${path.relative(projectRoot, baselineFile)}\n`,
  )
  process.exit(0)
}

let baseline = {}
if (fs.existsSync(baselineFile)) {
  baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
}

const baselineKeys = new Set(Object.keys(baseline))
const newViolations = []
const seenNew = new Set()

for (const v of violations) {
  const key = violationKey(v)
  if (!baselineKeys.has(key) && !seenNew.has(key)) {
    seenNew.add(key)
    newViolations.push(v)
  }
}

if (newViolations.length === 0) {
  const fileCount = new Set(violations.map(v => v.file)).size
  const uniqueCount = new Set(violations.map(violationKey)).size
  console.log(
    `\n  \x1b[32m✓\x1b[0m lint:i18n — ${keyCount} locale key(s) verified; no new hardcoded Chinese (${uniqueCount} baseline entry(ies) across ${fileCount} file(s))\n`,
  )
  process.exit(0)
} else {
  console.error(
    `\n  \x1b[31m✖\x1b[0m lint:i18n — ${newViolations.length} new hardcoded Chinese string(s) outside baseline\n`,
  )
  for (const v of newViolations) {
    console.error(`  \x1b[31m${v.file}:${v.line}\x1b[0m  \x1b[90m${v.content}\x1b[0m`)
  }
  console.error('')
  console.error('  \x1b[90mUse t(\'...\') from @/i18n, or run `npm run lint:i18n:baseline` after review.\x1b[0m\n')
  process.exit(1)
}
