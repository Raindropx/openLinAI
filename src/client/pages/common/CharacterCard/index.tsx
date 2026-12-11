import {
  DownloadOutlined,
  FileImageOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  IdcardOutlined,
  PictureOutlined,
  PlusOutlined,
  RobotOutlined,
  SaveOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import {
  Button,
  Dropdown,
  Input,
  message,
  Modal,
  Segmented,
  Select,
  Tooltip,
  Upload,
} from 'antd'
import { hc } from 'hono/client'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import type { AppType } from '../../../../server'
import type {
  CharacterCardFormat,
  StoredCharacterCard,
} from '../../../../server/common/character-card-manager'
import { useCharacterCards } from '../../../hooks/useCharacterCards'
import {
  requestChatCompletion,
  type ChatMessage,
} from '../../../hooks/useChatCompletion'
import { useLocalSetting } from '../../../hooks/useLocalSetting'
import {
  resolveLlmEndpointId,
  useEnabledLlmEndpoints,
} from '../../../hooks/useEnabledLlmEndpoints'
import { t, useAppLanguage } from '../../../i18n'
import { localizeLlmPrompt } from '../../../prompts/localize'
import { useGlobalStore } from '../../../store/global'
import {
  emptyCharacterCard,
  exportCardAsJson,
  exportCardAsPng,
  extractExtraFields,
  extractJsonFromText,
  imageUrlToPngBuffer,
  normalizeCharacterCard,
  parsePngCharacterCardRaw,
  toV2Format,
  writePngCharacterCard,
  type CharacterCard,
} from '../../../utils/characterCard'
import { openSettingModal } from '../SettingModal'
import { ImageUpload } from '../TemplateSection/TemplateForm/ImageUpload'
import { CharacterCardAiEditModal } from './CharacterCardAiEditModal'
import { CharacterCardEditorFields } from './CharacterCardEditorFields'
import { CharacterCardLibrary } from './CharacterCardLibrary'

const client = hc<AppType>('/')

const CHARACTER_CARD_EDIT_SYSTEM_PROMPT = `你是一名 SillyTavern 角色卡编辑助手。请根据用户的修改要求编辑所提供的完整角色卡 JSON。

要求：
1. 返回完整、有效的 JSON 对象，不要使用 Markdown 代码块，不要添加说明文字。
2. 保持原有 JSON 结构、字段和未被要求修改的内容，不得省略字段。
3. 只修改用户要求涉及的设定，以及为了让这些设定自然一致而必须同步调整的相关字段。
4. 保留原文的语言、文风、详细程度和所有自定义字段。
5. 输出必须能直接替换原角色卡 JSON。`

const ENGLISH_CHARACTER_CARD_EDIT_SYSTEM_PROMPT = `You edit SillyTavern character cards. Apply the user's requested changes to the complete character-card JSON provided.

Return a complete, valid JSON object with no Markdown fence or commentary. Preserve the original structure, every field, all custom fields, and anything the user did not ask to change. Change only the requested settings and any related fields that must change for internal consistency. Keep the source card's language, writing style, and level of detail. The result must be ready to replace the original JSON directly.`

function arrayBufferToDataUrl(buffer: ArrayBuffer) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error(t('PNG 编码失败')))
    reader.readAsDataURL(new Blob([buffer], { type: 'image/png' }))
  })
}

