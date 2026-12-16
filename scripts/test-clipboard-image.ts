import assert from 'node:assert/strict'
import {
  extractClipboardImageFiles,
  handleImagePasteEvent,
  isImageFile,
  shouldPreventDefaultOnImagePaste,
  type ClipboardDataLike,
} from '../src/client/utils/clipboardImage'

function fakeFile(name: string, type: string): File {
  return new File(['stub'], name, { type })
}

function itemFor(file: File, kind = 'file', type = file.type) {
  return {
    kind,
    type,
    getAsFile: () => (kind === 'file' ? file : null),
  }
}

function main() {
  // 1. MIME type and extension fallback detection
  assert.equal(isImageFile(fakeFile('screenshot.png', 'image/png')), true)
  assert.equal(isImageFile(fakeFile('photo.webp', '')), true)
  assert.equal(
    isImageFile(fakeFile('picture.jfif', 'application/octet-stream')),
    true,
  )
  assert.equal(isImageFile(fakeFile('doc.pdf', 'application/pdf')), false)
  assert.equal(isImageFile(fakeFile('notes.txt', '')), false)
  assert.equal(isImageFile(fakeFile('blob', ''), 'image/png'), true)

  // 2. Deduplicates mirrored items and files
  const png = fakeFile('image.png', 'image/png')
  const mirrored: ClipboardDataLike = {
    items: [itemFor(png)],
    files: [png],
    getData: () => '',
  }
  assert.deepEqual(extractClipboardImageFiles(mirrored), [png])

  // 3. Prefers larger list when clipboardData.files exposes multiple copied files
  const img1 = fakeFile('a.png', 'image/png')
  const img2 = fakeFile('b.webp', '')
  const txt = fakeFile('readme.txt', 'text/plain')
  const multiFiles: ClipboardDataLike = {
    items: [itemFor(img1)],
    files: [img1, txt, img2],
    getData: () => '',
  }
  assert.deepEqual(extractClipboardImageFiles(multiFiles), [img1, img2])

  // 4. Works when clipboardData.files is empty (screenshot bitmap in items only)
  const itemsOnly: ClipboardDataLike = {
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      itemFor(png),
    ],
    files: [],
    getData: () => '',
  }
  assert.deepEqual(extractClipboardImageFiles(itemsOnly), [png])

  // 5. Prevents default when pasting pure image or file-manager filename text
  assert.equal(
    shouldPreventDefaultOnImagePaste({ getData: () => '' }, [png]),
    true,
  )
  assert.equal(
    shouldPreventDefaultOnImagePaste(
      { getData: () => 'a.png\nb.webp' },
      [img1, img2],
    ),
    true,
  )
  assert.equal(
    shouldPreventDefaultOnImagePaste(
      { getData: () => 'file:///Users/me/My%20Photo.png' },
      [fakeFile('My Photo.png', 'image/png')],
    ),
    true,
  )
  assert.equal(
    shouldPreventDefaultOnImagePaste(
      { getData: () => 'C:\\Users\\me\\a.png' },
      [img1],
    ),
    true,
  )

  // 6. Preserves default paste when clipboard contains real text alongside image
  assert.equal(
    shouldPreventDefaultOnImagePaste(
      { getData: () => 'A sunset over mountains' },
      [png],
    ),
    false,
  )

  // 7. handleImagePasteEvent behavior
  let prevented = false
  let received: File[] = []
  const handledPlainText = handleImagePasteEvent(
    {
      clipboardData: {
        items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
        files: [],
        getData: () => 'plain prompt text',
      },
      preventDefault: () => {
        prevented = true
      },
    },
    (files) => {
      received = files
    },
  )
  assert.equal(handledPlainText, false)
  assert.equal(prevented, false)
  assert.deepEqual(received, [])

  const handledImage = handleImagePasteEvent(
    {
      clipboardData: {
        items: [itemFor(img1), itemFor(img2)],
        files: [img1, img2],
        getData: () => 'a.png\r\nb.webp',
      },
      preventDefault: () => {
        prevented = true
      },
    },
    (files) => {
      received = files
    },
  )
  assert.equal(handledImage, true)
  assert.equal(prevented, true)
  assert.deepEqual(received, [img1, img2])

  prevented = false
  received = []
  const handledMixed = handleImagePasteEvent(
    {
      clipboardData: {
        items: [itemFor(png)],
        files: [png],
        getData: () => 'cyberpunk city at night',
      },
      preventDefault: () => {
        prevented = true
      },
    },
    (files) => {
      received = files
    },
  )
  assert.equal(handledMixed, true)
  assert.equal(prevented, false)
  assert.deepEqual(received, [png])

  console.log('clipboard image paste tests passed')
}

main()
