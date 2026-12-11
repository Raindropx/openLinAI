let opening = false

export function openNotificationModal() {
  if (opening) return
  opening = true
  void import('./NotificationModalContent')
    .then((mod) => mod.mountNotificationModal())
    .finally(() => {
      opening = false
    })
}
