import { Button, Checkbox, InputNumber, Modal, Select, message } from 'antd'
import { useEffect, useRef, useState } from 'react'
import type { SheetLayout } from '../../../../../shared/sprite-sheet-gif'
import { t } from '../../../../i18n'

export function LocalSheetGif({ initial }: { initial: SheetLayout }) {
  const [open, setOpen] = useState(false)
  const [layout, setLayout] = useState(initial)
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<string>()
  const [busy, setBusy] = useState(false)
  const worker = useRef<Worker | null>(null)
  useEffect(() => () => worker.current?.terminate(), [])
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview)
    },
    [preview],
  )

  function resetPreview() {
    worker.current?.terminate()
    worker.current = null
    setBusy(false)
    setPreview(undefined)
  }
  function change(options: Partial<SheetLayout>) {
    resetPreview()
    setLayout({ ...layout, ...options })
  }
  function renderGif() {
    if (!file) return
    resetPreview()
    try {
      const job = new Worker(new URL('./sheetGif.worker.ts', import.meta.url), {
        type: 'module',
      })
      worker.current = job
      setBusy(true)
      job.onmessage = ({ data }) => {
        if (job !== worker.current) return
        resetPreview()
        if (data.error) message.error(t(data.error))
        else setPreview(URL.createObjectURL(data.gif))
      }
      job.onerror = () => {
        if (job !== worker.current) return
        resetPreview()
        message.error(t('本地合成失败，请检查帧图和浏览器支持'))
      }
      job.postMessage({ file, layout })
    } catch {
      resetPreview()
      message.error(t('本地合成失败，请检查帧图和浏览器支持'))
    }
  }

  return (
    <>
      <Button
        className="self-end"
        onClick={() => {
          setLayout(initial)
          setOpen(true)
        }}
      >
        {t('本地合成 GIF')}
      </Button>
      <Modal
        open={open}
        destroyOnHidden
        title={t('本地合成 GIF')}
        onCancel={() => {
          resetPreview()
          setFile(undefined)
          setOpen(false)
        }}
        footer={[
          <Button
            key="preview"
            type="primary"
            disabled={!file}
            loading={busy}
            onClick={renderGif}
          >
            {t('合成预览')}
          </Button>,
          <Button
            key="download"
            href={preview}
            disabled={!preview}
            download="animation.gif"
          >
            {t('下载 GIF')}
          </Button>,
        ]}
      >
        <p className="mb-3">
          {t('选择已保存的帧图。仅在浏览器中处理，不上传、不调用模型。')}
        </p>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="mb-3 w-full cursor-pointer file:mr-3 file:cursor-pointer file:rounded file:border file:px-3 file:py-1"
          onChange={(event) => {
            resetPreview()
            setFile(event.target.files?.[0])
          }}
        />
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ['columns', t('列数'), 1, 16, 1],
              ['rows', t('行数'), 1, 16, 1],
              ['frameCount', t('动画帧数'), 2, 16, 1],
              ['delay', t('每帧时长（毫秒）'), 20, 2000, 10],
            ] as const
          ).map(([key, label, min, max, step]) => (
            <label key={key}>
              {label}
              <InputNumber
                className="w-full!"
                min={min}
                max={max}
                step={step}
                precision={0}
                value={layout[key]}
                onChange={(value) => change({ [key]: value ?? min })}
              />
            </label>
          ))}
          <Select
            className="col-span-2"
            value={layout.playback ?? 'forward'}
            onChange={(playback) => change({ playback })}
            options={[
              { value: 'forward', label: t('顺序循环') },
              { value: 'reverse', label: t('倒序循环') },
              { value: 'bounce', label: t('往返循环') },
            ]}
          />
          <Checkbox
            checked={!!layout.removeGreen}
            onChange={(e) => change({ removeGreen: e.target.checked })}
          >
            {t('移除亮绿色（含主体）')}
          </Checkbox>
          <Checkbox
            checked={!!layout.align}
            onChange={(e) => change({ align: e.target.checked })}
          >
            {t('透明主体底部居中')}
          </Checkbox>
        </div>
        {preview && (
          <img
            src={preview}
            alt="GIF"
            className="mx-auto mt-3 max-h-64 max-w-full object-contain"
          />
        )}
      </Modal>
    </>
  )
}
