const IMAGE_FILE_EXTENSION_RE =
  /\.(png|jpe?g|jfif|webp|gif|bmp|avif|svg|ico|heic|heif)$/i

export interface ClipboardDataLike {
  items?: ArrayLike<{
    kind: string
    type: string
    getAsFile: () => File | null
  }> | null
  files?: ArrayLike<File> | null
  getData?: (format: string) => string
}

export interface ImagePasteEventLike {
  clipboardData?: ClipboardDataLike | null
  preventDefault: () => void
}

export function isImageFile(
  file: Pick<File, 'name' | 'type'>,
  fallbackType?: string,
): boolean {
  const type = (file.type || fallbackType || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  if (type.startsWith('image/')) return true
  if (!type || type === 'application/octet-stream') {
    return IMAGE_FILE_EXTENSION_RE.test(file.name)
  }
  return false
}

export function extractClipboardImageFiles(
  clipboardData: ClipboardDataLike | null | undefined,
): File[] {
  if (!clipboardData) return []

  const fromItems: File[] = []
  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i]
      if (!item || item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file && isImageFile(file, item.type)) {
        fromItems.push(file)
      }
    }
  }

  const fromFiles: File[] = []
  if (clipboardData.files) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i]
      if (file && isImageFile(file)) {
        fromFiles.push(file)
      }
    }
  }

  // Browsers typically mirror pasted files in both items and files; pick the
  // more complete list so images are never uploaded twice.
  if (fromItems.length >= fromFiles.length && fromItems.length > 0) {
    return fromItems
  }
  return fromFiles
}

function extractLineBaseName(line: string): string {
  const trimmed = line.trim().replace(/^["']|["']$/g, '')
  if (!trimmed) return ''
  let normalized = trimmed
  if (/^file:\/\//i.test(normalized)) {
    try {
      normalized = decodeURIComponent(new URL(normalized).pathname)
    } catch {
      // Keep raw text when URL decoding fails.
    }
  }
  const parts = normalized.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] || normalized
}

export function shouldPreventDefaultOnImagePaste(
  clipboardData: ClipboardDataLike | null | undefined,
  imageFiles: Pick<File, 'name'>[],
): boolean {
  if (imageFiles.length === 0) return false
  const plainText = clipboardData?.getData?.('text/plain') ?? ''
  const lines = plainText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return true

  const fileNames = new Set(
    imageFiles.map((file) => file.name.trim().toLowerCase()).filter(Boolean),
  )
  if (fileNames.size === 0) return false

  return lines.every((line) =>
    fileNames.has(extractLineBaseName(line).toLowerCase()),
  )
}

export function handleImagePasteEvent(
  event: ImagePasteEventLike,
  onImages: (files: File[]) => void,
): boolean {
  const files = extractClipboardImageFiles(event.clipboardData)
  if (files.length === 0) return false
  if (shouldPreventDefaultOnImagePaste(event.clipboardData, files)) {
    event.preventDefault()
  }
  onImages(files)
  return true
}
