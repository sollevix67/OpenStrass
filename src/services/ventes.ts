import { z } from 'zod'
import { cartLineSchema, venteBase } from '../schemas'

const venteEnCoursSchema = venteBase.extend({
  cleOperation: z.uuid(),
  sessionId: z.number().int().positive(),
  caissier: z.string(),
  monnaie: z.number().nonnegative(),
  articles: z.array(cartLineSchema.extend({ tauxTva: z.number().min(0).max(100) })).min(1).max(200),
})

export type VenteEnCours = z.output<typeof venteEnCoursSchema>

const storageKey = (userId: number) => `openstrass-vente-en-cours-${userId}`

export function lireVenteEnCours(userId: number): VenteEnCours | null {
  try {
    const stored = sessionStorage.getItem(storageKey(userId))
    return stored ? venteEnCoursSchema.parse(JSON.parse(stored)) : null
  } catch {
    return null
  }
}

export function memoriserVenteEnCours(userId: number, vente: VenteEnCours | null): void {
  try {
    if (vente) sessionStorage.setItem(storageKey(userId), JSON.stringify(vente))
    else sessionStorage.removeItem(storageKey(userId))
  } catch {
    // Si le stockage est indisponible, le dialogue conserve la vente en mémoire.
  }
}
