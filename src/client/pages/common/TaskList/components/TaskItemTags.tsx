import { ClockCircleOutlined } from '@ant-design/icons'
import { Tag, Tooltip } from 'antd'
import type { Task } from '../../../../../server/common/task-manager'
import { formatResolutionLabel } from '../../../../../shared/image-resolutions'
import { studioSourceLabel } from '../../../../../shared/studio'
import { t, useAppLanguage } from '../../../../i18n'
import {
  estimateImageCost,
  formatImageCost,
  formatImageUsd,
  formatImageUsdLabel,
} from '../../../../utils/imageCost'

interface TaskItemTagsProps {
  task: Task
  downloadedIds: string[]
  downloaded?: boolean
  compact?: boolean
  dense?: boolean
  showEndpoint?: boolean
  showMetrics?: boolean
  showDuration?: boolean
}

function formatStudioAspectRatio(value: string): string {
  const match = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(value)
  if (!match) return value

  const width = Number(match[1])
  const height = Number(match[2])
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  )
    return value

  let a = width
  let b = height
  while (b !== 0) {
    const remainder = a % b
    a = b
    b = remainder
  }

  const ratioWidth = width / a
  const ratioHeight = height / a
  return ratioWidth <= 32 && ratioHeight <= 32
    ? `${ratioWidth}:${ratioHeight}`
    : `${width}×${height}`
}

export function TaskItemMetrics({
  task,
  className = '',
  showCost = true,
  showDuration = true,
}: {
  task: Task
  className?: string
  showCost?: boolean
  showDuration?: boolean
}) {
  useAppLanguage()

  const renderCost = (record: Task) => {
    const bill = record.imageBilling
    if (
      bill?.status === 'actual' &&
      typeof bill.cost === 'number' &&
      Number.isFinite(bill.cost) &&
      bill.cost >= 0
    ) {
      return (
        <Tooltip
          title={
            <div>
              <div>
                {t('实际费用:')} {formatImageCost(bill.cost, bill.currency)}
              </div>
              {bill.quota !== undefined && (
                <div>
                  {t('扣费点数:')} {bill.quota.toLocaleString()}
                </div>
              )}
              {bill.entries?.map((entry) => (
                <div key={entry.requestId}>
                  {t('分组:')} {entry.group || t('未提供')}
                  {entry.groupRatio !== undefined
                    ? t(' · 倍率 {0}', [entry.groupRatio])
                    : ''}
                </div>
              ))}
              <div>
                {bill.source === 'provider-response'
                  ? t('来自本次请求的服务商响应，已包含服务商计费调整')
                  : t('来自本次请求的消费日志，已包含分组倍率及上游计费调整')}
              </div>
            </div>
          }
        >
          <Tag color="gold" style={{ cursor: 'help' }}>
            {t('实际')}
            {formatImageCost(bill.cost, bill.currency, true)}
          </Tag>
        </Tooltip>
      )
    }
    if (
      bill?.status === 'estimated' &&
      typeof bill.cost === 'number' &&
      Number.isFinite(bill.cost) &&
      bill.cost >= 0
    ) {
      return (
        <Tooltip
          title={
            <div>
              <div>
                {t('预估费用:')} {formatImageCost(bill.cost, bill.currency)}
              </div>
              {bill.note && <div>{bill.note}</div>}
              <div>{t('实际费用以服务商账单为准')}</div>
            </div>
          }
        >
          <Tag color="gold" style={{ cursor: 'help' }}>
            {t('约')}
            {formatImageCost(bill.cost, bill.currency, true)}
          </Tag>
        </Tooltip>
      )
    }
    const suppressLegacyEstimate =
      /pollinations|dragonapi|novelai|venice|openrouter/i.test(
        record.endpointName || '',
      )
    if (bill?.status === 'unavailable' || suppressLegacyEstimate) return null
    if (record.gptTokenUsage) {
      const inputTokens = record.gptTokenUsage.input_tokens || 0
      const outputTokens = record.gptTokenUsage.output_tokens || 0
      const estimate = estimateImageCost(
        record.source,
        inputTokens,
        outputTokens,
        bill?.estimatedGroupRatio,
      )
      if (!estimate) return null
      const inputCost = estimate.input
      const outputCost = estimate.output
      const totalCost = inputCost + outputCost
      const cost2str = formatImageUsd
      const tooltipContent = (
        <div>
          <div>
            {t('输入 tokens:')} {inputTokens}
          </div>
          <div>
            {t('输入预估费用:')} {cost2str(inputCost)}
          </div>
          <div>
            {t('输出 tokens:')} {outputTokens}
          </div>
          <div>
            {t('输出预估费用:')} {cost2str(outputCost)}
          </div>
          <div>
            {bill?.status === 'pending'
              ? t('正在查询实际账单')
              : t('未取得可匹配的实际账单')}
          </div>
          {bill?.estimatedGroupRatio !== undefined ? (
            <div>
              {t('已包含配置的分组倍率')} {bill.estimatedGroupRatio}
              {t('，未包含图片输入差价及其他计费调整')}
            </div>
          ) : (
            <div>
              {t(
                '美元基准估算，分组倍率按 1 计算，未包含图片输入差价及其他计费调整',
              )}
            </div>
          )}
          <div>{t('实际费用以服务商账单为准')}</div>
        </div>
      )

      return (
        <Tooltip title={tooltipContent}>
          <Tag color="gold" style={{ cursor: 'help' }}>
            {t('约')}
            {formatImageUsdLabel(totalCost)}
          </Tag>
        </Tooltip>
      )
    }
    return bill?.status === 'pending' ? <Tag>{t('费用查询中')}</Tag> : null
  }

  const cost = showCost ? renderCost(task) : null
  // Earlier native Gemini tasks stored the same response usage under `usage`.
  const geminiUsage = showCost && /^gemini-/.test(task.source)
    ? task.gptTokenUsage || task.usage
    : undefined
  const tokenCount = geminiUsage?.total_tokens
  const hasGeminiUsage = typeof tokenCount === 'number' &&
    Number.isFinite(tokenCount) && tokenCount >= 0
  const hasDuration =
    showDuration &&
    typeof task.duration === 'number' &&
    Number.isFinite(task.duration) &&
    task.duration > 0

  if (!cost && !hasDuration && !hasGeminiUsage) return null

  return (
    <div
      className={`flex flex-wrap items-center gap-1 [&_.ant-tag]:m-0! ${className}`}
    >
      {cost}
      {hasGeminiUsage && (
        <Tooltip
          title={
            <div>
              <div>{t('输入用量（提示词与参考图）:')} {geminiUsage.input_tokens?.toLocaleString() ?? t('未提供')} Token</div>
              <div>{t('输出用量:')} {geminiUsage.output_tokens?.toLocaleString() ?? t('未提供')} Token</div>
              <div>{t('仅统计本任务收到的用量，不包含其他任务或外部工具；不等于实际扣费。')}</div>
            </div>
          }
        >
          <Tag color="blue" style={{ cursor: 'help' }}>
            {t('用量:')} {tokenCount.toLocaleString()} Token
          </Tag>
        </Tooltip>
      )}
      {hasDuration && (
        <Tooltip title={t('生成耗时')}>
          <Tag color="lime">
            <ClockCircleOutlined className="mr-1" />
            {(task.duration! / 1000).toFixed(1)}s
          </Tag>
        </Tooltip>
      )}
    </div>
  )
}

