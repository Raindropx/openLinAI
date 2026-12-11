import {
  ArrowLeftOutlined,
  ArrowUpOutlined,
  CaretLeftOutlined,
  CaretRightOutlined,
  DeleteOutlined,
  DownloadOutlined,
  InboxOutlined,
  MoreOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  SaveOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import {
  Alert,
  Button,
  Dropdown,
  Form,
  Image,
  InputNumber,
  message,
  Modal,
  Segmented,
  Spin,
  Tag,
  theme,
  Tooltip,
} from 'antd'
import { saveAs } from 'file-saver'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  STUDIO_TOOLS,
  studioFileUrl,
  studioMetadataUrl,
  studioSourceLabel,
  studioSourceTypeLabels,
  studioThumbnailUrl,
  type StudioItem,
  type StudioTool,
} from '../../../../shared/studio'
import type {
  NovelAIStudioGenerateRequest,
  StudioProviderSettings,
} from '../../../../shared/studio-generation'
import type { VideoRequest } from '../../../../shared/video'
import { useLocalSetting } from '../../../hooks/useLocalSetting'
import { useThumbnailCacheVersion } from '../../../hooks/useThumbnailCacheVersion'
import { t, useAppLanguage } from '../../../i18n'
import { subscribeResource } from '../../../service/resources'
import { useGlobalStore } from '../../../store/global'
import { getSecondaryAccentColor, useAppTheme } from '../../../theme'
import {
  fetchLocalImageMetadata,
  getCachedImageMetadata,
} from '../../../utils/imageUrls'
import {
  getStudioProviderSettings,
  studioJson,
  studioRequest,
  uploadStudioFile,
} from './api'
import { GeneratedImageShelf } from './GeneratedImageShelf'
import { ProviderBalance } from './ProviderBalance'
import type { StudioGenerationParameters } from './studio-parameters'
import { studioGenerationParameters } from './studio-parameters'
import {
  readStudioPresets,
  StudioPresetShelf,
  type StudioPreset,
} from './studio-presets'
import './studio.css'
import { PHOTOPEA_URL, usePhotopea } from './usePhotopea'

const CivitaiStudio = lazy(() =>
  import('./CivitaiStudio').then((module) => ({
    default: module.CivitaiStudio,
  })),
)
const VideoStudio = lazy(() =>
  import('./VideoStudio').then((module) => ({
    default: module.VideoStudio,
  })),
)
const NovelAIStudio = lazy(() =>
  import('./NovelAIStudio').then((module) => ({
    default: module.NovelAIStudio,
  })),
)
const PerlerBead = lazy(() =>
  import('../../module/PerlerBead').then((module) => ({
    default: module.PerlerBead,
  })),
)

