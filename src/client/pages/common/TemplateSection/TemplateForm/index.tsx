import {
  BulbOutlined,
  FileAddOutlined,
  PlusOutlined,
  SaveOutlined,
} from '@ant-design/icons'
import { Button, Form, message, Segmented } from 'antd'
import { hc } from 'hono/client'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import {
  nanoBanana3Provider,
  validateGptImageOptions,
} from '../../../../../shared/gpt-image-options'
import { imageRatioError } from '../../../../../shared/image-ratios'
import {
  extractResolutionFallback,
  type ResolutionFallback,
} from '../../../../../shared/image-resolutions'
import type { AppType } from '../../../../../server'
import type { TaskTemplate } from '../../../../../server/common/template-manager'
import type {
  GptImageQuality,
  GptImageSize,
} from '../../../../../server/module/gpt-image/enum'
import {
  requestChatCompletion,
  type ChatMessage,
} from '../../../../hooks/useChatCompletion'
import {
  resolveImageEndpointId,
  useEnabledImageEndpoints,
} from '../../../../hooks/useEnabledImageEndpoints'
import { useGPTImageQuota } from '../../../../hooks/useGPTImageQuota'
import { useLocalSetting } from '../../../../hooks/useLocalSetting'
import {
  resolveLlmEndpointId,
  useEnabledLlmEndpoints,
} from '../../../../hooks/useEnabledLlmEndpoints'
import { t, useAppLanguage } from '../../../../i18n'
import { localizeLlmPrompt } from '../../../../prompts/localize'
import { useGlobalStore } from '../../../../store/global'
import { openSettingModal } from '../../SettingModal'
import { TaskFolderSelect } from '../../TaskList/components/TaskFolderSelect'
import { PromptOptimizeModal } from './PromptOptimizeModal'
import { TemplateFormFields } from './TemplateFormItems'

const client = hc<AppType>('/')

interface TemplateFormProps {
  onSuccess: () => void
  showHeading?: boolean
  showQualitySetting?: boolean
  editorMode?: boolean
  activeTemplateId?: string | null
  onTemplateLoaded?: (template: Partial<TaskTemplate>) => void
  onEditingTemplateChange?: (template: TaskTemplate | null) => void
}

function GenerationQualitySetting() {
  const form = Form.useFormInstance()
  const endpointId = Form.useWatch('endpointId', form)
  const endpoints = useEnabledImageEndpoints()
  const isGeminiEndpoint = endpoints.some(
    (endpoint) => endpoint.id === endpointId && endpoint.engine === 'gemini-images',
  )
  const { isPublic } = useGPTImageQuota()
  const { gptImageSettings, setGptImageSettings } = useLocalSetting()

  const qualityHint = isGeminiEndpoint
    ? t('Gemini 的质量由模型决定，Medium / High 设置不会影响该端点。')
    : isPublic
      ? t('公用 API Key 无法使用 High 画质')
      : gptImageSettings.quality === 'high'
        ? t('但 Token 消耗大约变为 4倍，整体性价比远不如提升画面尺寸')
        : null

  return (
    <>
      <div className="flex min-w-0 items-center" title={t('画质设置')}>
        <Segmented<GptImageQuality>
          aria-label={t('画质设置')}
          block
          className="w-full min-w-0 [&_.ant-segmented-item]:min-w-0 [&_.ant-segmented-item-label]:px-1!"
          options={[
            { label: t('中画质'), value: 'medium' },
            { label: t('高画质'), value: 'high', disabled: isPublic },
          ]}
          size="middle"
          value={gptImageSettings.quality}
          onChange={(quality) =>
            setGptImageSettings((prev) => ({
              ...prev,
              quality,
            }))
          }
        />
      </div>
      {qualityHint && (
        <div className="col-span-2 text-xs text-slate-400">
          {qualityHint}
        </div>
      )}
    </>
  )
}

