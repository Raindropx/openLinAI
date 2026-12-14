import { Alert, Button, Form, Input, InputNumber, Select, Switch } from 'antd'
import {
  GPT_IMAGE_GIF_DEFAULT_FRAMES,
  GPT_IMAGE_GIF_DEFAULT_FRAME_MS,
  GPT_IMAGE_GIF_MAX_FRAMES,
  gptImageSvgRestriction,
  nanoBanana3Provider,
  supportsGptImageOptions,
  validateGptImageOptions,
  type GptImageOptions,
} from '../../../../../shared/gpt-image-options'
import { useEnabledImageEndpoints } from '../../../../hooks/useEnabledImageEndpoints'
import { t, useAppLanguage } from '../../../../i18n'
import { LocalSheetGif } from './LocalSheetGif'

export function GptImageOutputOptions({ imageCount }: { imageCount: number }) {
  useAppLanguage()
  const form = Form.useFormInstance()
  const endpointId = Form.useWatch('endpointId', form)
  const options = Form.useWatch('gptImageOptions', { form, preserve: true }) as
    | GptImageOptions
    | undefined
  const n = Form.useWatch('n', form) || 1
  const endpoints = useEnabledImageEndpoints()
  const endpoint = endpoints.find((item) => item.id === endpointId)
  const nanoBanana3 = endpoint && nanoBanana3Provider(endpoint, imageCount > 0)
  const nativeOptions =
    endpoint &&
    !nanoBanana3 &&
    supportsGptImageOptions(endpoint, imageCount > 0)
  const hasOptions =
    options && Object.values(options).some((value) => value !== undefined)
  if (!endpoint && !hasOptions) return null
  const error =
    endpoint && validateGptImageOptions(options, endpoint, imageCount, n)
  const format = options?.outputFormat
  const sheet = format === 'sheet-gif'
  const animated = format === 'gif' || sheet
  const gridSize = Math.ceil(
    Math.sqrt(options?.frameCount ?? GPT_IMAGE_GIF_DEFAULT_FRAMES),
  )
  const layered = Boolean(
    nanoBanana3 && (format === 'svg' || format === 'layers'),
  )
  const svgRestriction =
    endpoint && gptImageSvgRestriction(endpoint, imageCount > 0)

  return (
    <div className="mb-4 grid min-w-0 grid-cols-2 gap-x-3 gap-y-2">
      {error && (
        <Alert className="col-span-2" type="warning" title={t(error)} />
      )}
      {(!endpoint || error) && (
        <Button
          className="col-span-2"
          onClick={() => form.setFieldValue('gptImageOptions', {})}
        >
          {t('使用默认输出')}
        </Button>
      )}
      {endpoint && (
        <>
          <Form.Item
            name={['gptImageOptions', 'outputFormat']}
            label={t('输出格式')}
            className="mb-0!"
          >
            <Select
              placeholder={nativeOptions ? 'PNG' : t('模型默认')}
              allowClear
              options={[
                ...(nativeOptions
                  ? [
                      { value: 'png', label: 'PNG' },
                      { value: 'jpeg', label: 'JPEG' },
                      { value: 'webp', label: 'WebP' },
                      { value: 'gif', label: t('原生 GIF') },
                      {
                        value: 'svg',
                        label: t('SVG 矢量图'),
                        disabled: Boolean(svgRestriction),
                      },
                    ]
                  : []),
                { value: 'sheet-gif', label: t('通用 GIF（帧图合成）') },
                ...(nanoBanana3
                  ? [
                      ...(format === 'gif'
                        ? [{ value: 'gif', label: t('GIF 动图') }]
                        : []),
                      { value: 'svg', label: t('分层 SVG') },
                      ...(nanoBanana3 === 'spicyapi'
                        ? []
                        : [{ value: 'layers', label: t('位图拆层') }]),
                    ]
                  : []),
              ]}
              onChange={(value) => {
                if (value !== 'svg')
                  form.setFieldValue(['gptImageOptions', 'svgModel'], undefined)
                if (value !== 'sheet-gif')
                  form.setFieldValue(
                    ['gptImageOptions', 'keepSheet'],
                    undefined,
                  )
                if (value !== 'gif' && value !== 'sheet-gif') {
                  form.setFieldValue(
                    ['gptImageOptions', 'frameCount'],
                    undefined,
                  )
                  form.setFieldValue(
                    ['gptImageOptions', 'frameDurationMs'],
                    undefined,
                  )
                }
                if (value === 'svg' || value === 'layers') {
                  form.setFieldValue('n', 1)
                  if (nanoBanana3)
                    form.setFieldValue(
                      ['gptImageOptions', 'transparentBackground'],
                      undefined,
                    )
                }
              }}
            />
          </Form.Item>
          {nanoBanana3 && !layered && (
            <Form.Item
              name={['gptImageOptions', 'transparentBackground']}
              valuePropName="checked"
              getValueFromEvent={(checked: boolean) => checked || undefined}
              label={t('透明背景')}
              className="mb-0!"
            >
              <Switch />
            </Form.Item>
          )}
          {nativeOptions && (
            <Form.Item
              name={['gptImageOptions', 'complexity']}
              label={t('规划复杂度')}
              className="mb-0!"
            >
              <Select
                allowClear
                placeholder={t('模型默认')}
                options={[
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                ]}
              />
            </Form.Item>
          )}
          {nativeOptions && svgRestriction && error !== svgRestriction && (
            <div className="col-span-2 text-xs text-slate-400">
              {t(svgRestriction)}
            </div>
          )}
          {format === 'layers' && nanoBanana3 && (
            <div className="col-span-2 text-xs text-slate-400">
              {t(
                '上传一张图，在提示词中写明要拆出的元素。结果按背景、前景顺序保存为独立图片，每层单独计费。',
              )}
            </div>
          )}
          {layered && format === 'svg' && (
            <div className="col-span-2 text-xs text-slate-400">
              {nanoBanana3 === 'spicyapi'
                ? t('由 SpicyAPI 的独立分层接口生成，按 SVG 单独计费。')
                : t('使用 1K 或 2K 生成可编辑的分层 SVG，可添加参考图。')}
            </div>
          )}
          {animated && (
            <>
              <Form.Item
                name={['gptImageOptions', 'frameCount']}
                label={t('动画帧数')}
                preserve={false}
                getValueFromEvent={(value) => value ?? undefined}
                className="mb-0!"
              >
                <InputNumber
                  min={2}
                  max={GPT_IMAGE_GIF_MAX_FRAMES}
                  precision={0}
                  placeholder={String(GPT_IMAGE_GIF_DEFAULT_FRAMES)}
                  className="w-full!"
                />
              </Form.Item>
              <Form.Item
                name={['gptImageOptions', 'frameDurationMs']}
                label={t('每帧时长（毫秒）')}
                preserve={false}
                getValueFromEvent={(value) => value ?? undefined}
                className="mb-0!"
              >
                <InputNumber
                  min={20}
                  max={2000}
                  step={10}
                  precision={0}
                  placeholder={String(GPT_IMAGE_GIF_DEFAULT_FRAME_MS)}
                  className="w-full!"
                />
              </Form.Item>
              <div className="col-span-2 text-xs text-slate-400">
                {sheet || nanoBanana3
                  ? t(
                      '分辨率指整张帧图，单帧裁切后会更小。默认 9 帧、每帧 200 毫秒，支持静态参考图；GIF 透明度只有全透和不透两档。',
                    )
                  : t(
                      '支持静态参考图。默认 9 帧、每帧 200 毫秒，帧数可设为 2–16。GIF 尺寸由模型自动选择，预览保留动画；请在提示词中描述动作和循环。',
                    )}
              </div>
              {sheet && (
                <>
                  <Form.Item
                    name={['gptImageOptions', 'keepSheet']}
                    label={t('保留原始帧图')}
                    valuePropName="checked"
                    getValueFromEvent={(checked: boolean) =>
                      checked || undefined
                    }
                    preserve={false}
                    className="mb-0!"
                  >
                    <Switch />
                  </Form.Item>
                  <LocalSheetGif
                    initial={{
                      frameCount:
                        options?.frameCount ?? GPT_IMAGE_GIF_DEFAULT_FRAMES,
                      delay:
                        options?.frameDurationMs ??
                        GPT_IMAGE_GIF_DEFAULT_FRAME_MS,
                      columns: gridSize,
                      rows: gridSize,
                    }}
                  />
                  <div className="col-span-2 text-xs text-slate-400">
                    {t(
                      '每张动图生成一张 {0}×{0} 帧图，按行切帧。请描述循环动作。模型画偏网格时可能切错，保留帧图可供重新合成。',
                      [String(gridSize)],
                    )}
                  </div>
                </>
              )}
            </>
          )}
          {nativeOptions && format === 'svg' && (
            <div className="col-span-2">
              <Form.Item
                name={['gptImageOptions', 'svgModel']}
                label={t('SVG 作者模型')}
                preserve={false}
                extra={t(
                  '填写上游支持的 SVG 作者模型 ID；留空使用上游默认。提示缺少 svg.model 时需填写，作者模型可能单独计费。',
                )}
              >
                <Input
                  maxLength={200}
                  allowClear
                  placeholder={t('留空使用上游默认')}
                />
              </Form.Item>
              <div className="text-xs text-slate-400">
                {t(
                  'SVG 每次一张，下载保留矢量格式；参考图支持和 SVG 权限取决于上游。',
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
