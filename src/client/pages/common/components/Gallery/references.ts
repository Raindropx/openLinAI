import { visitBackupImageUrls } from '../../../../../shared/task-backup'

export const normalizeComparableUrl = (url: string) =>
  url
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/^\/api\/static\/(input|generated)\//, '/api/static/images/$1/')
    .split('?')[0]
    .split('#')[0]
    .trim()

export function collectGalleryImageReferences(value: unknown): Set<string> {
  const urls = new Set<string>()
  visitBackupImageUrls(value, (url) => {
    urls.add(normalizeComparableUrl(url))
  })
  return urls
}

export function resolveGalleryReference(
  url: string,
  templateUrls: ReadonlySet<string>,
  taskUrls: ReadonlySet<string>,
): 'template' | 'task' | 'none' {
  const comparableUrl = normalizeComparableUrl(url)
  if (templateUrls.has(comparableUrl)) return 'template'
  if (taskUrls.has(comparableUrl)) return 'task'
  return 'none'
}

export function orderInputGalleryUrls(
  inputUrls: readonly string[],
  orderedTemplateUrls: readonly string[],
): string[] {
  const templateOrderByUrl = new Map<string, number>()
  for (const url of orderedTemplateUrls) {
    const comparable = normalizeComparableUrl(url)
    if (!templateOrderByUrl.has(comparable)) {
      templateOrderByUrl.set(comparable, templateOrderByUrl.size)
    }
  }

  const externalUrls: string[] = []
  const templateEntries: Array<{ url: string; order: number }> = []

  for (const url of inputUrls) {
    const order = templateOrderByUrl.get(normalizeComparableUrl(url))
    if (order === undefined) {
      externalUrls.push(url)
    } else {
      templateEntries.push({ url, order })
    }
  }

  templateEntries.sort((a, b) => a.order - b.order)

  return [...externalUrls, ...templateEntries.map((entry) => entry.url)]
}
