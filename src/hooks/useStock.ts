import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, isAbortError, toErrorMessage } from '../services/api'
import { isApiUnavailable } from '../services/resilience'
import { SEED_ARTICLES } from './useCatalogue'
import type { Article } from '../types'

export type StockFilter = 'all' | 'low' | 'ok'
export type StockSortKey = 'reference' | 'designation' | 'quantite' | 'minimum' | 'emplacement'

type UseStockResult = {
  articles: Article[]
  visibleArticles: Article[]
  loading: boolean
  saving: boolean
  error: string | null
  offline: boolean
  filter: StockFilter
  setFilter: (filter: StockFilter) => void
  query: string
  setQuery: (query: string) => void
  sortKey: StockSortKey
  sortDirection: 'asc' | 'desc'
  editing: Article | null
  startEditing: (article: Article) => void
  updateEditing: (patch: Partial<Article>) => void
  cancelEditing: () => void
  saveEditing: () => Promise<boolean>
  adjustQuantity: (reference: string, delta: number) => Promise<void>
  remove: (reference: string) => Promise<boolean>
  metrics: {
    total: number
    lowStock: number
    healthy: number
    stockValue: number
  }
  reload: () => void
}

/**
 * Table de stock : chargement, filtres, recherche, ajustement des quantites
 * et edition en ligne. Bascule en mode local si l'API est indisponible.
 *
 * Le tri n'est plus gere ici : `DataTable` s'en charge (tri local, `aria-sort`).
 * Le hook expose uniquement la colonne et le sens de tri par defaut.
 */
export function useStock(): UseStockResult {
  const [articles, setArticles] = useState<Article[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  const [filter, setFilter] = useState<StockFilter>('all')
  const [query, setQuery] = useState('')
  const [sortKey] = useState<StockSortKey>('reference')
  const [sortDirection] = useState<'asc' | 'desc'>('asc')
  const [editing, setEditing] = useState<(Article & { quantiteAvant: number }) | null>(null)
  const [nonce, setNonce] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const adjusting = useRef(false)

  const reload = useCallback(() => {
    setLoading(true)
    setNonce((value) => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller

    api
      .get<Article[]>('/stock', { signal: controller.signal })
      .then((data) => {
        setArticles(Array.isArray(data) ? data : [])
        setError(null)
        setOffline(false)
      })
      .catch((cause: unknown) => {
        if (isAbortError(cause)) return
        setArticles(SEED_ARTICLES)
        setError(toErrorMessage(cause))
        setOffline(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [nonce])

  const metrics = useMemo(
    () => ({
      total: articles.length,
      lowStock: articles.filter((item) => item.quantite <= item.minimum).length,
      healthy: articles.filter((item) => item.quantite > item.minimum).length,
      stockValue: articles.reduce((sum, item) => sum + item.quantite * item.prixUnitaireHT, 0),
    }),
    [articles],
  )

  const visibleArticles = useMemo(() => {
    const needle = query.trim().toLowerCase()
    // De-duplication par reference : l'API peut renvoyer des lignes dupliquees
    // (JOIN sur emplacements). On garde la premiere occurrence.
    const seen = new Set<string>()
    const uniques = articles.filter((item) => {
      if (seen.has(item.reference)) return false
      seen.add(item.reference)
      return true
    })
    return uniques.filter((item) => {
      const matchesFilter =
        filter === 'all' ? true : filter === 'low' ? item.quantite <= item.minimum : item.quantite > item.minimum
      if (!matchesFilter) return false
      if (!needle) return true
      return (
        item.reference.toLowerCase().includes(needle) ||
        item.designation.toLowerCase().includes(needle) ||
        (item.emplacement ?? '').toLowerCase().includes(needle)
      )
    })
  }, [articles, filter, query])

  const adjustQuantity = useCallback(
    async (reference: string, delta: number) => {
      if (adjusting.current) return
      adjusting.current = true
      setSaving(true)
      try {
        const { quantite } = await api.patch<{ quantite: number }>(`/articles/${encodeURIComponent(reference)}/quantite`, { delta })
        setArticles((prev) => prev.map((item) => item.reference === reference ? { ...item, quantite } : item))
        setError(null)
        setOffline(false)
      } catch (cause) {
        if (isAbortError(cause)) return
        if (isApiUnavailable(cause)) setOffline(true)
        setError(toErrorMessage(cause))
      } finally {
        adjusting.current = false
        setSaving(false)
      }
    },
    [],
  )

  const saveEditing = useCallback(async (): Promise<boolean> => {
    if (!editing) return false
    setSaving(true)
    try {
      const updated = await api.put<Article>(`/articles/${encodeURIComponent(editing.reference)}`, editing)
      setArticles((prev) => prev.map((item) => (item.reference === editing.reference ? updated : item)))
      setEditing(null)
      setError(null)
      setOffline(false)
      return true
    } catch (cause) {
      if (isAbortError(cause)) return false
      if (isApiUnavailable(cause)) setOffline(true)
      setError(toErrorMessage(cause))
      return false
    } finally {
      setSaving(false)
    }
  }, [editing])

  const remove = useCallback(
    async (reference: string): Promise<boolean> => {
      setSaving(true)
      try {
        await api.delete(`/articles/${encodeURIComponent(reference)}`)
        setArticles((prev) => prev.filter((item) => item.reference !== reference))
        setError(null)
        setOffline(false)
        return true
      } catch (cause) {
        if (isAbortError(cause)) return false
        if (isApiUnavailable(cause)) setOffline(true)
        setError(toErrorMessage(cause))
        return false
      } finally {
        setSaving(false)
      }
    },
    [],
  )

  return {
    articles,
    visibleArticles,
    loading,
    saving,
    error,
    offline,
    filter,
    setFilter,
    query,
    setQuery,
    sortKey,
    sortDirection,
    editing,
    startEditing: (article) => setEditing({ ...article, quantiteAvant: article.quantite }),
    updateEditing: (patch: Partial<Article>) => setEditing((prev) => (prev ? { ...prev, ...patch } : prev)),
    cancelEditing: () => setEditing(null),
    saveEditing,
    adjustQuantity,
    remove,
    metrics,
    reload,
  }
}
