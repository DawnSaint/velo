/**
 * 排版格式化器类型定义
 *
 * 核心概念：每条排版规则有两个独立的作用域开关 ——
 *   auto:   输入时自动校准（实时 ProseMirror 插件读取）
 *   format: 格式化命令时校准（cjkFormatter 库读取）
 *
 * 不是所有规则都支持 auto（如空白清理不适合在每次键入时执行），
 * supportsAuto 标记规则是否具备实时校准能力。
 */

/** 引号风格：弯引号 "" ''、直角引号 「」『』、书名号 «»‹› */
export type QuoteStyle = 'curly' | 'corner' | 'guillemets'

/** 规则作用域：同一规则可在输入时自动校准和格式化命令时校准两个时机分别启停 */
export interface RuleScopes {
  /** 输入时自动校准（实时插件读取） */
  auto: boolean
  /** 格式化命令时校准（cjkFormatter 库读取） */
  format: boolean
}

/** 规则功能分组 */
type RuleGroup = 'spacing' | 'punctuation' | 'quote' | 'cleanup'

/** 规则定义：纯能力声明与字段元数据，驱动 hydrate 迁移（展示文案位于 src/i18n） */
interface RuleDef {
  /** 对应 CJKFormattingSettings 中的字段名 */
  key: keyof CJKFormattingSettings & string
  /** 功能分组 */
  group: RuleGroup
  /** 是否支持输入时自动校准 */
  supportsAuto: boolean
}

/** 细粒度排版格式化开关。
 *  RuleScopes 字段由 RULE_DEFS 驱动；其余为样式偏好 / 数值参数，不区分作用域。 */
export interface CJKFormattingSettings {
  // Rule-scoped fields
  cjkEnglishSpacing: RuleScopes
  cjkParenthesisSpacing: RuleScopes
  currencySpacing: RuleScopes
  slashSpacing: RuleScopes
  fullwidthPunctuation: RuleScopes
  fullwidthAlphanumeric: RuleScopes
  dashConversion: RuleScopes
  emdashSpacing: RuleScopes
  smartQuoteConversion: RuleScopes
  contextualQuotes: RuleScopes
  quoteSpacing: RuleScopes
  singleQuoteSpacing: RuleScopes
  cjkNestedQuotes: RuleScopes
  ellipsisNormalization: RuleScopes
  newlineCollapsing: RuleScopes
  spaceCollapsing: RuleScopes
  trailingSpaceRemoval: RuleScopes
  // Non-rule fields (style preferences / numeric params)
  quoteStyle: QuoteStyle
  cjkCornerQuotes: boolean
  consecutivePunctuationLimit: number // 0=off, 1=single, 2=double
  skipReferenceSections: boolean
}

/** 所有支持 RuleScopes 的规则定义，驱动 hydrate 迁移与规则能力声明。
 *  未来新增规则（含非 CJK 规则）只需在此数组追加一条。 */
export const RULE_DEFS: readonly RuleDef[] = [
  // spacing
  { key: 'cjkEnglishSpacing', group: 'spacing', supportsAuto: true },
  { key: 'cjkParenthesisSpacing', group: 'spacing', supportsAuto: false },
  { key: 'currencySpacing', group: 'spacing', supportsAuto: false },
  { key: 'slashSpacing', group: 'spacing', supportsAuto: false },
  // punctuation
  { key: 'fullwidthPunctuation', group: 'punctuation', supportsAuto: true },
  { key: 'fullwidthAlphanumeric', group: 'punctuation', supportsAuto: false },
  { key: 'dashConversion', group: 'punctuation', supportsAuto: true },
  { key: 'emdashSpacing', group: 'punctuation', supportsAuto: false },
  // quote
  { key: 'smartQuoteConversion', group: 'quote', supportsAuto: true },
  { key: 'contextualQuotes', group: 'quote', supportsAuto: false },
  { key: 'quoteSpacing', group: 'quote', supportsAuto: false },
  { key: 'singleQuoteSpacing', group: 'quote', supportsAuto: false },
  { key: 'cjkNestedQuotes', group: 'quote', supportsAuto: false },
  // cleanup
  { key: 'ellipsisNormalization', group: 'cleanup', supportsAuto: false },
  { key: 'newlineCollapsing', group: 'cleanup', supportsAuto: false },
  { key: 'spaceCollapsing', group: 'cleanup', supportsAuto: false },
  { key: 'trailingSpaceRemoval', group: 'cleanup', supportsAuto: false },
] as const

/** 创建一份默认 RuleScopes（auto 和 format 均为 true） */
function on(): RuleScopes {
  return { auto: true, format: true }
}

/** 创建一份全默认排版配置（每次调用返回独立副本，安全用于 store 初始化） */
export function createDefaultFormatting(): CJKFormattingSettings {
  return {
    // spacing
    cjkEnglishSpacing: on(),
    cjkParenthesisSpacing: on(),
    currencySpacing: on(),
    slashSpacing: on(),
    // punctuation
    fullwidthPunctuation: on(),
    fullwidthAlphanumeric: on(),
    dashConversion: on(),
    emdashSpacing: on(),
    // quote
    smartQuoteConversion: on(),
    contextualQuotes: on(),
    quoteSpacing: on(),
    singleQuoteSpacing: on(),
    cjkNestedQuotes: on(),
    // cleanup
    ellipsisNormalization: on(),
    newlineCollapsing: on(),
    spaceCollapsing: on(),
    trailingSpaceRemoval: on(),
    // non-rule
    quoteStyle: 'curly',
    cjkCornerQuotes: false,
    consecutivePunctuationLimit: 0,
    skipReferenceSections: false,
  }
}
