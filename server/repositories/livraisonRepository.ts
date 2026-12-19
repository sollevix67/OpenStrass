/**
 * Repository des livraisons.
 *
 * Une livraison a des lignes via `livraisonLines` et suit un cycle de statuts.
 * Les lectures passent par `SimpleRepository`, les ecritures sont explicites
 * pour conserver le typage.
 */

import { asc, eq } from 'drizzle-orm'
import type { MySql2Database } from 'drizzle-orm/mysql2'
import * as schema from '../db/schema.js'
import { toDateString, toIsoString } from './mapping.js'
import { toRepositoryError } from './simpleRepositories.js'
import { generateDocumentNumber } from '../services/documentNumbers.js'

type Tables = typeof schema

export type LivraisonRow = {
  id: number
  numero: string
  commandeId: number
  transporteur: string
  dateExpedition: string
  dateLivraisonPrevue: string
  adresseLivraison: string
  statut: schema.DeliveryStatus
  tracking: string | null
  auteurId: number | null
  dateEmission: string | null
  clientSnapshot: unknown | null
  adresseLivraisonSnapshot: string | null
  createdAt: string
  updatedAt: string
  totalHT: number
  totalTVA: number | null
  totalTTC: number | null
  modeLivraison?: string | null
  reference?: string | null
  vehicule?: string | null
  observations?: string | null
  validite?: string | null
  conditionsRetour?: string | null
}

export type LivraisonInput = Omit<LivraisonRow, 'id' | 'numero' | 'createdAt' | 'updatedAt' | 'dateEmission' | 'clientSnapshot' | 'adresseLivraisonSnapshot'>

export type LivraisonLineRow = {
  livraisonId: number
  ligne: number
  reference: string
  designation: string
  quantite: number
  prixUnitaire: number
  tauxTva: number | null
  commandeLigne: number | null
}

export type LivraisonLineInput = Omit<LivraisonLineRow, 'livraisonId' | 'commandeLigne'> & { commandeLigne?: number | null }

function mapLivraison(raw: Record<string, unknown>, lines: LivraisonLineRow[] = []): LivraisonRow {
  let totalHT = 0
  let totalTVA = 0
  for (const line of lines) {
    const montantHT = line.quantite * line.prixUnitaire
    totalHT += montantHT
    if (line.tauxTva != null) {
      totalTVA += Math.round(montantHT * 100 * (line.tauxTva / 100)) / 100
    }
  }
  const totalTTC = totalHT + totalTVA

  return {
    id: Number(raw.id),
    numero: String(raw.numero ?? ''),
    commandeId: Number(raw.commande_id ?? 0),
    transporteur: String(raw.transporteur ?? ''),
    dateExpedition: toDateString(raw.date_expedition as string | null),
        dateLivraisonPrevue: toDateString(raw.date_livraison_prevue as string | null),
    adresseLivraison: String(raw.adresse_livraison ?? ''),
    statut: (raw.statut as schema.DeliveryStatus) ?? 'en attente',
    tracking: raw.tracking === null || raw.tracking === undefined ? null : String(raw.tracking),
    auteurId: raw.auteur_id === null || raw.auteur_id === undefined ? null : Number(raw.auteur_id),
    dateEmission: raw.date_emission ? toIsoString(raw.date_emission as Date | null) : null,
    clientSnapshot: raw.client_snapshot ?? null,
    adresseLivraisonSnapshot: raw.adresse_livraison_snapshot ? String(raw.adresse_livraison_snapshot) : null,
    createdAt: toIsoString(raw.created_at as Date | null),
    updatedAt: toIsoString(raw.updated_at as Date | null),
    totalHT,
    totalTVA,
    totalTTC,
    modeLivraison: raw.mode_livraison ? String(raw.mode_livraison) : null,
    reference: raw.reference ? String(raw.reference) : null,
    vehicule: raw.vehicule ? String(raw.vehicule) : null,
    observations: raw.observations ? String(raw.observations) : null,
    validite: raw.validite ? String(raw.validite) : null,
    conditionsRetour: raw.conditions_retour ? String(raw.conditions_retour) : null,
  }
}

function mapLivraisonLine(raw: Record<string, unknown>): LivraisonLineRow {
  return {
    livraisonId: Number(raw.livraison_id),
    ligne: Number(raw.ligne ?? 1),
    reference: String(raw.reference ?? ''),
    designation: String(raw.designation ?? ''),
    quantite: Number(raw.quantite),
    prixUnitaire: Number(raw.prix_unitaire ?? 0),
    tauxTva: raw.taux_tva === null || raw.taux_tva === undefined ? null : Number(raw.taux_tva),
    commandeLigne: raw.commande_ligne === null || raw.commande_ligne === undefined ? null : Number(raw.commande_ligne),
  }
}

