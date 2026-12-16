import { PictureOutlined, UploadOutlined } from '@ant-design/icons'
import { Button, message, Modal, Upload } from 'antd'
import {
  forwardRef,
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ForwardedRef,
} from 'react'
import { createPortal } from 'react-dom'
import { changePendingImages } from '../../../../hooks/usePendingImages'
import { useRecentImages } from '../../../../hooks/useRecentImages'
import { t, useAppLanguage } from '../../../../i18n'
import { isImageFile } from '../../../../utils/clipboardImage'
import { fetchLocalImageMetadata, localImageVariant } from '../../../../utils/imageUrls'
import {
  uploadInputImageBase64,
  uploadInputImageFile,
  uploadInputImageFromUrl,
} from '../../../../utils/uploadInputImage'
import {
  openGallery,
  type GalleryImageSelection,
} from '../../components/Gallery'
import { ImageUploadItem } from './ImageEdit/ImageUploadItem'
import {
  useImageEditUpload,
  type ImageEditTarget,
} from './ImageEdit/useImageEditUpload'
import { reorderItems, useImageReorder } from './ImageEdit/useImageReorder'

const ImageEditorModal = lazy(() =>
  import('./ImageEdit/ImageEditorModal').then((m) => ({
    default: m.ImageEditorModal,
  })),
)

export interface ImageUploadRef {
  uploadFiles: (files: File[]) => void
}

interface ImageUploadProps {
  value?: string[]
  onChange?: (urls: string[]) => void
  onUploadingChange?: (isUploading: boolean) => void
  onFirstImageSize?: (width: number, height: number) => void
}

export const ImageUpload = forwardRef<ImageUploadRef, ImageUploadProps>(
  ImageUploadComponent,
)

