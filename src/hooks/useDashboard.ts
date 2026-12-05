import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { api, isAbortError, toErrorMessage } from '../services/api'
import type { Activity, ApiDashboard, ApiMode, DashboardData, LowStockItem } from '../types'

const INITIAL_DASHBOARD: DashboardData = {
  stockValue: 0,
  references: 0,
  lowStock: 0,
  pendingOrders: 0,
  lowStockItems: [],
  activity: [],
}

const REFRESH_INTERVAL_MS = 60_000

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

const isVisible = () => document.visibilityState === 'visible'

/** Normalise les deux formes de payload acceptees par l'API historique. */
function mapDashboardPayload(data: ApiDashboard): DashboardData {
  const lowStockItems: LowStockItem[] = data.lowStockItems ?? data.stockItems?.map((item) => ({
    reference: item.ref,
    label: item.name,
    quantity: item.stock,
    minimum: item.minimum,
    location: item.location,
  })) ?? []

  const activity: Activity[] = data.activity ?? data.activities ?? []

  return {
    stockValue: data.stockValue ?? INITIAL_DASHBOARD.stockValue,
    references: data.references ?? INITIAL_DASHBOARD.references,
    lowStock: data.lowStock ?? INITIAL_DASHBOARD.lowStock,
    pendingOrders: data.pendingOrders ?? INITIAL_DASHBOARD.pendingOrders,
    lowStockItems,
    activity,
  }
}

type UseDashboardResult = {
  dashboard: DashboardData
  apiMode: ApiMode
  error: string | null
  lastUpdated: Date | null
  refresh: () => void
}

/**
 * Charge le dashboard et le rafraichit periodiquement.
 * La requête est annulée au démontage ou à chaque refresh concurrent.
 */
export function useDashboard(authenticated: boolean): UseDashboardResult {
  const visible = useSyncExternalStore(subscribeVisibility, isVisible)
  const active = authenticated && visible
  const [dashboard, setDashboard] = useState<DashboardData>(INITIAL_DASHBOARD)
  const [apiMode, setApiMode] = useState<ApiMode>('loading')
  const [error, setError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [nonce, setNonce] = useState(0)
  const refresh = useCallback(() => {
    if (!active) return
    setApiMode('loading')
    setNonce((value) => value + 1)
  }, [active])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()

    api
      .get<ApiDashboard>('/dashboard', { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setDashboard(mapDashboardPayload(data))
        setApiMode('connected')
        setError(null)
        setLastUpdated(new Date())
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || isAbortError(cause)) return
        setDashboard(INITIAL_DASHBOARD)
        setApiMode('error')
        setError(toErrorMessage(cause))
      })

    return () => controller.abort()
  }, [active, nonce])

  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [active, refresh])

  return { dashboard, apiMode, error, lastUpdated, refresh }
}