export function TemplateForm({
  onSuccess,
  showHeading = true,
  showQualitySetting = false,
  editorMode = false,
  activeTemplateId = null,
  onTemplateLoaded,
  onEditingTemplateChange,
}: TemplateFormProps) {
  const { language } = useAppLanguage()

  const formRef = useRef<HTMLDivElement>(null)
  const [form] = Form.useForm()
  const [submitting, setSubmitting] = useState(false)
  const [imageUrls, setImageUrls] = useState<string[]>([])
  const [uploadingCount, setUploadingCount] = useState(0)
  const [dirty, setDirty] = useState(false)
  const saveIntentRef = useRef<'save' | 'save-as'>('save-as')
  const {
    llmPrompts,
    defaultLlmPrompts,
    fillTemplateData,
    setFillTemplateData,
    pendingReferenceImage,
    clearPendingReferenceImage,
    setFocusNewestTask,
  } = useGlobalStore(
    useShallow((state) => ({
      llmPrompts: state.llmPrompts,
      defaultLlmPrompts: state.defaultLlmPrompts,
      fillTemplateData: state.fillTemplateData,
      setFillTemplateData: state.setFillTemplateData,
      pendingReferenceImage: state.pendingReferenceImage,
      clearPendingReferenceImage: state.clearPendingReferenceImage,
      setFocusNewestTask: state.setFocusNewestTask,
    })),
  )
  const {
    gptImageSettings,
    optimizeEndpointId,
    setGptImageSettings,
    setOptimizeEndpointId,
  } = useLocalSetting()
  const endpoints = useEnabledImageEndpoints()
  const llmEndpoints = useEnabledLlmEndpoints()
  const preferredEndpointId = resolveImageEndpointId(
    endpoints,
    gptImageSettings.selectedEndpointId,
    gptImageSettings.defaultEndpointId,
  )
  // 提示词优化弹框状态
  const [optimizeOpen, setOptimizeOpen] = useState(false)
  const [optimizeLoading, setOptimizeLoading] = useState(false)
  const [optimizeText, setOptimizeText] = useState('')
  const [optimizeSourcePrompt, setOptimizeSourcePrompt] = useState('')
  const pendingOriginalPromptRef = useRef<string | undefined>(undefined)

  // 触发填入模板数据
  useEffect(() => {
    if (fillTemplateData) {
      form.setFieldValue('gptImageOptions', fillTemplateData.gptImageOptions || {})
      form.setFieldsValue({
        title: fillTemplateData.title,
        folder: fillTemplateData.folder,
        endpointId: resolveImageEndpointId(
          endpoints,
          fillTemplateData.endpointId,
          preferredEndpointId,
        ),
        aspectRatio: fillTemplateData.aspectRatio || '1:1',
        injectAspectRatio: fillTemplateData.injectAspectRatio ?? false,
        gpt2QualityOptimization: fillTemplateData.gpt2QualityOptimization,
        n: fillTemplateData.n || 1,
        prompt: fillTemplateData.prompt,
        usageType: fillTemplateData.usageType || 'image',
      })
      setImageUrls(fillTemplateData.images || [])
      onTemplateLoaded?.(fillTemplateData)
      if (fillTemplateData.endpointId) {
        setGptImageSettings((prev) => ({
          ...prev,
          selectedEndpointId: resolveImageEndpointId(
            endpoints,
            fillTemplateData.endpointId,
            preferredEndpointId,
          ),
        }))
      }
      setFillTemplateData(null)
      setDirty(false)
      pendingOriginalPromptRef.current = undefined

      setTimeout(() => {
        formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 100)
    }
  }, [
    endpoints,
    fillTemplateData,
    form,
    gptImageSettings.selectedEndpointId,
    preferredEndpointId,
    setFillTemplateData,
    setGptImageSettings,
    onTemplateLoaded,
  ])

  useEffect(() => {
    if (!pendingReferenceImage) return

    setImageUrls((currentUrls) =>
      currentUrls.includes(pendingReferenceImage.url)
        ? currentUrls
        : [...currentUrls, pendingReferenceImage.url],
    )
    setDirty(true)
    clearPendingReferenceImage()
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [clearPendingReferenceImage, pendingReferenceImage])

  useEffect(() => {
    if (
      !endpoints.some(
        (endpoint) => endpoint.id === form.getFieldValue('endpointId'),
      )
    ) {
      form.setFieldValue('endpointId', preferredEndpointId)
    }
  }, [endpoints, form, preferredEndpointId])

  const doTrial = async (size: GptImageSize) => {
    const prompt = form.getFieldValue('prompt')
    const n = form.getFieldValue('n') || 1
    if (!prompt) {
      message.warning(t('请先填写提示词'))
      return
    }
    const aspectRatio = form.getFieldValue('aspectRatio') || '1:1'
    const injectAspectRatio = form.getFieldValue('injectAspectRatio') || false
    const gpt2QualityOptimization =
      form.getFieldValue('gpt2QualityOptimization') || false
    const endpointId = resolveImageEndpointId(
      useGlobalStore.getState().endpoints,
      form.getFieldValue('endpointId'),
      preferredEndpointId,
    )
    if (!endpointId) {
      message.warning(t('无可用端点，请到设置中添加或启用'))
      return
    }
    const gptImageOptions = form.getFieldValue('gptImageOptions')
    const endpoint = endpoints.find((item) => item.id === endpointId)
    const optionsError = endpoint && (
      imageRatioError(endpoint, imageUrls.length > 0, aspectRatio) ||
      validateGptImageOptions(gptImageOptions, endpoint, imageUrls.length, n)
    )
    if (optionsError) {
      message.warning(t(optionsError))
      return
    }
    // 一次优化记录只绑定下一次生成，避免后续普通任务复用旧提示词。
    const originalPrompt = pendingOriginalPromptRef.current
    pendingOriginalPromptRef.current = undefined

    let resolutionFallback: ResolutionFallback | undefined
    if (size === '4k') {
      try {
        const checkRes = await client.api.gptImage['resolve-size'].$post({
          json: {
            endpointId,
            size,
            hasImages: imageUrls.length > 0,
            outputFormat: gptImageOptions?.outputFormat,
          },
        })
        const checkData = await checkRes.json()
        if (checkData.success) {
          resolutionFallback = extractResolutionFallback(checkData)
        }
      } catch {
        // Fallback will still be applied server-side during generation.
      }
    }

    if (resolutionFallback) {
      message.warning(
        t('当前端点不支持 {0}，已自动回退到支持的最大分辨率 {1}', [
          resolutionFallback.requested,
          resolutionFallback.resolved,
        ]),
        5,
      )
    } else {
      message.success(t('任务提交成功'))
    }
    // 提交即让任务列表与画布自动聚焦到最新任务，无需等待生成成功
    setFocusNewestTask()
    try {
      const res = await client.api.gptImage.trial.$post({
        json: {
          prompt,
          title: form.getFieldValue('title'),
          endpointId,
          aspectRatio,
          injectAspectRatio,
          gpt2QualityOptimization,
          gptImageOptions,
          language,
          images: imageUrls,
          size,
          quality: gptImageSettings.quality,
          n,
          originalPrompt,
          folderId: useGlobalStore.getState().generationFolderId,
          writeMetadata: gptImageSettings.writeGenerationMetadata ?? true,
        },
      })

      const data = await res.json()

      if (!data.success) {
        message.error(t(data.error || '') || t('生成失败'))
      } else {
        const responseFallback = extractResolutionFallback(data)
        if (!resolutionFallback && responseFallback) {
          message.warning(
            t('当前端点不支持 {0}，已自动回退到支持的最大分辨率 {1}', [
              responseFallback.requested,
              responseFallback.resolved,
            ]),
            5,
          )
        }
        // 提交成功后让任务列表与画布自动聚焦到最新任务
        setFocusNewestTask()
      }
    } catch (error) {
      message.error(t('请求失败'))
    }
  }

  const handleTrial = (size: GptImageSize) => {
    const prompt = form.getFieldValue('prompt')
    if (!prompt) {
      message.warning(t('请先填写提示词'))
      return
    }

    if (endpoints.length === 0) {
      openSettingModal({
        initialTab: 'gpt-image',
        onSuccess: () => {
          doTrial(size)
        },
      })
      return
    }

    doTrial(size)
  }

  // —— 提示词优化 ——
  const handlePromptOptimize = async () => {
    const prompt = form.getFieldValue('prompt') as string | undefined
    const aspectRatio = form.getFieldValue('aspectRatio') || '1:1'
    const injectAspectRatio = form.getFieldValue('injectAspectRatio') || false
    if (!prompt && imageUrls.length === 0) {
      message.warning(t('请先填写提示词或上传图片'))
      return
    }

    const endpointId = resolveLlmEndpointId(llmEndpoints, optimizeEndpointId)
    if (!endpointId) {
      openSettingModal({ initialTab: 'llm-endpoints' })
      return
    }
    if (optimizeEndpointId !== endpointId) {
      setOptimizeEndpointId(endpointId)
    }

    setOptimizeOpen(true)
    setOptimizeLoading(true)
    setOptimizeText('')
    setOptimizeSourcePrompt(prompt || '')
    try {
      const content: any[] = []
      // 系统提示词
      const messages: ChatMessage[] = [
        { role: 'system', content: localizeLlmPrompt('optimizePrompt', llmPrompts.optimizePrompt, defaultLlmPrompts, language) },
      ]
      // 用户消息：文本 + 图片
      if (
        (gptImageSettings.sendAspectRatioToPromptOptimize ?? true) &&
        !injectAspectRatio
      ) {
        content.push({
          type: 'text',
          text: prompt
            ? `${prompt}，画面比例${aspectRatio}`
            : `画面比例${aspectRatio}`,
        })
      } else if (prompt) {
        // 关闭比例发送或生成阶段已注入比例时，只发送原提示词。
        content.push({ type: 'text', text: prompt })
      }
      for (const url of imageUrls) {
        content.push({ type: 'image_url', image_url: { url } })
      }
      if (content.length > 0) {
        messages.push({ role: 'user', content: content as any })
      }
      const result = await requestChatCompletion({ endpointId, messages })
      setOptimizeText(result || t('（优化结果为空）'))
    } catch (error: any) {
      message.error(t(error.message) || t('提示词优化失败'))
      setOptimizeOpen(false)
    } finally {
      setOptimizeLoading(false)
    }
  }

  const handleAdoptOptimize = (text: string) => {
    form.setFieldsValue({ prompt: text })
    pendingOriginalPromptRef.current = optimizeSourcePrompt
    setDirty(true)
    setOptimizeOpen(false)
    message.success(t('已采纳优化后的提示词'))
  }

  const handleFinish = async (values: any) => {
    setSubmitting(true)
    try {
      const payload = {
        ...values,
        images: imageUrls,
      }
      const shouldUpdate =
        editorMode &&
        saveIntentRef.current === 'save' &&
        Boolean(activeTemplateId)
      const res = shouldUpdate
        ? await client.api.template[':id'].$put({
            param: { id: activeTemplateId! },
            json: {
              title: payload.title,
              endpointId: payload.endpointId,
              prompt: payload.prompt,
              aspectRatio: payload.aspectRatio,
              injectAspectRatio: payload.injectAspectRatio,
              gptImageOptions: payload.gptImageOptions,
              folder: payload.folder,
              images: payload.images,
              n: payload.n,
            },
          })
        : await client.api.template.$post({ json: payload })
      const json = await res.json()

      if (json.success) {
        message.success(shouldUpdate ? t('模板已更新') : t('已另存为新模板'))
        setDirty(false)
        pendingOriginalPromptRef.current = undefined
        if (editorMode) {
          onEditingTemplateChange?.(json.data as TaskTemplate)
        } else {
          form.resetFields()
          form.setFieldValue('endpointId', preferredEndpointId)
          setImageUrls([])
        }
        onSuccess()
      } else {
        message.error(t(json.error || '') || t('保存失败'))
      }
    } catch (error) {
      message.error(t('请求失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleNewTemplate = () => {
    form.resetFields()
    form.setFieldsValue({
      usageType: 'image',
      endpointId: preferredEndpointId,
      aspectRatio: '1:1',
      n: 1,
    })
    setImageUrls([])
    setDirty(false)
    pendingOriginalPromptRef.current = undefined
    onEditingTemplateChange?.(null)
    message.success(t('已新建空白模板草稿'))
  }

  const promptValue = Form.useWatch('prompt', form) || ''
  const outputFormat = Form.useWatch(['gptImageOptions', 'outputFormat'], form)
  const outputEndpointId = Form.useWatch('endpointId', form)
  const outputEndpoint = endpoints.find((item) => item.id === outputEndpointId)
  const isGif = outputFormat === 'gif' || outputFormat === 'sheet-gif'
  const bananaProvider = outputEndpoint && nanoBanana3Provider(outputEndpoint, imageUrls.length > 0)
  const isSheetGif = outputFormat === 'sheet-gif' || (isGif && bananaProvider)
  const bananaSvg = outputFormat === 'svg' && bananaProvider
  const spicySvg = bananaSvg && bananaProvider === 'spicyapi'

  return (
    <>
      {showHeading && (
        <h3 className="mb-4 flex items-center gap-2 text-lg font-semibold text-slate-100">
          <PlusOutlined className="app-accent-text" /> {t('新增模板')}
        </h3>
      )}
      <Form
        form={form}
        layout="vertical"
        onFinish={handleFinish}
        initialValues={{
          usageType: 'image',
          endpointId: preferredEndpointId,
          aspectRatio: '1:1',
          n: 1,
        }}
        onValuesChange={() => setDirty(true)}
      >
        <div ref={formRef} />
        {/* usageType 固定为 image（引擎由端点决定，无需在表单区分） */}
        <Form.Item name="usageType" hidden>
          <input />
        </Form.Item>

        <TemplateFormFields
          form={form}
          imageUrls={imageUrls}
          setImageUrls={(urls) => {
            setImageUrls(urls)
            setDirty(true)
          }}
          setUploadingCount={setUploadingCount}
          syncSelectedEndpoint
          optimizeButton={
            <Button
              size="small"
              type="link"
              icon={<BulbOutlined />}
              className="h-auto! px-0!"
              onClick={handlePromptOptimize}
            >
              {t('提示词优化')}
            </Button>
          }
        />

        {!editorMode && <TaskFolderSelect />}

        <Form.Item className="mb-0! pt-4">
          {editorMode ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  {activeTemplateId ? t('正在编辑已保存模板') : t('新模板草稿')}
                  <span className="mx-2 text-slate-700">·</span>
                  {t('提示词')} {String(promptValue).length} {t('字')}
                  <span className="mx-2 text-slate-700">·</span>
                  {t('参考图')} {imageUrls.length} {t('张')}
                </span>
                <span className={dirty ? 'text-amber-300' : 'text-emerald-400'}>
                  {dirty ? t('有未保存修改') : t('已保存')}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-[auto_1fr_1fr]">
                <Button
                  icon={<PlusOutlined />}
                  onClick={handleNewTemplate}
                  disabled={submitting}
                >
                  {t('新建空白')}
                </Button>
                <Button
                  icon={<SaveOutlined />}
                  htmlType="submit"
                  loading={submitting && saveIntentRef.current === 'save'}
                  disabled={uploadingCount > 0 || !activeTemplateId}
                  onClick={() => {
                    saveIntentRef.current = 'save'
                  }}
                >
                  {t('保存当前模板')}
                </Button>
                <Button
                  type="primary"
                  icon={<FileAddOutlined />}
                  htmlType="submit"
                  loading={submitting && saveIntentRef.current === 'save-as'}
                  disabled={uploadingCount > 0}
                  onClick={() => {
                    saveIntentRef.current = 'save-as'
                  }}
                >
                  {t('另存为新模板')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 [&>:last-child:nth-child(odd)]:col-span-2">
              {((isGif && !isSheetGif) || gptImageSettings.enable1K || spicySvg ||
                (bananaSvg && !gptImageSettings.enable2K)) && (
                <Button
                  onClick={() => handleTrial('1k')}
                  disabled={uploadingCount > 0}
                  size="large"
                  className="app-accent-outline grow"
                >
                  {isSheetGif
                    ? t('生成 GIF（{0} 帧图）', ['1K'])
                    : isGif
                      ? t('生成 GIF 动图')
                      : spicySvg
                        ? t('生成分层 SVG')
                        : t('生成1K图')}
                </Button>
              )}
              {!spicySvg && (!isGif || isSheetGif) && gptImageSettings.enable2K && (
                <Button
                  onClick={() => handleTrial('2k')}
                  disabled={uploadingCount > 0}
                  size="large"
                  className="grow"
                >
                  {isSheetGif
                    ? t('生成 GIF（{0} 帧图）', ['2K'])
                    : t('生成2K图')}
                </Button>
              )}
              {!bananaSvg && (!isGif || isSheetGif) && gptImageSettings.enable4K && (
                <Button
                  onClick={() => handleTrial('4k')}
                  disabled={uploadingCount > 0}
                  size="large"
                  className="grow"
                >
                  {isSheetGif
                    ? t('生成 GIF（{0} 帧图）', ['4K'])
                    : t('生成4K图')}
                </Button>
              )}
              {showQualitySetting && <GenerationQualitySetting />}
              <Button
                type="primary"
                htmlType="submit"
                loading={submitting}
                disabled={uploadingCount > 0}
                className="col-span-2 grow"
                size="large"
              >
                {t('保存模板')}
              </Button>
            </div>
          )}
        </Form.Item>
      </Form>
      <PromptOptimizeModal
        open={optimizeOpen}
        loading={optimizeLoading}
        initialText={optimizeText}
        onCancel={() => setOptimizeOpen(false)}
        onAdopt={handleAdoptOptimize}
      />
    </>
  )
}
