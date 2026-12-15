export interface OrderableTemplate {
  sortOrder?: number
  createdAt?: number
  folder?: string
}

// Entware Node builds may omit Intl; fall back to localeCompare.
const folderCollator =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-CN', {
        numeric: true,
        sensitivity: 'base',
      })
    : {
        compare: (a: string, b: string) =>
          a.localeCompare(b, 'zh-CN', {
            numeric: true,
            sensitivity: 'base',
          }),
      }

export function compareTemplateDefaultOrder(
  a: OrderableTemplate,
  b: OrderableTemplate,
): number {
  if (a.sortOrder === undefined && b.sortOrder === undefined) {
    return (b.createdAt || 0) - (a.createdAt || 0)
  }
  if (a.sortOrder === undefined) return -1
  if (b.sortOrder === undefined) return 1
  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder
  }
  return (b.createdAt || 0) - (a.createdAt || 0)
}

export function sortTemplatesByDefaultOrder<T extends OrderableTemplate>(
  templates: readonly T[],
): T[] {
  const rootTemplates: T[] = []
  const byFolder = new Map<string, T[]>()

  for (const template of templates) {
    const folder = template.folder || ''
    if (!folder) {
      rootTemplates.push(template)
      continue
    }
    let group = byFolder.get(folder)
    if (!group) {
      group = []
      byFolder.set(folder, group)
    }
    group.push(template)
  }

  rootTemplates.sort(compareTemplateDefaultOrder)

  const sortedFolderNames = [...byFolder.keys()].sort((a, b) =>
    folderCollator.compare(a, b),
  )

  const result = [...rootTemplates]
  for (const folder of sortedFolderNames) {
    const group = byFolder.get(folder)!
    group.sort(compareTemplateDefaultOrder)
    result.push(...group)
  }

  return result
}