function StudioShelfImage({ item }: { item: StudioItem }) {
  useAppLanguage()
  const thumbnailVersion = useThumbnailCacheVersion()
  const metadataUrl =
    item.width && item.height ? undefined : studioMetadataUrl(item.id)
  const cachedMetadata = getCachedImageMetadata(metadataUrl)
  const [fallbackSize, setFallbackSize] = useState<{
    id: string
    width: number
    height: number
  } | null>(() =>
    cachedMetadata?.width && cachedMetadata.height
      ? {
          id: item.id,
          width: cachedMetadata.width,
          height: cachedMetadata.height,
        }
      : null,
  )

  useEffect(() => {
    if (!metadataUrl) return
    const cached = getCachedImageMetadata(metadataUrl)
    if (cached?.width && cached.height) {
      setFallbackSize({
        id: item.id,
        width: cached.width,
        height: cached.height,
      })
      return
    }
    let cancelled = false
    fetchLocalImageMetadata(metadataUrl)
      .then((metadata) => {
        if (!cancelled && metadata.width && metadata.height) {
          setFallbackSize({
            id: item.id,
            width: metadata.width,
            height: metadata.height,
          })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [item.id, metadataUrl])

  const resolvedWidth =
    item.width ?? (fallbackSize?.id === item.id ? fallbackSize.width : undefined)
  const resolvedHeight =
    item.height ??
    (fallbackSize?.id === item.id ? fallbackSize.height : undefined)

  return (
    <>
      <img
        src={studioThumbnailUrl(item.id, item.format, thumbnailVersion)}
        alt={item.name}
        loading="lazy"
        decoding="async"
        draggable={false}
      />
      {resolvedWidth && resolvedHeight && (
        <span className="studio-item-resolution">
          {resolvedWidth}×{resolvedHeight}
        </span>
      )}
    </>
  )
}

export function StudioPage({ active = true }: { active?: boolean }) {
  useAppLanguage()

  const { token } = theme.useToken()
  const { mode } = useAppTheme()
  const navigate = useNavigate()
  const location = useLocation()
  const { gptImageSettings } = useLocalSetting()
  const startPage = gptImageSettings.studioStartPage
  const [items, setItems] = useState<StudioItem[]>([])
  const [providerSettings, setProviderSettings] =
    useState<StudioProviderSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<StudioTool>(startPage)
  const wasActive = useRef(false)
  const [perlerVisited, setPerlerVisited] = useState(
    startPage === 'perler-bead',
  )
  const [novelaiVisited, setNovelaiVisited] = useState(startPage === 'novelai')
  const [civitaiVisited, setCivitaiVisited] = useState(startPage === 'civitai')
  const [photopeaVisited, setPhotopeaVisited] = useState(
    startPage === 'photopea',
  )
  const [perlerImage, setPerlerImage] = useState<{ id: number; url: string }>()
  const [perlerShelfExpanded, setPerlerShelfExpanded] = useState(false)
  const [videoShelfExpanded, setVideoShelfExpanded] = useState(false)
  const [videoReference, setVideoReference] = useState<{ id: number; url: string }>()
  const [videoRequest, setVideoRequest] = useState<{ id: number; request: VideoRequest }>()
  const [perlerShelfTab, setPerlerShelfTab] = useState<'files' | 'generated'>(
    'files',
  )
  const [shelfTab, setShelfTab] = useState<'files' | 'presets'>('files')
  const [presets, setPresets] = useState(readStudioPresets)
  const [novelaiPreset, setNovelaiPreset] = useState<{
    id: number
    preset: StudioPreset
  }>()
  const [civitaiPreset, setCivitaiPreset] = useState<{
    id: number
    preset: StudioPreset
  }>()
  const [novelaiPanel, setNovelaiPanel] = useState<'parameters' | 'canvas'>(
    'canvas',
  )
  const [civitaiPanel, setCivitaiPanel] = useState<'parameters' | 'canvas'>(
    'canvas',
  )
  const [selectedItemId, setSelectedItemId] = useState<string>()
  const [novelaiRequest, setNovelaiRequest] = useState<{
    id: number
    request: NovelAIStudioGenerateRequest
  }>()
  const [novelaiParameters, setNovelaiParameters] = useState<{
    id: number
    values: StudioGenerationParameters
  }>()
  const [civitaiParameters, setCivitaiParameters] = useState<{
    id: number
    values: StudioGenerationParameters
  }>()
  const [novelaiReference, setNovelaiReference] = useState<{
    id: number
    itemId: string
  }>()
  const [civitaiReference, setCivitaiReference] = useState<{
    id: number
    itemId: string
  }>()
  const signal = useRef(0)
  const [mobileShelf, setMobileShelf] = useState(false)
  const [working, setWorking] = useState(false)
  const workingRef = useRef(false)
  const [dragged, setDragged] = useState<string | null>(null)
  const [externalDrag, setExternalDrag] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [preview, setPreview] = useState<StudioItem | null>(null)
  const [width, setWidth] = useState(1024)
  const [height, setHeight] = useState(1024)
  const fileInput = useRef<HTMLInputElement>(null)
  const openAfterImport = useRef(false)
  const [frameKey, setFrameKey] = useState(0)
  const [modal, modalContext] = Modal.useModal()
  const fetchSequence = useRef(0)
  const refresh = useCallback(async () => {
    const sequence = ++fetchSequence.current
    try {
      const list = await studioRequest<StudioItem[]>('/items')
      if (sequence === fetchSequence.current) {
        setItems(list)
        setError('')
      }
    } catch (failure) {
      if (sequence === fetchSequence.current)
        setError(
          failure instanceof Error ? failure.message : t('暂存台读取失败'),
        )
    } finally {
      if (sequence === fetchSequence.current) setLoading(false)
    }
  }, [])
  const addItem = (item: StudioItem) => {
    setItems((list) => [item, ...list.filter((entry) => entry.id !== item.id)])
    void refresh()
  }
  const addItems = (added: StudioItem[]) => {
    const ids = new Set(added.map((item) => item.id))
    setItems((list) => [...added, ...list.filter((item) => !ids.has(item.id))])
    if (added[0]) setSelectedItemId(added[0].id)
    void refresh()
  }
  const pick = (open: boolean) => {
    openAfterImport.current = open
    fileInput.current?.click()
  }

  // A keyed child owns the bridge so an explicit reload resets all command state.
  const editorRef = useRef<EditorHandle | null>(null)
  const pendingEditorAction = useRef<
    ((editor: EditorHandle) => Promise<void> | void) | null
  >(null)

  const runInPhotopea = (
    work: (editor: EditorHandle) => Promise<void> | void,
  ) => {
    setPhotopeaVisited(true)
    setTab('photopea')
    setMobileShelf(false)
    if (editorRef.current) {
      return Promise.resolve(work(editorRef.current))
    }
    return new Promise<void>((resolve, reject) => {
      pendingEditorAction.current = async (editor) => {
        try {
          await work(editor)
          resolve()
        } catch (err) {
          reject(err)
        }
      }
    })
  }

  useEffect(() => {
    if (active && !wasActive.current) {
      setTab(startPage)
      setMobileShelf(false)
    }
    wasActive.current = active
  }, [active, startPage])

  useEffect(() => {
    const state = location.state as {
      novelaiRequest?: NovelAIStudioGenerateRequest
      videoRequest?: VideoRequest
      studioTool?: string
    } | null
    if (!active || (!state?.novelaiRequest && !state?.videoRequest && state?.studioTool !== 'perler-bead')) return
    if (state.videoRequest) {
      setVideoRequest({ id: ++signal.current, request: state.videoRequest })
      setTab('video')
    } else if (state.novelaiRequest) {
      setNovelaiRequest({ id: Date.now(), request: state.novelaiRequest })
      setNovelaiVisited(true)
      setTab('novelai')
      setNovelaiPanel('parameters')
    } else {
      setPerlerVisited(true)
      setTab('perler-bead')
    }
    setMobileShelf(false)
    const { novelaiRequest: _request, videoRequest: _videoRequest, studioTool: _tool, ...rest } = state
    navigate(location.pathname, { replace: true, state: rest })
  }, [active, location.pathname, location.state, navigate])

  useEffect(() => {
    if (tab === 'perler-bead') setPerlerVisited(true)
    else if (tab === 'novelai') setNovelaiVisited(true)
    else if (tab === 'civitai') setCivitaiVisited(true)
    else if (tab === 'photopea') setPhotopeaVisited(true)
  }, [tab])

  useEffect(() => {
    let unsubscribeStudio: (() => void) | undefined
    if (active) {
      void refresh()
      unsubscribeStudio = subscribeResource('studio', () => {
        void refresh()
      })
      void getStudioProviderSettings()
        .then(setProviderSettings)
        .catch((failure) =>
          message.error(
            failure instanceof Error
              ? failure.message
              : t('工作室配置读取失败'),
          ),
        )
    }
    window.addEventListener('studio-changed', refresh)
    return () => {
      unsubscribeStudio?.()
      window.removeEventListener('studio-changed', refresh)
    }
  }, [active, refresh])

  async function action(work: () => Promise<void>) {
    if (workingRef.current) return
    workingRef.current = true
    setWorking(true)
    try {
      await work()
      await refresh()
    } catch (failure) {
      message.error(failure instanceof Error ? failure.message : t('操作失败'))
    } finally {
      workingRef.current = false
      setWorking(false)
    }
  }
  async function importFiles(files: File[], open: boolean) {
    await action(async () => {
      for (const file of files) {
        const item = await uploadStudioFile(file)
        addItem(item)
        if (open) {
          await runInPhotopea((editor) => editor.open(item))
        }
      }
      message.success(t('已添加 {0} 个文件到暂存台', [files.length]))
    })
  }
  const openItem = (item: StudioItem) => {
    void runInPhotopea((editor) => editor.open(item))
  }
  const addItemAsLayer = (item: StudioItem) => {
    void runInPhotopea((editor) => editor.addAsLayer(item))
  }
  const openManualComposite = (item: StudioItem) => {
    void runInPhotopea((editor) => editor.openManualComposite(item))
  }
  const sendItemToPanel = (item: StudioItem) => {
    if (tab === 'photopea') return openItem(item)
    if (item.format === 'psd') return
    if (tab === 'perler-bead') {
      sendImageToPerler(studioFileUrl(item.id))
      return
    }
    if (tab === 'video') {
      setVideoReference({ id: ++signal.current, url: studioFileUrl(item.id) })
      if (window.matchMedia('(max-width: 1023px)').matches) setVideoShelfExpanded(false)
      return
    }
    const payload = { id: ++signal.current, itemId: item.id }
    if (tab === 'novelai') {
      setNovelaiReference(payload)
      setNovelaiPanel('parameters')
    } else setCivitaiReference(payload)
    setMobileShelf(false)
  }
  const sendImageToPerler = (url: string) => {
    setPerlerImage({ id: ++signal.current, url })
    if (window.matchMedia('(max-width: 1023px)').matches)
      setPerlerShelfExpanded(false)
    setMobileShelf(false)
  }
  const refillFromItem = (item: StudioItem) => {
    const values = studioGenerationParameters(item)
    if (!values) return message.warning(t('这张图片没有可回填的生成参数'))
    const id = ++signal.current
    if (tab === 'civitai') setCivitaiParameters({ id, values })
    else if (item.provenance.novelai) {
      setNovelaiRequest({ id, request: item.provenance.novelai.request })
      setTab('novelai')
    } else {
      setNovelaiParameters({ id, values })
      setTab('novelai')
    }
    setSelectedItemId(item.id)
    if (tab === 'civitai') setCivitaiPanel('parameters')
    else setNovelaiPanel('parameters')
    setMobileShelf(false)
    message.success(t('生成参数已填入左侧'))
  }
  const removeItem = (item: StudioItem) =>
    modal.confirm({
      title: item.pinned ? t('删除这份已钉住的素材？') : t('删除这份素材？'),
      content: t('只删除暂存台文件，不影响已归档的作品和已送出的参考图。'),
      okText: t('删除'),
      okButtonProps: { danger: true },
      cancelText: t('取消'),
      onOk: () =>
        action(async () => {
          await studioRequest(`/items/${item.id}`, { method: 'DELETE' })
        }),
    })
  const itemAction = (key: string, item: StudioItem) => {
    if (key === 'open') return openItem(item)
    if (key === 'delete') return removeItem(item)
    void action(async () => {
      if (key === 'download') {
        const response = await fetch(studioFileUrl(item.id))
        if (!response.ok) throw new Error(t('文件下载失败'))
        saveAs(await response.blob(), item.name)
      } else if (key === 'archive') {
        await studioRequest(`/items/${item.id}/archive`, { method: 'POST' })
        message.success(t('已存入任务列表'))
      } else if (key === 'reference') {
        const { url } = await studioRequest<{ url: string }>(
          `/items/${item.id}/reference`,
          { method: 'POST' },
        )
        useGlobalStore.getState().addReferenceImage(url)
        navigate('/', { state: { mobilePanel: 'parameters' } })
        message.success(t('已复制到图片生成参考图'))
      }
    })
  }
  const unpinned = items.filter((item) => !item.pinned)
  const changePresets = (next: StudioPreset[]) => {
    try {
      window.localStorage.setItem('studio-presets-v1', JSON.stringify(next))
      setPresets(next)
      return true
    } catch {
      message.error(t('预设保存失败：浏览器本地存储不可用或空间不足'))
      return false
    }
  }
  const savePreset = (preset: StudioPreset) => {
    if (changePresets([...presets, preset])) {
      setShelfTab('presets')
      message.success(t('预设已保存'))
      return true
    }
    return false
  }
  const applyPreset = (preset: StudioPreset) => {
    if (tab === 'civitai') setCivitaiPreset({ id: Date.now(), preset })
    else setNovelaiPreset({ id: Date.now(), preset })
    setMobileShelf(false)
    if (tab === 'civitai') setCivitaiPanel('parameters')
    else setNovelaiPanel('parameters')
  }
  return (
    <div
      className={`studio-layout ${tab === 'video' ? 'studio-layout-video' : ''} ${tab === 'novelai' || tab === 'civitai' ? 'studio-layout-novelai' : ''} ${tab === 'perler-bead' || tab === 'video' ? `studio-layout-perler ${(tab === 'video' ? videoShelfExpanded : perlerShelfExpanded) ? 'studio-perler-shelf-expanded' : 'studio-perler-shelf-collapsed'}` : ''}`}
      style={
        {
          color: token.colorText,
          background: token.colorBgLayout,
          '--studio-panel': token.colorBgContainer,
          '--studio-border': token.colorBorder,
          '--studio-muted': token.colorTextSecondary,
          '--studio-pinned': getSecondaryAccentColor(token.colorPrimary, mode),
        } as React.CSSProperties
      }
    >
      {modalContext}
      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,.psd"
        onChange={(event) => {
          const files = Array.from(event.target.files || [])
          event.target.value = ''
          if (files.length) void importFiles(files, openAfterImport.current)
        }}
      />
      <div
        className="studio-mobile-switch"
        style={tab === 'perler-bead' || tab === 'video' ? { display: 'none' } : undefined}
      >
        <Segmented
          block
          value={
            mobileShelf
              ? 'shelf'
              : tab === 'novelai'
                ? novelaiPanel
                : tab === 'civitai'
                  ? civitaiPanel
                  : 'editor'
          }
          options={
            tab === 'novelai' || tab === 'civitai'
              ? [
                  { label: t('参数'), value: 'parameters' },
                  { label: t('画布'), value: 'canvas' },
                  { label: t('暂存台 ({0})', [items.length]), value: 'shelf' },
                ]
              : [
                  { label: t('工作室'), value: 'editor' },
                  { label: t('暂存台 ({0})', [items.length]), value: 'shelf' },
                ]
          }
          onChange={(value) => {
            setMobileShelf(value === 'shelf')
            if (value === 'parameters' || value === 'canvas') {
              if (tab === 'novelai') setNovelaiPanel(value)
              if (tab === 'civitai') setCivitaiPanel(value)
            }
          }}
        />
      </div>
      <section
        className={`studio-workspace ${tab !== 'perler-bead' && tab !== 'video' && mobileShelf ? 'studio-mobile-hidden' : ''}`}
        aria-label={t('工作室工具')}
      >
        <div
          className="studio-tabs"
          role="tablist"
          aria-label={t('工作室工具标签')}
        >
          {STUDIO_TOOLS.map(({ value: key, label }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              aria-controls={`studio-panel-${key}`}
              id={`studio-tab-${key}`}
              onClick={() => setTab(key)}
              className={tab === key ? 'is-active' : ''}
            >
              {t(label)}
            </button>
          ))}
        </div>
        {tab === 'video' && active && (
          <div
            className="studio-video-panel"
            role="tabpanel"
            id="studio-panel-video"
            aria-labelledby="studio-tab-video"
          >
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Spin />
                </div>
              }
            >
              <VideoStudio
                items={items}
                incomingReference={videoReference}
                incomingRequest={videoRequest}
                toolbarExtra={
                  <Button
                    size="small"
                    className="studio-perler-shelf-button"
                    icon={
                      videoShelfExpanded ? (
                        <CaretRightOutlined />
                      ) : (
                        <CaretLeftOutlined />
                      )
                    }
                    aria-expanded={videoShelfExpanded}
                    aria-controls="studio-shelf"
                    onClick={() =>
                      setVideoShelfExpanded((expanded) => !expanded)
                    }
                  >
                    {videoShelfExpanded ? t('收起暂存台') : t('展开暂存台')}
                  </Button>
                }
              />
            </Suspense>
          </div>
        )}
        {(perlerVisited || tab === 'perler-bead') && (
          <div
            className="studio-perler-panel"
            style={{ display: tab === 'perler-bead' ? 'block' : 'none' }}
            role="tabpanel"
            id="studio-panel-perler-bead"
            aria-labelledby="studio-tab-perler-bead"
          >
            <Suspense fallback={<div className="flex h-full items-center justify-center"><Spin /></div>}>
              <PerlerBead
                incomingImage={perlerImage}
                toolbarExtra={
                  <Tooltip title={perlerShelfExpanded ? t('收起暂存台') : t('展开暂存台')}>
                    <Button
                      size="small"
                      className="studio-perler-shelf-button"
                      icon={perlerShelfExpanded ? <CaretRightOutlined /> : <CaretLeftOutlined />}
                      aria-expanded={perlerShelfExpanded}
                      aria-controls="studio-shelf"
                      aria-label={perlerShelfExpanded ? t('收起暂存台') : t('展开暂存台')}
                      onClick={() => setPerlerShelfExpanded((expanded) => !expanded)}
                    >
                      <span className="studio-perler-shelf-label">
                        {perlerShelfExpanded ? t('收起暂存台') : t('展开暂存台')}
                      </span>
                    </Button>
                  </Tooltip>
                }
              />
            </Suspense>
          </div>
        )}
        {active && providerSettings && tab === 'novelai' && (
          <ProviderBalance
            provider="novelai"
            configured={providerSettings.novelai.configured}
            keyHint={providerSettings.novelai.keyHint}
          />
        )}
        {active && providerSettings && tab === 'civitai' && (
          <ProviderBalance
            provider="civitai"
            configured={providerSettings.civitai.configured}
            keyHint={providerSettings.civitai.keyHint}
          />
        )}
        {(novelaiVisited || tab === 'novelai') && (
          <div
            className="studio-native-panel studio-novelai-panel"
            style={{ display: tab === 'novelai' ? 'flex' : 'none' }}
            role="tabpanel"
            id="studio-panel-novelai"
            aria-labelledby="studio-tab-novelai"
          >
            {providerSettings ? (
              <Suspense
                fallback={
                  <div className="flex h-full flex-1 items-center justify-center">
                    <Spin />
                  </div>
                }
              >
                <NovelAIStudio
                  settings={providerSettings.novelai}
                  items={items}
                  onSettings={setProviderSettings}
                  onItems={addItems}
                  selectedItemId={selectedItemId}
                  onSelectItem={setSelectedItemId}
                  mobilePanel={novelaiPanel}
                  onMobilePanel={setNovelaiPanel}
                  incomingRequest={novelaiRequest}
                  incomingParameters={novelaiParameters}
                  incomingReference={novelaiReference}
                  incomingPreset={novelaiPreset}
                  onSavePreset={savePreset}
                  onOpenPhotopea={openItem}
                />
              </Suspense>
            ) : (
              <Spin />
            )}
          </div>
        )}
        {(civitaiVisited || tab === 'civitai') && (
          <div
            className="studio-native-panel studio-civitai-panel"
            style={{ display: tab === 'civitai' ? 'flex' : 'none' }}
            role="tabpanel"
            id="studio-panel-civitai"
            aria-labelledby="studio-tab-civitai"
          >
            {providerSettings ? (
              <Suspense
                fallback={
                  <div className="flex h-full flex-1 items-center justify-center">
                    <Spin />
                  </div>
                }
              >
                <CivitaiStudio
                  settings={providerSettings.civitai}
                  onSettings={setProviderSettings}
                  onItems={addItems}
                  items={items}
                  incomingParameters={civitaiParameters}
                  incomingReference={civitaiReference}
                  incomingPreset={civitaiPreset}
                  onSavePreset={savePreset}
                  selectedItemId={selectedItemId}
                  mobilePanel={civitaiPanel}
                  onMobilePanel={setCivitaiPanel}
                />
              </Suspense>
            ) : (
              <Spin />
            )}
          </div>
        )}
        {(photopeaVisited || tab === 'photopea') && (
          <div
            className="studio-editor-panel"
            style={{ display: tab === 'photopea' ? 'flex' : 'none' }}
            role="tabpanel"
            id="studio-panel-photopea"
            aria-labelledby="studio-tab-photopea"
          >
            <PhotopeaEditor
              key={frameKey}
              handleRef={editorRef}
              pendingActionRef={pendingEditorAction}
              onSaved={addItem}
              onNew={() => setNewOpen(true)}
              onOpen={() => pick(true)}
              onReload={() =>
                modal.confirm({
                  title: t('重新加载 Photopea？'),
                  content: t(
                    '编辑器内尚未保存的修改会丢失。暂存台上的文件不受影响。',
                  ),
                  okText: t('重新加载'),
                  cancelText: t('取消'),
                  onOk: () => setFrameKey((key) => key + 1),
                })
              }
              dragged={dragged}
              externalDrag={externalDrag}
              onDragEnter={(event) => {
                if (event.dataTransfer.types.includes('Files'))
                  setExternalDrag(true)
              }}
              onDrop={(event) => {
                event.preventDefault()
                const id = event.dataTransfer.getData(
                  'application/x-linai-studio',
                )
                setDragged(null)
                setExternalDrag(false)
                const item = items.find((entry) => entry.id === id)
                if (item) openItem(item)
                else if (event.dataTransfer.files.length)
                  void importFiles(Array.from(event.dataTransfer.files), true)
              }}
              onDragLeave={() => setExternalDrag(false)}
            />
          </div>
        )}
      </section>
      <aside
        id="studio-shelf"
        style={
          ((tab === 'perler-bead' && !perlerShelfExpanded) || (tab === 'video' && !videoShelfExpanded))
            ? { display: 'none' }
            : undefined
        }
        className={`studio-shelf ${(tab === 'video' ? videoShelfExpanded : tab === 'perler-bead' ? perlerShelfExpanded : mobileShelf) ? '' : 'studio-mobile-hidden'}`}
        aria-label={t('暂存台')}
      >
        {tab === 'perler-bead' && (
          <div
            className="studio-shelf-tabs"
            role="tablist"
            aria-label={t('右侧工作区')}
          >
            <button
              role="tab"
              aria-selected={perlerShelfTab === 'files'}
              className={perlerShelfTab === 'files' ? 'is-active' : ''}
              onClick={() => setPerlerShelfTab('files')}
            >
              {t('暂存台')}
            </button>
            <button
              role="tab"
              aria-selected={perlerShelfTab === 'generated'}
              className={perlerShelfTab === 'generated' ? 'is-active' : ''}
              onClick={() => setPerlerShelfTab('generated')}
            >
              {t('生成图片')}
            </button>
          </div>
        )}
        {(tab === 'novelai' || tab === 'civitai') && (
          <div
            className="studio-shelf-tabs"
            role="tablist"
            aria-label={t('右侧工作区')}
          >
            <button
              role="tab"
              aria-selected={shelfTab === 'files'}
              className={shelfTab === 'files' ? 'is-active' : ''}
              onClick={() => setShelfTab('files')}
            >
              {t('暂存台')}
            </button>
            <button
              role="tab"
              aria-selected={shelfTab === 'presets'}
              className={shelfTab === 'presets' ? 'is-active' : ''}
              onClick={() => setShelfTab('presets')}
            >
              {t('预设 (')}
              {presets.length})
            </button>
          </div>
        )}
        {tab === 'perler-bead' && perlerShelfTab === 'generated' ? (
          perlerShelfExpanded && (
            <GeneratedImageShelf onSendImage={sendImageToPerler} />
          )
        ) : shelfTab === 'presets' && (tab === 'novelai' || tab === 'civitai') ? (
          <StudioPresetShelf
            presets={presets}
            currentProvider={tab}
            onChange={changePresets}
            onApply={applyPreset}
          />
        ) : (
          <>
            <header className="studio-shelf-header">
              <div>
                <strong>
                  <InboxOutlined /> {t('暂存台')}
                </strong>
                <span>
                  {items.length} {t('个文件 ·')}{' '}
                  {items.filter((item) => item.pinned).length} {t('个钉住')}
                </span>
              </div>
              <Tooltip title={t('清理所有未钉住的文件')}>
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  disabled={working || !unpinned.length}
                  onClick={() =>
                    void action(async () => {
                      const result = await studioRequest<{ removed: number }>(
                        '/empty',
                        studioJson('POST', {
                          ids: unpinned.map((item) => item.id),
                        }),
                      )
                      message.success(
                        t('已倒掉 {0} 个文件，钉住项已保留', [result.removed]),
                      )
                    })
                  }
                >
                  {t('倒掉')}
                </Button>
              </Tooltip>
            </header>
            <div className="studio-shelf-tools">
              <Button
                icon={<UploadOutlined />}
                onClick={() => pick(false)}
                disabled={working}
              >
                {t('添加文件')}
              </Button>
              <Button
                type="text"
                icon={<ReloadOutlined />}
                onClick={() => void refresh()}
                aria-label={t('刷新暂存台')}
              />
              <span>PNG / JPG / WebP / GIF / PSD</span>
            </div>
            {error && <Alert type="error" title={error} showIcon />}
            <div className="studio-shelf-list">
              {loading ? (
                <Spin />
              ) : !items.length ? (
                <div className="studio-shelf-empty">
                  <InboxOutlined />
                  <strong>{t('把素材放在手边')}</strong>
                  <p>
                    {t(
                      '添加文件，或将图片生成结果复制到这里。Photopea 保存的作品也会出现在这里。',
                    )}
                  </p>
                  <Button onClick={() => pick(false)}>
                    {t('添加第一份素材')}
                  </Button>
                </div>
              ) : (
                items.map((item) => (
                  <article
                    key={item.id}
                    className={`studio-item ${item.pinned ? 'is-pinned' : ''} ${selectedItemId === item.id ? 'is-selected' : ''}`}
                    draggable={!working}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(
                        'application/x-linai-studio',
                        item.id,
                      )
                      event.dataTransfer.effectAllowed = 'copy'
                      setDragged(item.id)
                    }}
                    onDragEnd={() => setDragged(null)}
                  >
                    <button
                      className="studio-item-preview"
                      onClick={() => {
                        setSelectedItemId(item.id)
                        if (item.format === 'psd') openItem(item)
                        else setPreview(item)
                      }}
                      aria-label={t('预览 {0}', [item.name])}
                    >
                      {item.format === 'psd' ? (
                        <span className="studio-psd">PSD</span>
                      ) : (
                        <StudioShelfImage item={item} />
                      )}
                    </button>
                    <div
                      className="studio-item-info"
                      onClick={() => setSelectedItemId(item.id)}
                    >
                      <div className="studio-item-title">
                        <strong title={item.name}>{item.name}</strong>
                        <Tooltip
                          title={
                            item.pinned ? t('取消钉住') : t('钉住，倒掉时保留')
                          }
                        >
                          <Button
                            type="text"
                            size="small"
                            aria-label={item.pinned ? t('取消钉住') : t('钉住')}
                            icon={
                              item.pinned ? (
                                <PushpinFilled />
                              ) : (
                                <PushpinOutlined />
                              )
                            }
                            disabled={working}
                            onClick={() =>
                              void action(async () => {
                                await studioRequest(
                                  `/items/${item.id}`,
                                  studioJson('PATCH', { pinned: !item.pinned }),
                                )
                              })
                            }
                          />
                        </Tooltip>
                      </div>
                      <div className="studio-item-tags">
                        <Tag
                          color={
                            item.provenance.photopea === 'created'
                              ? 'cyan'
                              : item.provenance.photopea === 'edited'
                                ? 'purple'
                                : 'blue'
                          }
                        >
                          {studioSourceLabel(item.provenance, t)}
                        </Tag>
                        {studioSourceTypeLabels(item.provenance).map(
                          (label) => (
                            <Tag key={label}>{t(label)}</Tag>
                          ),
                        )}
                      </div>
                      <span className="studio-item-size">
                        {item.format.toUpperCase()} ·{' '}
                        {(item.bytes / 1024 / 1024).toFixed(2)} MiB
                        {item.archivedTaskId ? t(' · 已归档') : ''}
                      </span>
                      <div className="studio-item-actions">
                        {item.provenance.inpaintRaw &&
                          item.provenance.novelai && (
                            <Tooltip
                              title={t(
                                '原图在下、完整上游结果在上，自行擦除周边后保存到暂存台',
                              )}
                            >
                              <Button
                                size="small"
                                disabled={working}
                                onClick={() => openManualComposite(item)}
                              >
                                {t('手动合成')}
                              </Button>
                            </Tooltip>
                          )}
                        <Tooltip
                          title={
                            tab === 'photopea'
                              ? t('在 Photopea 打开')
                              : tab === 'perler-bead'
                                ? t('在拼豆 / 像素图打开')
                              : tab === 'video' ? t('放入视频参考素材')
                              : t('放入图生图参考图')
                          }
                        >
                          <Button
                            size="small"
                            icon={<ArrowLeftOutlined />}
                            aria-label={
                              tab === 'photopea'
                                ? t('在 Photopea 打开 {0}', [item.name])
                                : tab === 'perler-bead'
                                  ? t('在拼豆 / 像素图打开 {0}', [item.name])
                                : tab === 'video' ? t('将 {0} 放入视频参考素材', [item.name])
                                : t('将 {0} 放入图生图参考图', [item.name])
                            }
                            disabled={
                              working ||
                              (tab !== 'photopea' && item.format === 'psd')
                            }
                            onClick={() => sendItemToPanel(item)}
                          />
                        </Tooltip>
                        {tab === 'photopea' ? (
                          <Tooltip title={t('作为图层加入')}>
                            <Button
                              size="small"
                              icon={<ArrowUpOutlined />}
                              aria-label={t('将 {0} 作为图层加入 Photopea', [
                                item.name,
                              ])}
                              disabled={working}
                              onClick={() => addItemAsLayer(item)}
                            />
                          </Tooltip>
                        ) : (
                          (tab === 'novelai' || tab === 'civitai') && (item.provenance.sourceTaskId ||
                            item.provenance.civitai) && (
                            <Tooltip title={t('将生成参数填入左侧')}>
                              <Button
                                size="small"
                                icon={<ArrowUpOutlined />}
                                aria-label={t('回填 {0} 的生成参数', [
                                  item.name,
                                ])}
                                disabled={
                                  working || !studioGenerationParameters(item)
                                }
                                onClick={() => refillFromItem(item)}
                              />
                            </Tooltip>
                          )
                        )}
                        <Dropdown
                          trigger={['click']}
                          menu={{
                            items: [
                              {
                                key: 'download',
                                label: t('下载文件'),
                                icon: <DownloadOutlined />,
                              },
                              {
                                key: 'archive',
                                label:
                                  item.format === 'psd'
                                    ? t('归档需先保存 PNG')
                                    : t('存入任务列表'),
                                disabled: item.format === 'psd',
                                icon: <SaveOutlined />,
                              },
                              {
                                key: 'reference',
                                label: t('送到图片生成作参考图'),
                                disabled: item.format === 'psd',
                              },
                              { type: 'divider' },
                              {
                                key: 'delete',
                                label: t('删除'),
                                danger: true,
                                icon: <DeleteOutlined />,
                              },
                            ],
                            onClick: ({ key }) => {
                              itemAction(key, item)
                            },
                          }}
                        >
                          <Button
                            size="small"
                            icon={<MoreOutlined />}
                            disabled={working}
                            aria-label={t('{0} 的操作', [item.name])}
                          />
                        </Dropdown>
                      </div>
                    </div>
                  </article>
                ))
              )}
            </div>
            <footer className="studio-shelf-footer">
              {t('点击图片预览 · 钉住项不会被倒掉')}
              <br />
              {t('文件会保留到你主动清理')}
            </footer>
          </>
        )}
      </aside>
      <Modal
        title={t('新建 Photopea 文档')}
        open={newOpen}
        okText={t('创建')}
        cancelText={t('取消')}
        onCancel={() => setNewOpen(false)}
        onOk={() => {
          if (width * height > 16777216) {
            message.error(t('画布总像素不能超过 1600 万'))
            return
          }
          setNewOpen(false)
          void runInPhotopea((editor) => editor.create(width, height))
        }}
      >
        <Form layout="vertical">
          <Form.Item label={t('宽度（像素）')}>
            <InputNumber
              min={1}
              max={8192}
              precision={0}
              value={width}
              onChange={(value) => setWidth(value || 1024)}
            />
          </Form.Item>
          <Form.Item label={t('高度（像素）')}>
            <InputNumber
              min={1}
              max={8192}
              precision={0}
              value={height}
              onChange={(value) => setHeight(value || 1024)}
            />
          </Form.Item>
        </Form>
      </Modal>
      {preview && (
        <Image
          style={{ display: 'none' }}
          src={studioFileUrl(preview.id)}
          alt={preview.name}
          preview={{
            open: true,
            onOpenChange: (open) => {
              if (!open) setPreview(null)
            },
          }}
        />
      )}
    </div>
  )
}

