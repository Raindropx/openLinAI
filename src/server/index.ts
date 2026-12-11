import './polyfills'
import 'dotenv/config'
import './startup-migrations'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import * as path from 'path'
import chatApi from './api/chat'
import characterCardApi from './api/common/character-card'
import configApi from './api/common/config'
import logApi from './api/common/log'
import resourcesApi from './api/common/resources'
import pendingImagesApi from './api/common/pending-images'
import staticApi from './api/common/static'
import stylePresetApi from './api/common/style-preset'
import taskApi from './api/common/task'
import templateApi from './api/common/template'
import gptImageApi from './api/gpt-image'
import modelCatalogApi from './api/model-catalog'
import studioApi from './api/studio'
import videoApi from './api/video'
import { videoManager } from './module/video/manager'
import styleAnalyzeApi from './api/style-analyze'
import veniceApi from './api/venice'
import yunwuTokenApi from './api/yunwu-token'
import { startThumbnailCacheMaintenance } from './common/static'

const app = new Hono()

const routes = app
  // module
  .route('/api/chat', chatApi)
  .route('/api/model-catalog', modelCatalogApi)
  .route('/api/venice', veniceApi)
  .route('/api/style-analyze', styleAnalyzeApi)
  .route('/api/gptImage', gptImageApi)
  .route('/api/gptImage', yunwuTokenApi)
  // common
  .route('/api/task', taskApi)
  .route('/api/studio', studioApi)
  .route('/api/studio/videos', videoApi)
  .route('/api/character-card', characterCardApi)
  .route('/api/template', templateApi)
  .route('/api/style-preset', stylePresetApi)
  .route('/api/log', logApi)
  .route('/api/resources', resourcesApi)
  .route('/api/pending-images', pendingImagesApi)
  .route('/api/static', staticApi)
  .route('/api/config', configApi)
export type AppType = typeof routes

export const BACKEND_PORT = process.env.PORT
  ? Number(process.env.PORT)
  : process.env.NODE_ENV !== 'development'
    ? 3000
    : 3001

if (process.env.NODE_ENV !== 'development') {
  // Production serving of static files
  const clientPath = path.resolve(__dirname, '../client')
  const serveClientIndex = serveStatic({
    root: clientPath,
    path: 'index.html',
  })

  app.use('/assets/*', async (c, next) => {
    await next()
    if (c.res.status === 200) {
      c.res.headers.set('Cache-Control', 'public, max-age=31536000, immutable')
    }
  })
  app.use('/*', serveStatic({ root: clientPath }))
  app.get('*', async (c, next) => {
    const isApiRequest = c.req.path === '/api' || c.req.path.startsWith('/api/')
    const acceptsHtml = c.req.header('Accept')?.includes('text/html')

    if (isApiRequest || !acceptsHtml) return next()

    // BrowserRouter routes only exist in the client. On a direct visit or
    // refresh, serve the SPA entry and let React Router resolve the URL.
    c.header('Cache-Control', 'no-cache')
    return serveClientIndex(c, next)
  })
}

const server = serve(
  {
    fetch: app.fetch,
    port: BACKEND_PORT,
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`)
    startThumbnailCacheMaintenance()
    void videoManager.start().catch(() => console.error('视频后台任务恢复失败，请检查任务数据目录'))
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.OPEN_BROWSER !== 'false'
    ) {
      const url = `http://localhost:${info.port}`
      const { exec } = require('child_process')
      const start =
        process.platform == 'darwin'
          ? 'open'
          : process.platform == 'win32'
            ? 'start'
            : 'xdg-open'
      exec(`${start} ${url}`)
    }
  },
)

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  // Finish durable video checkpoints before the process exits. A hard kill still
  // recovers from the last periodic checkpoint on the next startup.
  const deadline = setTimeout(() => process.exit(1), 15000)
  deadline.unref()
  server.close(() => {})
  try {
    await videoManager.stop()
    if ('closeAllConnections' in server) server.closeAllConnections()
    clearTimeout(deadline)
    process.exit(0)
  } catch {
    process.exit(1)
  }
}
process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())

export default app
