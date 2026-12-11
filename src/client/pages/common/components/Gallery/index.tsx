export interface GalleryImageSelection {
  url: string
  type: 'input' | 'generated'
}

let opening = false

export function openGallery(options: {
  onSelect: (images: GalleryImageSelection[]) => void
  maxCount?: number
}) {
  if (opening) return
  opening = true
  void import('./GalleryModalContent')
    .then((mod) => mod.mountGalleryModal(options))
    .finally(() => {
      opening = false
    })
}
