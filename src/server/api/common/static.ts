import { zValidator } from '@hono/zod-validator'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  IMAGE_UPLOAD_REQUEST_MAX_BYTES,
  ImageUploadTooLargeError,
  deleteUnreferencedImages,
  getImageInfo,
  getGalleryReferences,
  getThumbnailCacheStatus,
  listImages,
  openImageDirectory,
  serveImage,
  startThumbnailCacheRebuild,
  uploadInputImage,
} from '../../common/static'

import {
  BrowserConversionRequired,
  UploadBusyError,
  uploadBinaryImage,
  uploadLocalImage,
  withReferenceUpload,
} from '../../common/static/referenceUpload'

const serializeUpload: MiddlewareHandler = async (c, next) => {
  try {
    await withReferenceUpload(async () => {
      c.req.raw.signal.throwIfAborted()
      await next()
    })
  } catch (error) {
    if (error instanceof UploadBusyError)
      return c.json({ success: false, error: error.message }, 503)
    throw error
  }
}

async function handleReference(c: Context, upload: () => Promise<{ url: string }>) {
  try {
    const { url } = await upload()
    return c.json({ success: true, url })
  } catch (error) {
    if (error instanceof ImageUploadTooLargeError)
      return c.json({ success: false, error: error.message }, 413)
    if (error instanceof BrowserConversionRequired)
      return c.json({ success: false, browserConversion: true }, 415)
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT')
      return c.json({ success: false, error: '图片不存在或地址无效' }, 404)
    return c.json({ success: false, error: '图片处理失败' }, 400)
  }
}

const staticApi = new Hono()
  .get('/images/references', async (c) => {
    c.header('Cache-Control', 'no-store')
    try { return c.json({ success: true as const, data: await getGalleryReferences() }) }
    catch (error) { return c.json({ success: false as const, error: (error as Error).message }, 500) }
  })
  .get('/images/thumbnail-cache', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ success: true as const, data: getThumbnailCacheStatus() })
  })
  .post('/images/thumbnail-cache/rebuild', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(
      { success: true as const, data: startThumbnailCacheRebuild() },
      202,
    )
  })
  .post(
    '/images/upload-binary',
    zValidator('query', z.object({
      maxDimension: z.coerce.number().int().min(64).max(2048).optional(),
    })),
    serializeUpload,
    (c) => {
      const { maxDimension } = c.req.valid('query')
      return handleReference(c, () => uploadBinaryImage(c.req.raw, maxDimension))
    },
  )
  .post(
    '/images/from-local',
    serializeUpload,
    bodyLimit({ maxSize: 2048 }),
    zValidator('json', z.object({
      source: z.enum(['generated', 'input', 'studio']),
      id: z.string().min(1).max(255),
      maxDimension: z.number().int().min(64).max(2048).optional(),
    })),
    (c) => {
      const { source, id, maxDimension } = c.req.valid('json')
      return handleReference(c, () => uploadLocalImage(source, id, maxDimension, c.req.raw.signal))
    },
  )
  .post(
    '/images/upload',
    serializeUpload,
    bodyLimit({
      maxSize: IMAGE_UPLOAD_REQUEST_MAX_BYTES,
      onError: (c) =>
        c.json(
          {
            success: false as const,
            error: '图片过大，请上传不超过 16 MiB 的图片',
          },
          413,
        ),
    }),
    zValidator(
      'json',
      z.object({
        image: z.string(),
        maxDimension: z.number().int().min(64).max(2048).optional(),
      }),
    ),
    async (c) => {
      const { image, maxDimension } = c.req.valid('json')

      try {
        const result = await uploadInputImage(image, { maxDimension })

        return c.json({
          success: true,
          url: result.url,
        })
      } catch (error: any) {
        if (!(error instanceof ImageUploadTooLargeError)) {
          console.error('Image upload failed:', error)
        }
        return c.json(
          {
            success: false as const,
            error: error?.message || 'Image processing failed',
          },
          error instanceof ImageUploadTooLargeError ? 413 : 500,
        )
      }
    },
  )
  .get(
    '/images/generated/:filename',
    zValidator('param', z.object({ filename: z.string() })),
    zValidator(
      'query',
      z.object({
        thumb: z.string().optional(),
        preview: z.string().optional(),
        metadata: z.string().optional(),
      }),
    ),
    async (c) => {
      const { filename } = c.req.valid('param')
      const { thumb, metadata, preview } = c.req.valid('query')
      if (metadata === 'true') {
        const info = await getImageInfo('generated', filename)
        if (!info) return c.notFound()
        c.header('Cache-Control', 'public, max-age=86400, immutable')
        return c.json(info)
      }

      const result = await serveImage({
        type: 'generated',
        filename,
        thumb: thumb === 'true',
        preview: preview === 'true',
        headOnly: c.req.method === 'HEAD',
        ifNoneMatch: c.req.header('If-None-Match'),
        signal: c.req.raw.signal,
      })

      if (!result) {
        return c.notFound()
      }

      return result
    },
  )
  .get(
    '/images/input/:filename',
    zValidator('param', z.object({ filename: z.string() })),
    zValidator(
      'query',
      z.object({
        thumb: z.string().optional(),
        metadata: z.string().optional(),
      }),
    ),
    async (c) => {
      const { filename } = c.req.valid('param')
      const { thumb, metadata } = c.req.valid('query')
      if (metadata === 'true') {
        const info = await getImageInfo('input', filename)
        if (!info) return c.notFound()
        c.header('Cache-Control', 'public, max-age=86400, immutable')
        return c.json(info)
      }

      const result = await serveImage({
        type: 'input',
        filename,
        thumb: thumb === 'true',
        headOnly: c.req.method === 'HEAD',
        ifNoneMatch: c.req.header('If-None-Match'),
        signal: c.req.raw.signal,
      })

      if (!result) {
        return c.notFound()
      }

      return result
    },
  )
  .post('/images/generated/open-dir', async (c) => {
    try {
      openImageDirectory('generated')
      return c.json({ success: true })
    } catch (error: any) {
      return c.json({ success: false, error: error.message }, 500)
    }
  })
  .post('/images/input/open-dir', async (c) => {
    try {
      openImageDirectory('input')
      return c.json({ success: true })
    } catch (error: any) {
      return c.json({ success: false, error: error.message }, 500)
    }
  })
  .post(
    '/images/delete-unreferenced',
    zValidator(
      'json',
      z.object({
        type: z.enum(['input', 'generated']),
        urls: z.array(z.string()).optional(),
      }),
    ),
    async (c) => {
      try {
        const { type, urls } = c.req.valid('json')
        const result = await deleteUnreferencedImages({ type, urls })

        return c.json({ success: true, ...result })
      } catch (error: any) {
        return c.json({ success: false, error: error.message }, 500)
      }
    },
  )
  .get('/images/list', async (c) => {
    try {
      return c.json({ success: true, data: await listImages() })
    } catch (error: any) {
      return c.json({ success: false, error: error.message }, 500)
    }
  })

export default staticApi