type EditorHandle = Pick<
  ReturnType<typeof usePhotopea>,
  'open' | 'addAsLayer' | 'openManualComposite' | 'create'
>
function PhotopeaEditor({
  handleRef,
  pendingActionRef,
  onSaved,
  onNew,
  onOpen,
  onReload,
  dragged,
  externalDrag,
  onDragEnter,
  onDrop,
  onDragLeave,
}: {
  handleRef: React.RefObject<EditorHandle | null>
  pendingActionRef: React.RefObject<
    ((editor: EditorHandle) => Promise<void> | void) | null
  >
  onSaved: (item: StudioItem) => void
  onNew: () => void
  onOpen: () => void
  onReload: () => void
  dragged: string | null
  externalDrag: boolean
  onDragEnter: React.DragEventHandler
  onDrop: React.DragEventHandler
  onDragLeave: () => void
}) {
  useAppLanguage()

  const editor = usePhotopea({ onSaved, onNew, onOpen })
  handleRef.current = editor
  useEffect(() => {
    const action = pendingActionRef.current
    if (action) {
      pendingActionRef.current = null
      void action(editor)
    }
    return () => {
      if (handleRef.current === editor) handleRef.current = null
    }
  }, [editor, handleRef, pendingActionRef])
  return (
    <>
      <div className="studio-editor-toolbar">
        <Button
          icon={<PlusOutlined />}
          disabled={!editor.ready || editor.busy}
          onClick={onNew}
        >
          {t('新建')}
        </Button>
        <Button
          icon={<UploadOutlined />}
          disabled={!editor.ready || editor.busy}
          onClick={onOpen}
        >
          {t('打开文件')}
        </Button>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={editor.busy}
          disabled={!editor.ready || editor.busy}
          onClick={() => void editor.save('png')}
        >
          {t('保存 PNG 到暂存台')}
        </Button>
        <Button
          disabled={!editor.ready || editor.busy}
          onClick={() => void editor.save('psd')}
        >
          {t('保存 PSD')}
        </Button>
        <Button
          type="text"
          icon={<ReloadOutlined />}
          aria-label={t('重新加载 Photopea')}
          onClick={onReload}
          disabled={editor.busy}
        />
        <span>
          {editor.busy
            ? t('正在处理…')
            : editor.ready
              ? t('保存 / Ctrl+S 返回暂存台')
              : t('正在连接 Photopea…')}
        </span>
      </div>
      {editor.connectionError && (
        <Alert title={editor.connectionError} type="warning" showIcon />
      )}
      {editor.recovery && (
        <Alert
          type="error"
          title={t('文件尚未写入暂存台，编辑结果已暂时保留')}
          action={
            <div className="flex gap-2">
              <Button
                onClick={() => void editor.retrySave()}
                loading={editor.busy}
              >
                {t('重试保存')}
              </Button>
              <Button
                onClick={() => {
                  if (editor.recovery)
                    saveAs(editor.recovery.file, editor.recovery.file.name)
                }}
              >
                {t('下载备份')}
              </Button>
              <Button onClick={editor.dismissRecovery}>{t('已处理')}</Button>
            </div>
          }
        />
      )}
      <div className="studio-frame-container" onDragEnter={onDragEnter}>
        <iframe
          src={PHOTOPEA_URL}
          ref={editor.iframeRef}
          title={t('Photopea 图片编辑器')}
          className="studio-frame"
          width="100%"
          height="100%"
          loading="eager"
        />
        {(dragged || externalDrag) && (
          <div
            className="studio-drop-target"
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }}
            onDrop={onDrop}
            onDragLeave={onDragLeave}
          >
            <InboxOutlined />
            <strong>{t('松开以在 Photopea 打开')}</strong>
            <span>{t('原文件会保留在暂存台')}</span>
          </div>
        )}
      </div>
    </>
  )
}
