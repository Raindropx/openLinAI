import { visitBackupImageUrls } from '../../../../../shared/task-backup'

export const normalizeComparableUrl = (url: string) =>
  url
    .replace(/^https?:\/\/[^/]+/i, '')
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
