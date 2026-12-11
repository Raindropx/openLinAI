import type { OpenSettingModalOptions } from './SettingModalContent'

export { isAdmin } from './isAdmin'

let opening = false

export function openSettingModal(options?: OpenSettingModalOptions) {
  if (opening) return
  opening = true
  void import('./SettingModalContent')
    .then((mod) => mod.mountSettingModal(options))
    .finally(() => {
      opening = false
    })
}
