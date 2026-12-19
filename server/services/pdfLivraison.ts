import {
  generateCommercialPdf,
  type CommercialPdfLine,
} from './pdfCommercial.js'
import { DEFAULT_DOCUMENTS_PDF_SETTINGS, type DocumentsPdfSettings } from '../../src/schemas/parametres.js'

export type LivraisonForPdf = {
  id: number
  numero: string
  dateExpedition: string
  dateLivraisonPrevue: string
  auteur: string | null
  statut: 'en transit' | string
  tracking: string | null
  clientSnapshot: {
    numeroClient: string | null
    nom: string
    prenom: string
    adresse: string
    codePostal: string
    ville: string
    email?: string | null
    telephone?: string | null
    siret?: string | null
    reference?: string | null
  } | null
  adresseLivraisonSnapshot: string | null
  lignes: Array<{
    ligne: number
    reference: string
    designation: string
    quantite: number
    prixUnitaire: number
    tauxTva: number | null
    montantHT: number
    montantTTC: number | null
  }>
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

export function formatLivraisonMoney(value: number): string {
  return `${value.toFixed(2).replace('.', ',')} €`
}

function formatLivraisonDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`
  return new Date(value).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })
}

function formatLivraisonTime(value: string): string | null {
  if (!/T\d{2}:\d{2}/.test(value)) return null
  return new Date(value).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })
}

export async function generateLivraisonPdf(
  livraison: LivraisonForPdf,
  settings: DocumentsPdfSettings = DEFAULT_DOCUMENTS_PDF_SETTINGS,
): Promise<Buffer> {
  const taxesFigees = livraison.totalTVA != null && livraison.totalTTC != null

  const lines: CommercialPdfLine[] = livraison.lignes.map((line) => {
    const montantHT = line.montantHT
    const tauxTva = line.tauxTva
    const montantTVA = taxesFigees && tauxTva != null ? Math.round(montantHT * 100 * (tauxTva / 100)) / 100 : null
    const montantTTC = taxesFigees ? line.montantTTC : montantTVA != null ? montantHT + montantTVA : null
    return {
      quantite: line.quantite,
      reference: line.reference,
      designation: line.designation,
      prixNetHT: line.prixUnitaire,
      montantHT: montantHT,
      tauxTva: tauxTva ?? null,
      montantTVA: montantTVA,
      montantTTC: montantTTC,
      prixBrutHT: null,
      remise: null,
      codeTva: null,
      emplacement: null,
      note: null,
    }
  })

  return generateCommercialPdf({
    title: 'BON DE LIVRAISON',
    numero: livraison.numero,
    date: livraison.dateExpedition,
    heure: formatLivraisonTime(livraison.dateExpedition),
    auteur: livraison.auteur ?? null,
    company: {
      nom: settings.nomEmetteur ?? 'OpenStrass',
      activite: settings.activite,
      lines: settings.coordonnees ? settings.coordonnees.split('\n') : [],
    },
    client: {
      numero: livraison.clientSnapshot?.numeroClient ?? null,
      lines: livraison.clientSnapshot
        ? [
          [livraison.clientSnapshot.nom, livraison.clientSnapshot.prenom].filter(Boolean).join(' '),
          livraison.clientSnapshot.adresse,
          [livraison.clientSnapshot.codePostal, livraison.clientSnapshot.ville].filter(Boolean).join(' '),
          ...(livraison.clientSnapshot.email ? [livraison.clientSnapshot.email] : []),
          ...(livraison.clientSnapshot.telephone ? [livraison.clientSnapshot.telephone] : []),
          ...(livraison.clientSnapshot.siret ? [`SIRET : ${livraison.clientSnapshot.siret}`] : []),
        ]
        : ['Client non trouvé'],
    },
    lines,
    totals: {
      totalHT: livraison.totalHT,
      totalTVA: livraison.totalTVA,
      totalTTC: livraison.totalTTC,
    },
    footerLines: [
      `Bon de livraison n° ${livraison.numero}`,
      ...(livraison.reference ? [`Référence : ${livraison.reference}`] : []),
      ...(livraison.vehicule ? [`Véhicule : ${livraison.vehicule}`] : []),
      `Date limite : ${livraison.dateLivraisonPrevue ? formatLivraisonDate(livraison.dateLivraisonPrevue) : 'À définir'}`,
    ],
  }, settings)
}