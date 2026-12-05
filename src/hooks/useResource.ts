/**
 * Hook CRUD generique pour les ressources de l'API.
 *
 * Les 8 metiers du schema v2 ont le meme contrat (liste, lecture, creation,
 * mise a jour, suppression). Factorise ici plutot que dans chaque vue :
 * annulation au démontage, état de chargement, et surtout le comportement
 * « mode degrade » deja en place sur le catalogue.
 *
 * Ce qui est specifique a un metier (validation Zod, transformation avant
 * envoi) reste dans la vue : le hook ne connait que le transport.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, isAbortError, toErrorMessage, ApiError } from '../services/api'
import { isApiUnavailable } from '../services/resilience'
import { invalidateReferentials } from './useReferentials'

export type ResourcePagination = {
  page: number
  hasNext: boolean
  setPage: (page: number) => void
}

export type ResourceState<TRow> = {
  rows: TRow[]
  loading: boolean
  saving: boolean
  error: string | null
  /** `true` si l'API est injoignable ; le repli local dépend des options. */
  offline: boolean
  reload: () => void
  create: (payload: unknown) => Promise<TRow | null>
  update: (id: number, payload: unknown) => Promise<TRow | null>
  remove: (id: number) => Promise<boolean>
  pagination?: ResourcePagination
}

type Options<TRow> = {
  /** Chemin de collection, par exemple `/clients`. */
  path: string
  /** Ligne de repli affichee si l'API est injoignable. */
  fallback?: TRow[]
  /** Tri applique a la liste renvoyee. */
  sort?: (rows: TRow[]) => TRow[]
  paginated?: boolean
}

/**
 * Determine si une erreur signifie « l'API n'existe pas » (mode degrade) ou
 * « l'operation a echoue » (erreur metier a afficher).
 *
 * Un 401 ou 403 doit remonter comme une erreur : ce n'est pas l'API qui est
 * absente, c'est l'utilisateur qui n'a pas le droit, et le faire passer en
 * mode local afficherait des donnees de demonstration a la place d'un refus.
 */
function shouldDegrade(error: unknown): boolean {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return false
  return isApiUnavailable(error)
}

export function useResource<TRow extends { id: number }>(options: Options<TRow>): ResourceState<TRow> {
  const { path, fallback = [], sort, paginated = false } = options

  const [rows, setRows] = useState<TRow[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [page, setPageIndex] = useState(1)
  const [hasNext, setHasNext] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const reload = useCallback(() => {
    abortRef.current?.abort()
    setLoading(true)
    setNonce((value) => value + 1)
  }, [])

  const setPage = useCallback((next: number) => {
    if (next < 1 || next === page) return
    abortRef.current?.abort()
    setRows([])
    setLoading(true)
    setPageIndex(next)
  }, [page])

  useEffect(() => {
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller

    api
      .get<TRow[] | { rows: TRow[]; hasNext: boolean }>(paginated ? `${path}?page=${page}` : path, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        const list = Array.isArray(data) ? data : data?.rows ?? []
        if (paginated && page > 1 && list.length === 0) {
          setPage(page - 1)
          return
        }
        setHasNext(!Array.isArray(data) && data?.hasNext === true)
        setRows(sort ? sort(list) : list)
        setError(null)
        setOffline(false)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || isAbortError(cause)) return
        const fallbackRows = sort ? sort(fallback) : fallback
        setRows((current) => current.length ? current : fallbackRows)
        setError(toErrorMessage(cause))
        setOffline(shouldDegrade(cause))
      })
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null
          if (!controller.signal.aborted) setLoading(false)
        }
      })

    return () => controller.abort()
    // `sort` est recrée à chaque rendu par l'appelant : on l'exclut
    // deliberement, sinon la liste se rechargerait sans fin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, nonce, paginated, page, setPage])

  /** Remplace la ligne `id` dans l'état local, ou l'ajoute en fin de liste. */
  const applyUpsert = useCallback((row: TRow) => {
    setRows((current) => {
      const index = current.findIndex((item) => item.id === row.id)
      const next = index === -1 ? [...current, row] : current.map((item) => (item.id === row.id ? row : item))
      return sort ? sort(next) : next
    })
  }, [sort])

  const write = useCallback(
    async <T,>(run: () => Promise<T>, apply: (result: T) => void): Promise<T | null> => {
      setSaving(true)
      try {
        const result = await run()
        // Une lecture déjà partie peut contenir un état antérieur à cette écriture.
        if (paginated || abortRef.current) reload()
        apply(result)
        invalidateReferentials([path])
        setError(null)
        setOffline(false)
        return result
      } catch (cause) {
        if (isAbortError(cause)) return null
        if (shouldDegrade(cause) && !(cause instanceof ApiError && cause.status === 404)) setOffline(true)
        setError(toErrorMessage(cause))
        return null
      } finally {
        setSaving(false)
      }
    },
    [paginated, path, reload],
  )

  const create = useCallback(
    (payload: unknown) => write(() => api.post<TRow>(path, payload), (row) => {
      if (paginated) setPage(1)
      applyUpsert(row)
    }),
    [path, write, paginated, setPage, applyUpsert],
  )

  const update = useCallback(
    (id: number, payload: unknown) => write(() => api.put<TRow>(`${path}/${id}`, payload), applyUpsert),
    [path, write, applyUpsert],
  )

  const remove = useCallback(
    async (id: number) => {
      const removed = await write(async () => {
        await api.delete(`${path}/${id}`)
        return true
      }, () => setRows((current) => current.filter((item) => item.id !== id)))
      return removed === true
    },
    [path, write],
  )

  return {
    rows, loading, saving, error, offline, reload, create, update, remove,
    pagination: paginated ? { page, hasNext, setPage } : undefined,
  }
}
