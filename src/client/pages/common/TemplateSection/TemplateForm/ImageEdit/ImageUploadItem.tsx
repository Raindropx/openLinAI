import {
  CloseCircleFilled,
  EditOutlined,
  SwapOutlined,
} from '@ant-design/icons'
import { Image as AntImage, Button, Tooltip } from 'antd'
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { t, useAppLanguage } from '../../../../../i18n'

interface ImageUploadItemProps {
  url: string
  index: number
  displayIndex?: number
  sortable?: boolean
  isPlaceholder?: boolean
  isDraggingAny?: boolean
  slotRef?: (node: HTMLDivElement | null) => void
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onRemove: (index: number) => void
  onEdit: (target: { index: number; url: string }) => void
  onReplace: (target: { index: number; url: string }) => void
}

export function ImageUploadItem({
  url,
  index,
  displayIndex = index,
  sortable = false,
  isPlaceholder = false,
  isDraggingAny = false,
  slotRef,
  onPointerDown,
  onContextMenu,
  onRemove,
  onEdit,
  onReplace,
}: ImageUploadItemProps) {
  useAppLanguage()

  return (
    <div
      ref={slotRef}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu}
      onDragStart={(event) => event.preventDefault()}
      title={sortable && !isDraggingAny ? t('按住拖动可调整顺序') : undefined}
      className={`group relative h-[120px] w-20 shrink-0 overflow-hidden rounded-lg select-none [-webkit-touch-callout:none] [&_img]:select-none [&_img]:[-webkit-user-drag:none] ${
        isPlaceholder
          ? 'border-2 border-dashed border-[var(--app-accent)] bg-[var(--app-accent-soft)]'
          : 'border border-[#343a44] bg-[#20252d] shadow-sm'
      } ${
        sortable && !isDraggingAny
          ? 'cursor-grab [&_.ant-image-mask]:cursor-grab!'
          : ''
      }`}
    >
      {sortable && (
        <span
          className={`pointer-events-none absolute top-0 left-0 z-20 rounded-br px-1.5 text-[10px] leading-4 font-semibold ${
            isPlaceholder
              ? 'bg-[var(--app-accent)] text-[#101216]'
              : 'bg-black/65 text-white'
          }`}
        >
          {displayIndex + 1}
        </span>
      )}
      {!isPlaceholder && (
        <button
          type="button"
          data-no-drag="true"
          aria-label={t('删除图片')}
          className={`absolute top-0 right-1 z-20 cursor-pointer border-0 bg-transparent p-0 text-xl text-red-500 drop-shadow-md transition-all ${
            isDraggingAny ? 'pointer-events-none' : ''
          }`}
          onClick={(event) => {
            event.stopPropagation()
            onRemove(index)
          }}
        >
          <CloseCircleFilled />
        </button>
      )}
      <div
        className={
          isPlaceholder
            ? 'pointer-events-none opacity-25'
            : isDraggingAny
              ? 'pointer-events-none'
              : undefined
        }
      >
        <AntImage
          src={url}
          alt={`preview-${index}`}
          width={80}
          height={120}
          draggable={false}
          className="object-cover"
          preview={isDraggingAny ? false : { src: url }}
        />
      </div>
      {!isPlaceholder && (
        <div
          data-no-drag="true"
          className={`absolute right-0 bottom-0 left-0 z-10 flex justify-center bg-black/60 py-1 opacity-100 transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100 ${
            isDraggingAny ? 'pointer-events-none opacity-0!' : ''
          }`}
          onClick={(event) => event.stopPropagation()}
        >
          <Tooltip title={t('编辑图片')}>
            <Button
              type="text"
              size="small"
              aria-label={t('编辑图片')}
              icon={<EditOutlined />}
              className="text-white! hover:bg-white/20!"
              onClick={(event) => {
                event.stopPropagation()
                onEdit({ index, url })
              }}
            />
          </Tooltip>
          <Tooltip title={t('替换图片')}>
            <Button
              type="text"
              size="small"
              aria-label={t('替换图片')}
              icon={<SwapOutlined />}
              className="text-white! hover:bg-white/20!"
              onClick={(event) => {
                event.stopPropagation()
                onReplace({ index, url })
              }}
            />
          </Tooltip>
        </div>
      )}
    </div>
  )
}
