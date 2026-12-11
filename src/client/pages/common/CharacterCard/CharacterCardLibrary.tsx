import {
  ArrowLeftOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FileTextOutlined,
  SearchOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
} from '@ant-design/icons'
import {
  Button,
  Empty,
  Input,
  Popconfirm,
  Select,
  Spin,
  Tag,
  Tooltip,
} from 'antd'
import dayjs from 'dayjs'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { StoredCharacterCard } from '../../../../server/common/character-card-manager'
import { t, useAppLanguage } from '../../../i18n'
import { ThumbnailImage } from '../components/ThumbnailImage'

const zhCollator = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
})

type SortField = 'updatedAt' | 'createdAt' | 'name' | 'format'

const PAGE_SIZE = 24

const SORT_OPTIONS: { value: SortField; label: string }[] = [
  {
    value: 'updatedAt',
    get label() {
      return t('更新时间')
    },
  },
  {
    value: 'createdAt',
    get label() {
      return t('创建时间')
    },
  },
  {
    value: 'name',
    get label() {
      return t('名称')
    },
  },
  {
    value: 'format',
    get label() {
      return t('格式')
    },
  },
]

interface CharacterCardLibraryProps {
  cards: StoredCharacterCard[]
  loading: boolean
  activeId?: string | null
  onLoad: (card: StoredCharacterCard) => void
  onDelete: (card: StoredCharacterCard) => void
  onExport: (card: StoredCharacterCard) => void
}

export function CharacterCardLibrary({
  cards,
  loading,
  activeId,
  onLoad,
  onDelete,
  onExport,
}: CharacterCardLibraryProps) {
  useAppLanguage()

  const [keyword, setKeyword] = useState('')
  const deferredKeyword = useDeferredValue(keyword)
  const [sortField, setSortField] = useState<SortField>('updatedAt')
  const [sortDesc, setSortDesc] = useState(true)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  const sortedCards = useMemo(() => {
    const normalized = deferredKeyword.trim().toLocaleLowerCase('zh-CN')
    const filtered = normalized
      ? cards.filter((card) =>
          [card.name, card.format].some((value) =>
            value.toLocaleLowerCase('zh-CN').includes(normalized),
          ),
        )
      : cards.slice()
    const dir = sortDesc ? -1 : 1
    return filtered.sort((a, b) => {
      let cmp = 0
      if (sortField === 'name') {
        cmp = zhCollator.compare(a.name || '', b.name || '')
      } else if (sortField === 'format') {
        cmp = a.format.localeCompare(b.format)
      } else {
        cmp = a[sortField] - b[sortField]
      }
      return cmp * dir
    })
  }, [cards, deferredKeyword, sortField, sortDesc])

  // 筛选或排序条件变化时重置分页
  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [deferredKeyword, sortField, sortDesc, cards])

  const visibleCards = sortedCards.slice(0, visibleCount)
  const hasMore = visibleCards.length < sortedCards.length

  // 无限滚动：滚动到列表底部附近时加载下一批。
  // 依赖 visibleCount 以便在哨兵仍可见时（首批未填满容器）能连续触发加载。
  useEffect(() => {
    if (!hasMore) return
    const sentinel = sentinelRef.current
    const root = scrollRef.current
    if (!sentinel || !root) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((count) => count + PAGE_SIZE)
        }
      },
      { root, rootMargin: '300px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, visibleCount])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-[#303640] p-3">
        <Input
          allowClear
          prefix={<SearchOutlined />}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder={t('搜索角色名或格式')}
        />
        <div className="flex items-center gap-2">
          <Select
            size="small"
            value={sortField}
            onChange={setSortField}
            options={SORT_OPTIONS.map((option) => ({ ...option }))}
            className="flex-1"
          />
          <Tooltip title={sortDesc ? t('降序') : t('升序')}>
            <Button
              size="small"
              icon={
                sortDesc ? (
                  <SortDescendingOutlined />
                ) : (
                  <SortAscendingOutlined />
                )
              }
              onClick={() => setSortDesc((v) => !v)}
            />
          </Tooltip>
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-3">
        {loading ? (
          <div className="flex h-40 items-center justify-center">
            <Spin />
          </div>
        ) : visibleCards.length === 0 ? (
          <div className="flex min-h-64 items-center justify-center">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                keyword ? t('没有匹配的角色卡') : t('暂无已保存角色卡')
              }
            />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              {visibleCards.map((item) => {
                const active = item.id === activeId
                return (
                  <article
                    key={item.id}
                    className={`overflow-hidden rounded-lg border bg-[#1a1e24] transition-colors ${
                      active
                        ? 'app-accent-selection'
                        : 'border-[#343a44] hover:border-[#4a5361]'
                    }`}
                  >
                    <div className="relative aspect-[2/3] overflow-hidden bg-[#111318]">
                      {item.format === 'png' && item.imageUrl ? (
                        <ThumbnailImage
                          src={item.imageUrl}
                          alt={item.name}
                          preview={{ src: item.imageUrl }}
                          classNames={{
                            root: 'h-full! w-full!',
                            image: 'h-full! w-full! object-cover',
                          }}
                        />
                      ) : (
                        <div className="flex h-full flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_center,rgba(56,189,248,0.12),transparent_65%)] text-sky-300/75">
                          <FileTextOutlined className="text-5xl" />
                          <span className="text-xs tracking-[0.2em]">JSON</span>
                        </div>
                      )}

                      <div className="absolute top-2 left-2 z-10">
                        <Tooltip title={t('载入到角色卡工作区')}>
                          <Button
                            type="primary"
                            shape="circle"
                            size="small"
                            icon={<ArrowLeftOutlined />}
                            onClick={() => onLoad(item)}
                          />
                        </Tooltip>
                      </div>
                      <div className="absolute top-2 right-2 z-10 flex gap-1">
                        <Tooltip title={t('导出角色卡')}>
                          <Button
                            shape="circle"
                            size="small"
                            icon={<DownloadOutlined />}
                            className="border-white/15! bg-black/60! text-white!"
                            onClick={() => onExport(item)}
                          />
                        </Tooltip>
                        <Popconfirm
                          title={t('删除“{0}”？', [item.name])}
                          description={t('仅删除角色卡库中的副本。')}
                          okText={t('删除')}
                          cancelText={t('取消')}
                          okButtonProps={{ danger: true }}
                          onConfirm={() => onDelete(item)}
                        >
                          <Button
                            danger
                            shape="circle"
                            size="small"
                            icon={<DeleteOutlined />}
                            className="border-white/15! bg-black/60!"
                          />
                        </Popconfirm>
                      </div>
                    </div>

                    <div className="p-2.5">
                      <div className="truncate text-sm font-medium text-slate-100">
                        {item.name || t('未命名角色')}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <Tag
                          color={item.format === 'png' ? 'purple' : 'blue'}
                          className="m-0! text-[10px]!"
                        >
                          {item.format.toUpperCase()}
                        </Tag>
                        <span className="truncate text-[10px] text-slate-500">
                          {dayjs(item.updatedAt).format('MM/DD HH:mm')}
                        </span>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
            {hasMore && (
              <div
                ref={sentinelRef}
                className="flex items-center justify-center py-4 text-xs text-slate-500"
              >
                <Spin size="small" />
                <span className="ml-2">{t('加载更多…')}</span>
              </div>
            )}
            {!hasMore && sortedCards.length > PAGE_SIZE && (
              <div className="py-3 text-center text-[11px] text-slate-600">
                {t('已全部加载（')}
                {sortedCards.length} {t('张）')}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