export function TaskItemTags({
  task,
  downloadedIds,
  downloaded,
  compact = false,
  dense = false,
  showEndpoint = true,
  showMetrics = true,
  showDuration = false,
}: TaskItemTagsProps) {
  useAppLanguage()
  const isDownloaded = downloaded ?? downloadedIds?.includes(task.id)

  return (
    <div
      className={`${compact ? 'mb-1' : 'mb-2'} flex min-w-0 flex-1 flex-wrap ${
        dense
          ? 'gap-x-0.25 gap-y-1 [&_.ant-tag]:px-1! [&_.ant-tag]:text-[11px]! [&_.ant-tag]:leading-[18px]! [&_.ant-tag_.anticon]:mr-0.5!'
          : 'gap-1'
      } [&_.ant-tag]:m-0!`}
    >
      {task.studioProvenance && (
        <Tag
          color={
            task.studioProvenance.photopea === 'created' ? 'cyan' : 'purple'
          }
        >
          {studioSourceLabel(task.studioProvenance, t)}
        </Tag>
      )}
      {task.status === 'completed' && task.error && (
        <Tooltip title={task.error}>
          <Tag color="warning">{t('部分生成失败')}</Tag>
        </Tooltip>
      )}
      {task.rawTemplate?.aspectRatio && (
        <Tag color="blue">
          {task.studioProvenance || task.endpointName?.endsWith(' Studio')
            ? formatStudioAspectRatio(task.rawTemplate.aspectRatio)
            : task.rawTemplate.aspectRatio}
        </Tag>
      )}
      {(task.providerSize || task.size) && (
        <Tooltip
          title={
            task.providerSize && task.size && task.providerSize !== task.size
              ? t('当前端点不支持 {0}，已自动回退到支持的最大分辨率 {1}', [
                  formatResolutionLabel(task.size),
                  formatResolutionLabel(task.providerSize),
                ])
              : t(
                  '该尺寸仅为输入时设置的尺寸，实际会受到模型最大像素限制、比例调整和分组分辨率可用性，以实际图片比例为准',
                )
          }
          className="cursor-pointer"
        >
          <Tag color="magenta">{task.providerSize || task.size}</Tag>
        </Tooltip>
      )}
      {(task.providerQuality || task.quality) && (
        <Tag
          color={
            (task.providerQuality || task.quality) === 'high'
              ? 'red'
              : 'volcano'
          }
        >
          {task.providerQuality === 'auto'
            ? t('自动')
            : (
                {
                  low: 'L',
                  medium: 'M',
                  high: 'H',
                  xhigh: 'XH',
                  max: 'MAX',
                } as Record<string, string>
              )[task.providerQuality || task.quality || ''] ||
              task.providerQuality}
        </Tag>
      )}
      {isDownloaded ? (
        <Tag color="cyan">{t('已下载')}</Tag>
      ) : (
        <Tag color="geekblue">{t('未下载')}</Tag>
      )}
      {(showMetrics || showDuration) && (
        <TaskItemMetrics
          task={task}
          className="contents!"
          showCost={showMetrics}
        />
      )}
      {showEndpoint && !task.studioProvenance && (
        <Tooltip title={task.endpointName || t('未记录端点')}>
          <Tag color="purple" className="max-w-full truncate">
            {task.endpointName || t('未知端点')}
          </Tag>
        </Tooltip>
      )}
    </div>
  )
}
