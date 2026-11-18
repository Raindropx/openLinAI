import { BellOutlined } from '@ant-design/icons'
import { useLocalStorageState } from 'ahooks'
import { Switch } from 'antd'
import { useEffect, useRef } from 'react'
import type { Task } from '../../../../../server/common/task-manager'
import { t, useAppLanguage } from '../../../../i18n'

interface TaskListFinishedAlertButtonProps {
  tasks: Task[]
}

export function TaskListFinishedAlertButton({
  tasks,
}: TaskListFinishedAlertButtonProps) {
  useAppLanguage()

  const [notifyEnabled, setNotifyEnabled] = useLocalStorageState(
    'taskCompletionNotification',
    { defaultValue: false },
  )

  const handleNotifyChange = (checked: boolean) => {
    if (checked && Notification.permission === 'default') {
      Notification.requestPermission()
    }
    setNotifyEnabled(checked)
  }

  // 通知逻辑
  const prevTasksRef = useRef<Task[]>([])
  useEffect(() => {
    if (!notifyEnabled) {
      prevTasksRef.current = tasks
      return
    }

    const prevTasks = prevTasksRef.current
    if (prevTasks.length > 0 && tasks.length > 0) {
      const isAllDone = tasks.every(
        (t) => t.status === 'completed' || t.status === 'failed',
      )

      if (isAllDone && Notification.permission === 'granted') {
        const prevActiveIds = new Set<string>()
        for (const pt of prevTasks) {
          if (pt.status === 'pending' || pt.status === 'running') {
            prevActiveIds.add(pt.id)
          }
        }
        const hasNewlyFinishedTask =
          prevActiveIds.size > 0 &&
          tasks.some(
            (t) =>
              (t.status === 'completed' || t.status === 'failed') &&
              prevActiveIds.has(t.id),
          )

        if (hasNewlyFinishedTask) {
          new Notification(t('LinAI 所有任务已完成'), {
            body: t('请在任务列表查看详情'),
          })
        }
      }
    }

    prevTasksRef.current = tasks
  }, [tasks, notifyEnabled])

  return (
    <div className="hidden items-center gap-2 sm:flex">
      <span className="text-sm text-slate-400">
        <BellOutlined /> {t('完成提醒')}
      </span>
      <Switch
        checked={notifyEnabled}
        onChange={handleNotifyChange}
        size="small"
      />
    </div>
  )
}