function ImageUploadComponent(
  {
    value = [],
    onChange,
    onUploadingChange,
    onFirstImageSize,
  }: ImageUploadProps,
  ref: ForwardedRef<ImageUploadRef>,
) {
  useAppLanguage()

  const uploadingCountRef = useRef(0)
  const { addRecentImages } = useRecentImages()

  const latestValueRef = useRef(value)
  latestValueRef.current = value
  const [replaceTarget, setReplaceTarget] = useState<ImageEditTarget | null>(
    null,
  )
  const [replacing, setReplacing] = useState(false)
  const replacingRef = useRef(false)

  const handleUploadCountChange = (delta: number) => {
    const newCount = Math.max(0, uploadingCountRef.current + delta)
    uploadingCountRef.current = newCount
    onUploadingChange?.(newCount > 0)
  }

  const {
    editTarget,
    openEditor,
    closeEditor,
    handleEditConfirm,
    handleEditCopy,
  } = useImageEditUpload({
    latestValueRef,
    uploadImageBase64: uploadInputImageBase64,
    handleUploadCountChange,
    onChange,
    addRecentImages,
  })

  const [editorLoaded, setEditorLoaded] = useState(false)
  useEffect(() => {
    if (editTarget) setEditorLoaded(true)
  }, [editTarget])

  const handleReplace = async (
    target: ImageEditTarget,
    loadUrl: () => Promise<string>,
    selection?: GalleryImageSelection,
  ) => {
    if (replacingRef.current) return
    replacingRef.current = true
    setReplacing(true)
    handleUploadCountChange(1)
    const assertCurrent = () => {
      if (latestValueRef.current[target.index] !== target.url) {
        throw new Error(t('图片列表已变化，请重新选择要替换的图片'))
      }
    }
    try {
      assertCurrent()
      const url = await loadUrl()
      assertCurrent()
      const newUrls = [...latestValueRef.current]
      newUrls[target.index] = url
      latestValueRef.current = newUrls
      onChange?.(newUrls)
      addRecentImages(url)
      setReplaceTarget(null)
      message.success(t('图片替换成功'))
      if (selection?.type === 'input') {
        try {
          await changePendingImages('remove', [selection.url])
        } catch (error) {
          message.error(
            error instanceof Error ? t(error.message) : t('请求失败'),
          )
        }
      }
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('图片替换失败'),
      )
    } finally {
      replacingRef.current = false
      setReplacing(false)
      handleUploadCountChange(-1)
    }
  }

  const handleUpload = async (file: File) => {
    handleUploadCountChange(1)
    try {
      const url = await uploadInputImageFile(file, {
        onPrepared: (blob) => {
          if (latestValueRef.current.length || !onFirstImageSize) return
          const src = URL.createObjectURL(blob)
          const img = new Image()
          img.onload = () => {
            URL.revokeObjectURL(src)
            onFirstImageSize(img.width, img.height)
          }
          img.onerror = () => URL.revokeObjectURL(src)
          img.src = src
        },
      })
      const newUrls = [...latestValueRef.current, url]
      latestValueRef.current = newUrls
      onChange?.(newUrls)
      addRecentImages(url)
      message.success(t('图片上传成功'))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('图片上传请求失败'),
      )
    } finally {
      handleUploadCountChange(-1)
    }
    return false
  }

  const handleUploadRef = useRef(handleUpload)
  handleUploadRef.current = handleUpload

  useImperativeHandle(
    ref,
    () => ({
      uploadFiles(files: File[]) {
        files.forEach((file) => {
          if (isImageFile(file)) {
            void handleUploadRef.current(file)
          }
        })
      },
    }),
    [],
  )

  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      if (
        e.dataTransfer?.types &&
        Array.from(e.dataTransfer.types).includes('Files')
      ) {
        if (
          e.target instanceof Element &&
          e.target.closest('.ant-upload-drag')
        ) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
      }
    }

    const handleDrop = (e: DragEvent) => {
      if (
        e.dataTransfer?.types &&
        Array.from(e.dataTransfer.types).includes('Files')
      ) {
        if (
          e.target instanceof Element &&
          e.target.closest('.ant-upload-drag')
        ) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
        const files = e.dataTransfer?.files
        if (files && files.length > 0) {
          Array.from(files).forEach((file) => {
            if (isImageFile(file)) {
              handleUploadRef.current(file)
            }
          })
        }
      }
    }

    window.addEventListener('dragover', handleDragOver, { capture: true })
    window.addEventListener('drop', handleDrop, { capture: true })

    return () => {
      window.removeEventListener('dragover', handleDragOver, { capture: true })
      window.removeEventListener('drop', handleDrop, { capture: true })
    }
  }, [])

  const handleRemove = (indexToRemove: number) => {
    const newUrls = latestValueRef.current.filter((_, i) => i !== indexToRemove)
    latestValueRef.current = newUrls
    onChange?.(newUrls)
  }

  const handleReorder = (fromIndex: number, toIndex: number) => {
    const newUrls = reorderItems(latestValueRef.current, fromIndex, toIndex)
    latestValueRef.current = newUrls
    onChange?.(newUrls)
  }

  const {
    listRef,
    activeDrag,
    displayEntries,
    setSlotRef,
    handleItemPointerDown,
    handleItemContextMenu,
  } = useImageReorder({
    urls: value,
    disabled: replacing || Boolean(editTarget) || Boolean(replaceTarget),
    onReorder: handleReorder,
  })

  return (
    <div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_88px] gap-2">
        <Upload
          accept="image/jpeg,image/png,image/webp"
          showUploadList={false}
          beforeUpload={handleUpload}
          multiple
          className="w-full min-w-0 [&_.ant-upload]:w-full"
        >
          <Button
            icon={<UploadOutlined />}
            className="h-auto! min-h-8 w-full py-1! text-xs! whitespace-nowrap"
          >
            {t('拖入/选择本地图片')}
          </Button>
        </Upload>
        <Button
          icon={<PictureOutlined />}
          className="h-auto! min-h-8 w-full min-w-0 py-1! whitespace-nowrap"
          onClick={() => {
            openGallery({
              onSelect: async (images: GalleryImageSelection[]) => {
                if (images.length === 0) {
                  return
                }

                handleUploadCountChange(images.length)
                try {
                  const processedUrls: string[] = []
                  for (const { url, type } of images) {
                    processedUrls.push(type === 'generated' ? await uploadInputImageFromUrl(url) : url)
                  }
                  if (!latestValueRef.current.length && onFirstImageSize) {
                    const metadata = localImageVariant(images[0].url, 'metadata')
                    const info = metadata && await fetchLocalImageMetadata(metadata).catch(() => null)
                    if (info && info.width && info.height) {
                      onFirstImageSize(info.width, info.height)
                    } else {
                      const img = new Image()
                      img.onload = () => onFirstImageSize(img.width, img.height)
                      img.src = processedUrls[0]
                    }
                  }
                  const newUrls = [...latestValueRef.current, ...processedUrls]
                  latestValueRef.current = newUrls
                  onChange?.(newUrls)
                  addRecentImages(processedUrls)
                  try {
                    await changePendingImages(
                      'remove',
                      images
                        .filter(({ type }) => type === 'input')
                        .map(({ url }) => url),
                    )
                  } catch (error) {
                    message.error(
                      error instanceof Error ? t(error.message) : t('请求失败'),
                    )
                  }
                } catch (error) {
                  message.error(
                    error instanceof Error
                      ? t(error.message)
                      : t('图库图片处理失败'),
                  )
                } finally {
                  handleUploadCountChange(-images.length)
                }
              },
            })
          }}
        >
          {t('图库')}
        </Button>
      </div>
      {value.length > 0 && (
        <div ref={listRef} className="mt-4 flex gap-2 overflow-x-auto pb-2">
          {displayEntries.map((entry, displayIndex) => (
            <ImageUploadItem
              key={`${entry.url}-${entry.originalIndex}`}
              url={entry.url}
              index={entry.originalIndex}
              displayIndex={displayIndex}
              sortable={value.length > 1}
              isPlaceholder={activeDrag?.fromIndex === entry.originalIndex}
              isDraggingAny={Boolean(activeDrag)}
              slotRef={(node) => setSlotRef(displayIndex, node)}
              onPointerDown={(event) =>
                handleItemPointerDown(entry.originalIndex, event)
              }
              onContextMenu={handleItemContextMenu}
              onRemove={handleRemove}
              onEdit={openEditor}
              onReplace={(target) => {
                if (!replacingRef.current) setReplaceTarget(target)
              }}
            />
          ))}
        </div>
      )}
      {activeDrag &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed top-0 left-0 z-[2000] overflow-hidden rounded-lg border-2 border-[var(--app-accent)] bg-[#20252d] shadow-2xl select-none"
            style={{
              width: activeDrag.width,
              height: activeDrag.height,
              transform: `translate3d(${activeDrag.clientX - activeDrag.grabOffsetX}px, ${activeDrag.clientY - activeDrag.grabOffsetY}px, 0) scale(1.05)`,
              willChange: 'transform',
            }}
          >
            <img
              src={activeDrag.url}
              alt=""
              draggable={false}
              className="h-full w-full object-cover select-none"
            />
            <span className="absolute top-0 left-0 rounded-br bg-[var(--app-accent)] px-1.5 text-[10px] leading-4 font-semibold text-[#101216]">
              {activeDrag.toIndex + 1}
            </span>
          </div>,
          document.body,
        )}
      <Modal
        title={t('替换图片')}
        open={!!replaceTarget}
        onCancel={() => {
          if (!replacingRef.current) setReplaceTarget(null)
        }}
        closable={!replacing}
        footer={null}
        destroyOnHidden
      >
        <p>{t('请选择替换图片的来源')}</p>
        <div className="flex flex-wrap gap-2">
          <Upload
            accept="image/jpeg,image/png,image/webp"
            showUploadList={false}
            multiple={false}
            disabled={replacing}
            beforeUpload={async (file) => {
              const target = replaceTarget
              if (target) {
                await handleReplace(target, () => uploadInputImageFile(file))
              }
              return false
            }}
          >
            <Button
              icon={<UploadOutlined />}
              disabled={replacing}
              loading={replacing}
            >
              {t('上传本地图片')}
            </Button>
          </Upload>
          <Button
            icon={<PictureOutlined />}
            disabled={replacing}
            onClick={() => {
              const target = replaceTarget
              if (!target) return
              setReplaceTarget(null)
              openGallery({
                maxCount: 1,
                onSelect: async ([image]) => {
                  if (!image) return
                  await handleReplace(
                    target,
                    async () =>
                      image.type === 'generated'
                        ? uploadInputImageFromUrl(image.url)
                        : image.url,
                    image,
                  )
                },
              })
            }}
          >
            {t('从图库选择')}
          </Button>
        </div>
      </Modal>
      {editorLoaded && (
        <Suspense fallback={null}>
          <ImageEditorModal
            open={!!editTarget}
            src={editTarget?.url || null}
            onCancel={closeEditor}
            onConfirm={handleEditConfirm}
            onConfirmCopy={handleEditCopy}
          />
        </Suspense>
      )}
    </div>
  )
}
