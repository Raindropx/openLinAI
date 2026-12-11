import { create } from 'zustand'

export type AppLanguage = 'zh-CN' | 'en-US'
export type TranslationKey = keyof typeof import('./locales/en-US.json')

type Dictionary = Record<string, string>

const LANGUAGE_STORAGE_KEY = 'app_language'
const DEFAULT_DOCUMENT_TITLE = 'LinAI：AI 任务编排集成'

let englishDict: Dictionary | null = null
let englishLoading: Promise<Dictionary> | null = null
let compiledErrorPatterns: Array<{
  key: string
  indices: number[]
  pattern: RegExp
}> | null = null

function applyDocumentLanguage(language: AppLanguage) {
  if (typeof document === 'undefined') return
  document.documentElement.lang = language
  document.title =
    language === 'en-US' && englishDict?.[DEFAULT_DOCUMENT_TITLE]
      ? englishDict[DEFAULT_DOCUMENT_TITLE]
      : DEFAULT_DOCUMENT_TITLE
}

export function readStoredLanguage(): AppLanguage {
  try {
    return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === 'en-US'
      ? 'en-US'
      : 'zh-CN'
  } catch {
    return 'zh-CN'
  }
}

interface LanguageState {
  language: AppLanguage
  dictVersion: number
  setLanguage: (language: AppLanguage) => void
}

function ensureEnglishLoaded() {
  if (englishDict) return Promise.resolve(englishDict)
  if (!englishLoading) {
    englishLoading = import('./locales/en-US.json')
      .then((mod) => {
        englishDict = ((mod as { default?: Dictionary }).default ??
          (mod as unknown as Dictionary))
        compiledErrorPatterns = null
        applyDocumentLanguage(useLanguageStore.getState().language)
        useLanguageStore.setState((state) => ({
          dictVersion: state.dictVersion + 1,
        }))
        return englishDict
      })
      .finally(() => {
        englishLoading = null
      })
  }
  return englishLoading
}

const initialLanguage = readStoredLanguage()

const useLanguageStore = create<LanguageState>((set) => ({
  language: initialLanguage,
  dictVersion: 0,
  setLanguage: (language) => {
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
    } catch {
      // Language switching still works when browser storage is unavailable.
    }
    if (language === 'en-US' && !englishDict) {
      void ensureEnglishLoaded()
    }
    applyDocumentLanguage(language)
    set({ language })
  },
}))

if (initialLanguage === 'en-US') {
  void ensureEnglishLoaded()
}
applyDocumentLanguage(initialLanguage)

if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key === LANGUAGE_STORAGE_KEY || event.key === null) {
      const language = readStoredLanguage()
      if (language === 'en-US' && !englishDict) {
        void ensureEnglishLoaded()
      }
      applyDocumentLanguage(language)
      useLanguageStore.setState({ language })
    }
  })

/** Short interface strings; built-in prompts have separate authored language variants. */
export function t(
  key: string,
  values: readonly unknown[] = [],
  context?: string,
): string {
  const isEnglish = useLanguageStore.getState().language === 'en-US'
  let translated = key
  if (isEnglish && englishDict) {
    const lookupKey = context ? `${key}|${context}` : key
    if (Object.prototype.hasOwnProperty.call(englishDict, lookupKey)) {
      translated = englishDict[lookupKey]
    }
  }
  // Replace numeric placeholders in one pass, so user text containing braces stays intact.
  return translated.replace(/\{(\d+)\}/g, (match, index: string) =>
    Number(index) < values.length ? String(values[Number(index)]) : match,
  )
}

function getErrorPatterns() {
  if (!englishDict) return []
  if (!compiledErrorPatterns) {
    compiledErrorPatterns = Object.keys(englishDict)
      .filter((key) => /\{\d+\}/.test(key) && /失败|未返回|错误/.test(key))
      .map((key) => {
        const indices: number[] = []
        const pattern = key
          .split(/(\{\d+\})/)
          .map((part) => {
            if (/^\{\d+\}$/.test(part)) {
              indices.push(Number(part.slice(1, -1)))
              return '(.*?)'
            }
            return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          })
          .join('')
        return { key, indices, pattern: new RegExp(`^${pattern}$`, 's') }
      })
  }
  return compiledErrorPatterns
}

/** Translate known application errors; preserve unrecognized provider diagnostics. */
export function translateError(message: string): string {
  if (useLanguageStore.getState().language !== 'en-US' || !englishDict) {
    return message
  }
  const exact = t(message)
  if (exact !== message) return exact
  for (const { key, indices, pattern } of getErrorPatterns()) {
    const match = pattern.exec(message)
    if (match) {
      const values: string[] = []
      indices.forEach((index, position) => {
        values[index] = match[position + 1]
      })
      return t(key, values)
    }
  }
  return message.replace(/\[(服务|配置|网络)\]/g, (prefix) => t(prefix))
}

export function useAppLanguage() {
  const { language, setLanguage } = useLanguageStore()
  return {
    language,
    t,
    toggleLanguage: () => setLanguage(language === 'zh-CN' ? 'en-US' : 'zh-CN'),
  }
}
