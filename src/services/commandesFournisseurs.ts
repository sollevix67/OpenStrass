import { z } from 'zod'
import { api } from './api'
import type { ApiCommandeFournisseur } from './contracts'

const id = z.number().int().positive()
const operationSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('commande'), cle: z.uuid(), fournisseurId: id,
    modeLivraison: z.enum(['retrait', 'livraison', 'express', 'franchise']),
    articles: z.array(z.object({ besoinId: id, quantite: id, prixUnitaire: z.number().nonnegative() })).min(1),
  }),
  z.object({
    type: z.literal('reception'), cle: z.uuid(), commandeId: id,
    articles: z.array(z.object({ ligne: id, quantite: id })).min(1),
  }),
])

export type OperationFournisseur = z.infer<typeof operationSchema>

export { cleOperation, confirmationIncertaine } from './rejeuOperation'

export async function transmettreOperation(operation: OperationFournisseur): Promise<string> {
  if (operation.type === 'commande') {
    const { id: commandeId } = await api.post<ApiCommandeFournisseur>('/commandes-fournisseurs', {
      cleCommande: operation.cle, fournisseurId: operation.fournisseurId,
      modeLivraison: operation.modeLivraison, articles: operation.articles,
    })
    return `Commande fournisseur n° ${commandeId} enregistrée.`
  }
  const { receptionId } = await api.post<{ receptionId: number }>(`/commandes-fournisseurs/${operation.commandeId}/receptions`, {
    cleOperation: operation.cle, articles: operation.articles,
  })
  return `Réception n° ${receptionId} enregistrée pour la commande n° ${operation.commandeId}.`
}

/** Seules les opérations envoyées en attente de confirmation survivent au rechargement de l’onglet. */
export function lireOperationsEnCours(utilisateurId: number): OperationFournisseur[] {
  const operations: OperationFournisseur[] = []
  try {
    const prefix = `openstrass-achats-en-cours-${utilisateurId}-`
    for (const key of Object.keys(sessionStorage).filter((name) => name.startsWith(prefix))) {
      const stored = sessionStorage.getItem(key)
      if (stored) {
        const result = operationSchema.safeParse(JSON.parse(stored))
        if (result.success && key === prefix + result.data.cle) operations.push(result.data)
      }
    }
  } catch {
    // Le stockage de l’onglet peut être désactivé.
  }
  return operations
}

export function memoriserOperation(utilisateurId: number, operation: OperationFournisseur, garder: boolean) {
  try {
    const key = `openstrass-achats-en-cours-${utilisateurId}-${operation.cle}`
    if (garder) sessionStorage.setItem(key, JSON.stringify(operation))
    else sessionStorage.removeItem(key)
  } catch {
    // Si le stockage est désactivé, le dialogue conserve la clé en mémoire.
  }
}