export function CharacterCardPage() {
  const { language } = useAppLanguage()

  const { llmPrompts, defaultLlmPrompts } = useGlobalStore()
  const llmEndpoints = useEnabledLlmEndpoints()
  const { charCardEndpointId, setCharCardEndpointId } = useLocalSetting()
  const {
    data: storedCards = [],
    loading: libraryLoading,
    refresh: refreshLibrary,
  } = useCharacterCards()

  const [imageUrls, setImageUrls] = useState<string[]>([])
  const prevBlobUrlsRef = useRef<string[]>([])
  useEffect(() => {
    const activeSet = new Set(imageUrls)
    for (const url of prevBlobUrlsRef.current) {
      if (!activeSet.has(url)) URL.revokeObjectURL(url)
    }
    prevBlobUrlsRef.current = imageUrls.filter((url) => url.startsWith('blob:'))
  }, [imageUrls])
  useEffect(() => {
    return () => {
      for (const url of prevBlobUrlsRef.current) {
        URL.revokeObjectURL(url)
      }
    }
  }, [])
  const [uploadingCount, setUploadingCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [generateModalOpen, setGenerateModalOpen] = useState(false)
  const [generateInstructions, setGenerateInstructions] = useState('')
  const [aiEditOpen, setAiEditOpen] = useState(false)
  const [aiEditLoading, setAiEditLoading] = useState(false)
  const [aiEditInstructions, setAiEditInstructions] = useState('')
  const [aiEditOriginalJson, setAiEditOriginalJson] = useState('')
  const [aiEditCandidate, setAiEditCandidate] = useState<ReturnType<
    typeof toV2Format
  > | null>(null)
  const [saving, setSaving] = useState(false)
  const [card, setCard] = useState<CharacterCard>(emptyCharacterCard)
  const [hasCard, setHasCard] = useState(false)
  const [rawData, setRawData] = useState('')
  const [extraFields, setExtraFields] = useState<Record<string, any>>({})
  const [activeAssetId, setActiveAssetId] = useState<string | null>(null)
  const [activeFormat, setActiveFormat] = useState<CharacterCardFormat>('json')
  const [dirty, setDirty] = useState(false)
  const [mobilePanel, setMobilePanel] = useState<
    'generate' | 'editor' | 'library'
  >('editor')
  const pngFileInputRef = useRef<HTMLInputElement>(null)
  const pngPhotoInputRef = useRef<HTMLInputElement>(null)

  const isAndroid =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

  const endpointId = resolveLlmEndpointId(llmEndpoints, charCardEndpointId)

  const updateField = <K extends keyof CharacterCard>(
    key: K,
    value: CharacterCard[K],
  ) => {
    setCard((previous) => ({ ...previous, [key]: value }))
    setDirty(true)
  }

  const ensureEndpoint = (): string | null => {
    if (!endpointId) {
      message.warning(t('请先在设置中配置 LLM 端点'))
      openSettingModal({ initialTab: 'llm-endpoints' })
      return null
    }
    if (charCardEndpointId !== endpointId) setCharCardEndpointId(endpointId)
    return endpointId
  }

  const applyRawJson = (raw: any) => {
    const normalized = normalizeCharacterCard(raw)
    const extra = extractExtraFields(raw)
    setCard(normalized)
    setExtraFields(extra)
    setHasCard(true)
    setRawData(JSON.stringify(toV2Format(normalized, extra), null, 2))
  }

  const openGenerateModal = () => {
    if (imageUrls.length === 0) {
      message.warning(t('请先上传或选择一张图片'))
      return
    }
    if (loading) return

    const epId = ensureEndpoint()
    if (!epId) return

    setGenerateInstructions('')
    setGenerateModalOpen(true)
  }

  const handleGenerate = async () => {
    if (loading) return

    const epId = ensureEndpoint()
    if (!epId) return

    const instructions = generateInstructions.trim()
    setGenerateModalOpen(false)
    setLoading(true)
    try {
      const userContent: ChatMessage['content'] = []
      if (instructions) {
        userContent.push({ type: 'text', text: instructions })
      }
      userContent.push({
        type: 'image_url',
        image_url: { url: imageUrls[0] },
      })

      const messages: ChatMessage[] = [
        { role: 'system', content: localizeLlmPrompt('charCardPrompt', llmPrompts.charCardPrompt, defaultLlmPrompts, language) },
        { role: 'user', content: userContent },
      ]
      const reply = await requestChatCompletion({ endpointId: epId, messages })
      setRawData(reply)
      const raw = extractJsonFromText(reply)
      if (!raw) {
        message.error(t('未能从 LLM 返回中解析出角色卡 JSON，请检查原始数据'))
        return
      }
      applyRawJson(raw)
      setActiveAssetId(null)
      setActiveFormat('png')
      setDirty(true)
      message.success(t('角色卡生成成功，可保存到右侧角色卡库'))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('生成角色卡失败'),
      )
    } finally {
      setLoading(false)
    }
  }

  const openAiEditModal = () => {
    if (!hasCard) {
      message.warning(t('请先生成、导入或载入一张角色卡'))
      return
    }
    if (!ensureEndpoint()) return

    setAiEditInstructions('')
    setAiEditOriginalJson(
      JSON.stringify(toV2Format(card, extraFields), null, 2),
    )
    setAiEditCandidate(null)
    setAiEditOpen(true)
  }

  const handleGenerateAiEdit = async () => {
    const instructions = aiEditInstructions.trim()
    if (!instructions || aiEditLoading) return

    const epId = ensureEndpoint()
    if (!epId) return

    setAiEditLoading(true)
    try {
      const reply = await requestChatCompletion({
        endpointId: epId,
        messages: [
          { role: 'system', content: language === 'en-US' ? ENGLISH_CHARACTER_CARD_EDIT_SYSTEM_PROMPT : CHARACTER_CARD_EDIT_SYSTEM_PROMPT },
          {
            role: 'user',
            content: language === 'en-US'
              ? `Requested changes:\n${instructions}\n\nCurrent complete character-card JSON:\n${aiEditOriginalJson}`
              : `修改要求：\n${instructions}\n\n当前完整角色卡 JSON：\n${aiEditOriginalJson}`,
          },
        ],
      })
      const raw = extractJsonFromText(reply)
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        message.error(t('未能从 LLM 返回中解析出角色卡 JSON，请重新尝试'))
        return
      }

      const normalized = normalizeCharacterCard(raw)
      const proposed = toV2Format(normalized, extractExtraFields(raw))
      setAiEditCandidate(proposed)
      message.success(t('AI 修改已生成，请审查差异'))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('AI 修改失败'),
      )
    } finally {
      setAiEditLoading(false)
    }
  }

  const handleAcceptAiEdit = () => {
    if (!aiEditCandidate) return
    applyRawJson(aiEditCandidate)
    setDirty(true)
    setAiEditOpen(false)
    setAiEditCandidate(null)
    message.success(t('AI 修改已应用到当前角色卡'))
  }

  const handleDiscardAiEdit = () => {
    if (aiEditLoading) return
    setAiEditOpen(false)
    setAiEditCandidate(null)
  }

  const handleClear = () => {
    setCard(emptyCharacterCard)
    setHasCard(false)
    setRawData('')
    setExtraFields({})
    setImageUrls([])
    setActiveAssetId(null)
    setActiveFormat('json')
    setDirty(false)
  }

  const handleImportJson = (file: File) => {
    const reader = new FileReader()
    reader.onload = (event) => {
      try {
        const raw = JSON.parse(event.target?.result as string)
        applyRawJson(raw)
        setImageUrls([])
        setActiveAssetId(null)
        setActiveFormat('json')
        setDirty(true)
        message.success(t('JSON 角色卡已载入工作区'))
      } catch {
        message.error(t('JSON 解析失败，请检查文件格式'))
      }
    }
    reader.readAsText(file)
    return false
  }

  const handleImportPng = (file: File) => {
    const reader = new FileReader()
    reader.onload = (event) => {
      const buffer = event.target?.result as ArrayBuffer
      try {
        const raw = parsePngCharacterCardRaw(buffer)
        if (!raw) {
          message.error(t('未在 PNG 中找到角色卡数据'))
          return
        }
        applyRawJson(raw)
        setImageUrls([
          URL.createObjectURL(new Blob([buffer], { type: 'image/png' })),
        ])
        setActiveAssetId(null)
        setActiveFormat('png')
        setDirty(true)
        message.success(t('PNG 角色卡已载入工作区'))
      } catch (error) {
        message.error(
          error instanceof Error ? t(error.message) : t('PNG 解析失败'),
        )
      }
    }
    reader.readAsArrayBuffer(file)
    return false
  }

  const handlePngInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) handleImportPng(file)
    event.target.value = ''
  }

  const openPngFilePicker = async () => {
    const pickerWindow = window as Window & {
      showOpenFilePicker?: (options: {
        multiple: boolean
        types: Array<{
          description: string
          accept: Record<string, string[]>
        }>
      }) => Promise<FileSystemFileHandle[]>
    }

    if (!pickerWindow.showOpenFilePicker) {
      pngFileInputRef.current?.click()
      return
    }

    try {
      const [handle] = await pickerWindow.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: t('PNG 角色卡'),
            accept: { 'image/png': ['.png'] },
          },
        ],
      })
      if (handle) handleImportPng(await handle.getFile())
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        message.error(t('无法打开文件选择器'))
      }
    }
  }

  const handleSubmitRawData = () => {
    const raw = extractJsonFromText(rawData)
    if (!raw) {
      message.error(t('JSON 格式不正确，请检查原始数据'))
      return
    }
    applyRawJson(raw)
    setDirty(true)
    message.success(t('原始数据已提交到编辑区域'))
  }

  const handleExportJson = () => {
    if (!hasCard) return message.warning(t('请先生成或导入角色卡'))
    exportCardAsJson(card, extraFields)
    message.success(t('JSON 导出成功'))
  }

  const handleExportPng = async () => {
    if (!hasCard) return message.warning(t('请先生成或导入角色卡'))
    if (imageUrls.length === 0) {
      return message.warning(t('导出 PNG 需要一张角色图片'))
    }
    const hide = message.loading(t('正在生成 PNG 角色卡...'), 0)
    try {
      await exportCardAsPng(card, imageUrls[0], extraFields)
      message.success(t('PNG 导出成功'))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('PNG 导出失败'),
      )
    } finally {
      hide()
    }
  }

  const buildPngData = async () => {
    if (!imageUrls[0]) throw new Error(t('保存 PNG 角色卡需要一张角色图片'))
    const png = await imageUrlToPngBuffer(imageUrls[0])
    return arrayBufferToDataUrl(writePngCharacterCard(png, card, extraFields))
  }

  const buildLibraryPayload = async (format: CharacterCardFormat) => ({
    name: card.name || t('未命名角色'),
    format,
    card: toV2Format(card, extraFields),
    ...(format === 'png' ? { pngData: await buildPngData() } : {}),
  })

  const handleSaveAs = async (format: CharacterCardFormat) => {
    if (!hasCard) return message.warning(t('请先生成或导入角色卡'))
    setSaving(true)
    try {
      const response = await client.api['character-card'].$post({
        json: await buildLibraryPayload(format),
      })
      const result = await response.json()
      if (!result.success)
        throw new Error(t(result.error || '') || t('保存角色卡失败'))
      setActiveAssetId(result.data.id)
      setActiveFormat(result.data.format)
      setDirty(false)
      refreshLibrary()
      message.success(t('已另存为 {0} 角色卡', [format.toUpperCase()]))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('保存角色卡失败'),
      )
    } finally {
      setSaving(false)
    }
  }

  const handleSaveCurrent = async () => {
    if (!activeAssetId) {
      message.warning(t('当前是新草稿，请先选择“另存 JSON”或“另存 PNG”'))
      return
    }
    setSaving(true)
    try {
      const response = await client.api['character-card'][':id'].$put({
        param: { id: activeAssetId },
        json: await buildLibraryPayload(activeFormat),
      })
      const result = await response.json()
      if (!result.success)
        throw new Error(t(result.error || '') || t('更新角色卡失败'))
      setDirty(false)
      refreshLibrary()
      message.success(t('当前角色卡已更新'))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('更新角色卡失败'),
      )
    } finally {
      setSaving(false)
    }
  }

  const handleLoadStoredCard = (stored: StoredCharacterCard) => {
    applyRawJson(stored.card)
    setImageUrls(
      stored.format === 'png' && stored.imageUrl ? [stored.imageUrl] : [],
    )
    setActiveAssetId(stored.id)
    setActiveFormat(stored.format)
    setDirty(false)
    message.success(t('已载入“{0}”', [stored.name]))
  }

  const handleDeleteStoredCard = async (stored: StoredCharacterCard) => {
    try {
      const response = await client.api['character-card'][':id'].$delete({
        param: { id: stored.id },
      })
      const result = await response.json()
      if (!result.success)
        throw new Error(t(result.error || '') || t('删除角色卡失败'))
      if (activeAssetId === stored.id) setActiveAssetId(null)
      refreshLibrary()
      message.success(t('角色卡已删除'))
    } catch (error) {
      message.error(
        error instanceof Error ? t(error.message) : t('删除角色卡失败'),
      )
    }
  }

  const handleExportStoredCard = async (stored: StoredCharacterCard) => {
    const storedCard = normalizeCharacterCard(stored.card)
    const storedExtra = extractExtraFields(stored.card)
    if (stored.format === 'png' && stored.imageUrl) {
      await exportCardAsPng(storedCard, stored.imageUrl, storedExtra)
    } else {
      exportCardAsJson(storedCard, storedExtra)
    }
    message.success(t('{0} 导出成功', [stored.format.toUpperCase()]))
  }

  return (
    <div className="flex min-h-full flex-col gap-3 p-3 lg:h-full lg:min-h-0 lg:p-4">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="app-accent-surface flex h-10 w-10 items-center justify-center rounded-lg text-lg">
            <ThunderboltOutlined />
          </div>
          <div>
            <h1 className="m-0 text-lg font-semibold text-slate-100">
              {t('角色卡工作区')}
            </h1>
            <p className="m-0 mt-0.5 text-xs text-slate-500">
              {t('生成、编辑并管理 SillyTavern JSON / PNG 角色卡')}
            </p>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          {llmEndpoints.length > 0 && (
            <Select
              value={endpointId}
              onChange={setCharCardEndpointId}
              className="min-w-0 flex-1 sm:min-w-[180px]"
              placeholder={t('选择 LLM 端点')}
              options={llmEndpoints.map((endpoint) => ({
                value: endpoint.id,
                label: endpoint.name || t('未命名端点'),
              }))}
            />
          )}
          <Tooltip title={t('LLM 设置')}>
            <Button
              type="text"
              icon={<SettingOutlined />}
              onClick={() => openSettingModal({ initialTab: 'llm-endpoints' })}
            />
          </Tooltip>
        </div>
      </div>

      <div className="shrink-0 lg:hidden">
        <Segmented
          block
          value={mobilePanel}
          onChange={setMobilePanel}
          options={[
            {
              label: t('生成'),
              value: 'generate',
              icon: <ThunderboltOutlined />,
            },
            { label: t('编辑'), value: 'editor', icon: <FileTextOutlined /> },
            { label: t('角色库'), value: 'library', icon: <IdcardOutlined /> },
          ]}
        />
      </div>

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[300px_minmax(420px,1fr)_320px]">
        <aside
          className={`min-h-[calc(100dvh-16rem)] space-y-3 overflow-y-auto pr-1 lg:block lg:min-h-0 ${mobilePanel === 'generate' ? 'block' : 'hidden'}`}
        >
          <section className="workbench-panel p-3">
            <div className="mb-2 text-sm font-medium text-slate-300">
              {t('参考图片与生成')}
            </div>
            <ImageUpload
              value={imageUrls}
              onChange={(urls) => {
                setImageUrls(urls)
                setDirty(true)
              }}
              onUploadingChange={(isUploading) =>
                setUploadingCount(isUploading ? 1 : 0)
              }
            />
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={openGenerateModal}
              loading={loading}
              disabled={uploadingCount > 0 || imageUrls.length === 0}
              className="mt-3 w-full"
              size="large"
            >
              {t('生成角色卡')}
            </Button>
          </section>

          <section className="workbench-panel p-3">
            <div className="mb-2 text-sm font-medium text-slate-300">
              {t('导入文件')}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Upload
                accept=".json"
                showUploadList={false}
                beforeUpload={handleImportJson}
              >
                <Button icon={<FileTextOutlined />} className="w-full">
                  {t('导入 JSON')}
                </Button>
              </Upload>
              {isAndroid ? (
                <>
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: [
                        {
                          key: 'file',
                          icon: <FolderOpenOutlined />,
                          label: t('打开文件选择器'),
                        },
                        {
                          key: 'photo',
                          icon: <PictureOutlined />,
                          label: t('打开照片选择器'),
                        },
                      ],
                      onClick: ({ key }) => {
                        if (key === 'file') {
                          void openPngFilePicker()
                        } else {
                          pngPhotoInputRef.current?.click()
                        }
                      },
                    }}
                  >
                    <Button icon={<FileImageOutlined />} className="w-full">
                      {t('导入 PNG')}
                    </Button>
                  </Dropdown>
                  <input
                    ref={pngFileInputRef}
                    type="file"
                    className="hidden"
                    onChange={handlePngInputChange}
                  />
                  <input
                    ref={pngPhotoInputRef}
                    type="file"
                    accept="image/png,.png"
                    className="hidden"
                    onChange={handlePngInputChange}
                  />
                </>
              ) : (
                <Upload
                  accept=".png"
                  showUploadList={false}
                  beforeUpload={handleImportPng}
                >
                  <Button icon={<FileImageOutlined />} className="w-full">
                    {t('导入 PNG')}
                  </Button>
                </Upload>
              )}
            </div>
          </section>

          <section className="workbench-panel p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-slate-300">
                {t('原始数据')}
              </span>
              <Button
                size="small"
                type="primary"
                onClick={handleSubmitRawData}
                disabled={!rawData}
              >
                {t('应用 JSON')}
              </Button>
            </div>
            <Input.TextArea
              value={rawData}
              onChange={(event) => {
                setRawData(event.target.value)
                setDirty(true)
              }}
              autoSize={{ minRows: 5, maxRows: 18 }}
              placeholder={t('LLM 原始输出或角色卡 JSON')}
            />
          </section>
        </aside>

        <main
          className={`workbench-panel min-h-[calc(100dvh-16rem)] flex-col lg:flex lg:min-h-0 ${mobilePanel === 'editor' ? 'flex' : 'hidden'}`}
        >
          <div className="workbench-panel-header h-auto! flex-wrap gap-3 py-3">
            <div className="min-w-0">
              <div className="truncate font-medium text-slate-100">
                {hasCard ? card.name || t('未命名角色') : t('角色卡编辑器')}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {activeAssetId
                  ? t('当前库文件：{0}', [activeFormat.toUpperCase()])
                  : t('新角色卡草稿')}
                {dirty && (
                  <span className="ml-2 text-amber-300">
                    {t('有未保存修改')}
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                icon={<RobotOutlined />}
                disabled={!hasCard}
                onClick={openAiEditModal}
              >
                {t('AI 修改')}
              </Button>
              <Button
                icon={<SaveOutlined />}
                disabled={!hasCard || !activeAssetId}
                loading={saving}
                onClick={handleSaveCurrent}
              >
                {t('保存更新')}
              </Button>
              <Button
                icon={<FileTextOutlined />}
                disabled={!hasCard}
                loading={saving}
                onClick={() => handleSaveAs('json')}
              >
                {t('另存 JSON')}
              </Button>
              <Button
                type="primary"
                icon={<FileImageOutlined />}
                disabled={!hasCard || imageUrls.length === 0}
                loading={saving}
                onClick={() => handleSaveAs('png')}
              >
                {t('另存 PNG')}
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {!hasCard ? (
              <div className="flex h-full min-h-[420px] flex-col items-center justify-center text-center text-slate-500">
                <ThunderboltOutlined className="mb-3 text-5xl text-slate-600" />
                <div className="text-base text-slate-300">
                  {t('角色卡编辑器等待内容')}
                </div>
                <div className="mt-1 max-w-sm text-sm leading-6">
                  {t(
                    '生成或导入角色卡，也可以从右侧角色卡库载入已有 JSON / PNG。',
                  )}
                </div>
              </div>
            ) : (
              <CharacterCardEditorFields
                card={card}
                endpointId={endpointId}
                onChange={updateField}
              />
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#303640] p-3">
            <div className="flex flex-wrap gap-2">
              <Button
                icon={<DownloadOutlined />}
                onClick={handleExportJson}
                disabled={!hasCard}
              >
                {t('导出 JSON 文件')}
              </Button>
              <Button
                icon={<DownloadOutlined />}
                onClick={handleExportPng}
                disabled={!hasCard || imageUrls.length === 0}
              >
                {t('导出 PNG 文件')}
              </Button>
            </div>
            {hasCard && (
              <Button
                danger
                type="text"
                icon={<PlusOutlined />}
                onClick={handleClear}
              >
                {t('新建空白角色卡')}
              </Button>
            )}
          </div>
        </main>

        <aside
          className={`workbench-panel min-h-[calc(100dvh-16rem)] flex-col lg:flex lg:min-h-0 ${mobilePanel === 'library' ? 'flex' : 'hidden'}`}
        >
          <div className="workbench-panel-header h-auto! gap-3 py-3">
            <span>{t('角色卡库')}</span>
            <span className="text-xs font-normal text-slate-500">
              {storedCards.length} {t('张', [], 'character-card')}
            </span>
          </div>
          <div className="min-h-0 flex-1">
            <CharacterCardLibrary
              cards={storedCards}
              loading={libraryLoading}
              activeId={activeAssetId}
              onLoad={handleLoadStoredCard}
              onDelete={handleDeleteStoredCard}
              onExport={handleExportStoredCard}
            />
          </div>
        </aside>
      </div>

      <Modal
        title={t('生成角色卡')}
        open={generateModalOpen}
        centered
        width="min(640px, calc(100vw - 24px))"
        okText={t('开始生成')}
        cancelText={t('取消')}
        onOk={() => void handleGenerate()}
        onCancel={() => setGenerateModalOpen(false)}
      >
        <div className="pb-5">
          <div className="mb-2 text-sm text-slate-400">
            {t('补充信息（可选）')}
          </div>
          <Input.TextArea
            value={generateInstructions}
            onChange={(event) => setGenerateInstructions(event.target.value)}
            autoSize={{ minRows: 5, maxRows: 12 }}
            placeholder={t(
              '例如：角色为女性，姓名叫小云；也可以补充身份、性格或背景设定。留空将仅根据图片生成。',
            )}
            maxLength={2000}
            showCount
            autoFocus
          />
        </div>
      </Modal>

      <CharacterCardAiEditModal
        open={aiEditOpen}
        loading={aiEditLoading}
        instructions={aiEditInstructions}
        originalJson={aiEditOriginalJson}
        proposedJson={
          aiEditCandidate ? JSON.stringify(aiEditCandidate, null, 2) : undefined
        }
        onInstructionsChange={setAiEditInstructions}
        onGenerate={() => void handleGenerateAiEdit()}
        onAccept={handleAcceptAiEdit}
        onDiscard={handleDiscardAiEdit}
      />
    </div>
  )
}