export class LivraisonRepository {
  constructor(private readonly db: MySql2Database<Tables>) {}

  list(): Promise<LivraisonRow[]> {
    return this.db.select().from(schema.livraisons).then(rows =>
      rows.map((row) => mapLivraison(row as unknown as Record<string, unknown>))
    )
  }

  async listOrdered(): Promise<LivraisonRow[]> {
    const rows = await this.db
      .select()
      .from(schema.livraisons)
      .orderBy(asc(schema.livraisons.date_expedition), asc(schema.livraisons.id))
    return rows.map((row) => mapLivraison(row as unknown as Record<string, unknown>))
  }

  async findById(id: number): Promise<LivraisonRow | null> {
    const rows = await this.db
      .select()
      .from(schema.livraisons)
      .where(eq(schema.livraisons.id, id))
    if (rows.length === 0) return null
    return mapLivraison(rows[0] as unknown as Record<string, unknown>)
  }

  async listByCommande(commandeId: number): Promise<LivraisonRow[]> {
    const rows = await this.db
      .select()
      .from(schema.livraisons)
      .where(eq(schema.livraisons.commande_id, commandeId))
      .orderBy(asc(schema.livraisons.date_expedition))
    return rows.map((row) => mapLivraison(row as unknown as Record<string, unknown>))
  }

  async create(input: LivraisonInput): Promise<LivraisonRow> {
        const numero = generateDocumentNumber('D', toDateString(new Date()))
      const livraisonId = await this.db.transaction(async (tx) => {
        const [result] = await tx.insert(schema.livraisons)
          .values({
            numero,
            commande_id: input.commandeId,
            transporteur: input.transporteur,
            date_expedition: toDateString(input.dateExpedition),
            date_livraison_prevue: toDateString(input.dateLivraisonPrevue),
            adresse_livraison: input.adresseLivraison,
            statut: input.statut,
            tracking: input.tracking ?? null,
            })
        return result.insertId as number
      })
      const livraison = await this.findById(livraisonId)
      if (!livraison) throw new Error('Failed to create livraison')
      return livraison
    }

  async update(id: number, input: Partial<LivraisonInput>): Promise<LivraisonRow | null> {
    try {
        const result = await this.db
        .update(schema.livraisons)
        .set({
          ...(input.commandeId !== undefined && { commande_id: input.commandeId }),
          ...(input.transporteur !== undefined && { transporteur: input.transporteur }),
            ...(input.dateExpedition !== undefined && { date_expedition: toDateString(input.dateExpedition) }),
            ...(input.dateLivraisonPrevue !== undefined && { date_livraison_prevue: toDateString(input.dateLivraisonPrevue) }),
          ...(input.adresseLivraison !== undefined && { adresse_livraison: input.adresseLivraison }),
          ...(input.statut !== undefined && { statut: input.statut }),
          ...(input.tracking !== undefined && { tracking: input.tracking }),
        })
        .where(eq(schema.livraisons.id, id))
        return result ? this.findById(id) : null
    } catch (error) {
      throw toRepositoryError(error)
    }
  }

  async remove(id: number): Promise<void> {
      await this.db.transaction(async (tx) => {
        await tx.delete(schema.livraisonLines).where(eq(schema.livraisonLines.livraison_id, id))
        await tx.delete(schema.livraisons).where(eq(schema.livraisons.id, id))
      })
  }

  async listLines(livraisonId: number): Promise<LivraisonLineRow[]> {
    const rows = await this.db
      .select()
      .from(schema.livraisonLines)
        .where(eq(schema.livraisonLines.livraison_id, livraisonId))
      .orderBy(asc(schema.livraisonLines.ligne))
    return rows.map((row) => mapLivraisonLine(row as unknown as Record<string, unknown>))
  }

  async addLine(line: LivraisonLineInput, livraisonId: number, ligne: number): Promise<void> {
    await this.db.insert(schema.livraisonLines).values({
        livraison_id: livraisonId,
          ligne,
          reference: line.reference,
          designation: line.designation,
          quantite: line.quantite,
          prix_unitaire: String(line.prixUnitaire),
          taux_tva: line.tauxTva != null ? String(line.tauxTva) : null,
        commande_ligne: line.commandeLigne ?? null,
        })
  }

    async findByIdWithLines(id: number): Promise<{ livraison: LivraisonRow; lines: LivraisonLineRow[] } | null> {
        const rawRows = await this.db
          .select()
          .from(schema.livraisons)
          .where(eq(schema.livraisons.id, id))
        if (rawRows.length === 0) return null
        const lines = await this.listLines(id)
        return {
          livraison: mapLivraison(rawRows[0] as unknown as Record<string, unknown>, lines),
          lines,
    }
      }
}
