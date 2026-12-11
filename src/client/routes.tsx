import { lazy } from 'react'
import { Navigate } from 'react-router-dom'
import { t } from './i18n'
import { Home } from './pages/common/Home'

const CharacterCardPage = lazy(() =>
  import('./pages/common/CharacterCard').then((m) => ({
    default: m.CharacterCardPage,
  })),
)
const TemplateManagementPage = lazy(() =>
  import('./pages/common/TemplateManagement').then((m) => ({
    default: m.TemplateManagementPage,
  })),
)
const TemplateEditorPage = lazy(() =>
  import('./pages/common/TemplateEditor').then((m) => ({
    default: m.TemplateEditorPage,
  })),
)
const TaskManagementPage = lazy(() =>
  import('./pages/common/TaskManagement').then((m) => ({
    default: m.TaskManagementPage,
  })),
)

export const appRoutes = [
  {
    path: '/perler-bead',
    get label() {
      return t('拼豆 / 像素图')
    },
    element: (
      <Navigate to="/studio" state={{ studioTool: 'perler-bead' }} replace />
    ),
    key: 'perler-bead',
  },
  {
    path: '/',
    get label() {
      return t('工作台')
    },
    element: <Home />,
    key: 'home',
  },
  {
    path: '/character-card',
    get label() {
      return t('角色卡生成')
    },
    element: <CharacterCardPage />,
    key: 'character-card',
  },
  {
    path: '/templates',
    get label() {
      return t('模板管理')
    },
    element: <TemplateManagementPage />,
    key: 'templates',
  },
  {
    path: '/template-editor',
    get label() {
      return t('模板编辑器')
    },
    element: <TemplateEditorPage />,
    key: 'template-editor',
  },
  {
    path: '/tasks',
    get label() {
      return t('任务列表管理')
    },
    element: <TaskManagementPage />,
    key: 'tasks',
  },
  {
    path: '/studio',
    get label() {
      return t('工作室')
    },
    element: null,
    key: 'studio',
  },
]
