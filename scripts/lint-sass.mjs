// lint:sass — 禁止新增 .scss / .sass 文件与 Vue <style lang="scss|sass"> 块（棘轮模式）
//
// 规则：
// - 仅允许存量白名单内的 .scss 文件和 <style lang="scss"> 组件存在
// - 存量文件被移除/迁移后自动放行（只减不增）
// - 新增任何 .scss / .sass 文件或未在白名单中的 <style lang="scss|sass"> 均报错退出
//
// 用法：node scripts/lint-sass.mjs
// 退出码：0 = 通过，1 = 发现新增 Sass
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '..')
const srcDir = path.resolve(rootDir, 'src')

// 冻结的存量 .scss 文件清单（只减不增）
const LEGACY_SASS_FILES = new Set([
  'src/lib/export/exportStyles.scss',
  'src/styles/_context-menu.scss',
  'src/styles/_editor-alerts.scss',
  'src/styles/_editor-base.scss',
  'src/styles/_editor-code.scss',
  'src/styles/_editor-dark.scss',
  'src/styles/_editor-diff.scss',
  'src/styles/_editor-emoji.scss',
  'src/styles/_editor-fold.scss',
  'src/styles/_editor-frontmatter.scss',
  'src/styles/_editor-hr.scss',
  'src/styles/_editor-html-blocks.scss',
  'src/styles/_editor-image.scss',
  'src/styles/_editor-lists.scss',
  'src/styles/_editor-tables.scss',
  'src/styles/_editor-toc.scss',
  'src/styles/_editor-typography.scss',
  'src/styles/_fonts.scss',
  'src/styles/_footnote.scss',
  'src/styles/_math.scss',
  'src/styles/_mermaid.scss',
  'src/styles/_settings.scss',
  'src/styles/index.scss',
])

// 冻结的存量 Vue <style lang="scss"> 组件清单（只减不增）
const LEGACY_VUE_SASS_FILES = new Set([
  'src/components/TabBar.vue',
  'src/components/Sidebar/FileTree.vue',
])

const VUE_SASS_BLOCK_RE = /<style\b[^>]*\blang\s*=\s*["']s[ac]ss["'][^>]*>/i

function toRelPosix(absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join('/')
}

function collectFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(full))
    } else if (entry.isFile()) {
      results.push(full)
    }
  }
  return results
}

const violations = []
const files = collectFiles(srcDir)

for (const file of files) {
  const rel = toRelPosix(file)

  if (rel.endsWith('.scss') || rel.endsWith('.sass')) {
    if (!LEGACY_SASS_FILES.has(rel)) {
      violations.push({ file: rel, reason: 'new .scss/.sass file is forbidden (use native CSS)' })
    }
    continue
  }

  if (rel.endsWith('.vue')) {
    const content = fs.readFileSync(file, 'utf8')
    if (VUE_SASS_BLOCK_RE.test(content) && !LEGACY_VUE_SASS_FILES.has(rel)) {
      violations.push({ file: rel, reason: '<style lang="scss|sass"> is forbidden (use native <style scoped>)' })
    }
  }
}

if (violations.length === 0) {
  console.log('\n  \x1b[32m✓\x1b[0m lint:sass — no new Sass files or <style lang="scss"> blocks found\n')
  process.exit(0)
} else {
  console.error(`\n  \x1b[31m✖\x1b[0m lint:sass — ${violations.length} violation(s)\n`)
  for (const v of violations) {
    console.error(`  \x1b[31m${v.file}\x1b[0m  ${v.reason}`)
  }
  console.error('')
  process.exit(1)
}
