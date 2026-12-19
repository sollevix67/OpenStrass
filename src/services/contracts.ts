/**
 * Contrats de reponse de l'API partages par les hooks et les vues.
 *
 * Isoles du client HTTP : `api.ts` ne connait que le transport, ces types
 * decrivent la forme des payloads. Toute evolution de l'API se voit ici.
 */

import type { UserRole } from '../types/index.js'
import type { ApiLimits, LoginLimits, CaisseSettings, DatabaseSettings, HttpsSettings, DocumentsPdfSettings } from '../schemas/parametres.js'

export type ApiParametres = {
  api: ApiLimits
  login: LoginLimits
  caisse: CaisseSettings
  documentsPdf: DocumentsPdfSettings
  database: Omit<DatabaseSettings, 'password'> & { passwordConfigured: boolean; restartRequired: boolean }
  turnstile: { enabled: boolean; siteKey: string; hostnames: string[]; secretConfigured: boolean }
  https: Omit<HttpsSettings, 'certificatePem' | 'privateKeyPem'> & {
    active: boolean; restartRequired: boolean; privateKeyConfigured: boolean
    certificate: { subject: string; issuer: string; validFrom: string; validTo: string; fingerprint: string } | null
  }
  updatedAt: string | null
}

/** Reponse de `POST /api/auth/login`. */
export type LoginResponse = {
  token: string
  /**
   * Jeton CSRF, a renvoyer dans `X-CSRF-Token` sur chaque ecriture.
   * Egalement pose dans un cookie lisible par le JavaScript.
   */
  csrfToken: string
  user: {
    id: number
    email: string
    role: UserRole
    nom: string
    prenom: string
  }
}

/** Reponse de `GET /api/auth/me`. */
export type MeResponse = {
  user: LoginResponse['user']
  /** Jeton CSRF renouvelé à chaque vérification de session. */
  csrfToken: string
}

/** Ligne de document telle que renvoyee par l'API (receptions, ventes, ...). */
export type ApiLine = {
  ligne: number
  reference: string
  designation: string
  quantite: number
  prixUnitaire: number
  montant: number
  tauxTva?: number | null
}

/** Client renvoye par `GET /api/clients`. */
export type ApiClient = {
  siret: string | null
  secteurId?: number | null
  id: number
  nom: string
  prenom: string
  telephone: string
  email: string
  adresse: string
  ville: string
  codePostal: string
  type: 'particulier' | 'professionnel'
  numeroClient: string
  createdAt: string
  updatedAt: string
}

/** Vehicule renvoye par `GET /api/vehicules`. */
export type ApiVehicule = {
  id: number
  immatriculation: string
  marque: string
  modele: string
  annee: number
  type: 'voiture' | 'camionnette' | 'camion' | 'autre'
  kilometrage: number
  proprietaire: string
  statut: 'disponible' | 'en service' | 'en maintenance'
  createdAt: string
  updatedAt: string
}

/** Fournisseur renvoye par `GET /api/fournisseurs`. */
export type ApiFournisseur = {
  id: number
  nom: string
  code: string | null
  siret: string | null
  email: string | null
  telephone: string | null
  adresse: string | null
  ville: string | null
  codePostal: string | null
  delaiLivraison: number
  modeLivraison: 'retrait' | 'livraison' | 'express' | 'franchise'
  actif: boolean
  createdAt: string
  updatedAt: string
}

/** Utilisateur renvoye par `GET /api/utilisateurs` (jamais de hash). */
export type ApiUtilisateur = {
  id: number
  nom: string
  prenom: string
  email: string
  telephone: string | null
  role: UserRole
  actif: boolean
  createdAt: string
  updatedAt: string
}

/** Reception renvoyee par `GET /api/receptions`. */
export type ApiReception = {
  id: number
  commandeFournisseurId?: number | null
  fournisseur: string
  dateReception: string
  notes: string | null
  articles: (ApiLine & { ligneCommandeFournisseur?: number | null; quantiteAttribuee?: number | null })[]
  totalHT: number
  createdAt: string
  updatedAt: string
}

/** Vente renvoyee par `GET /api/ventes`. */
export type ApiVente = {
  id: number
  clientId: number | null
  /** Session de caisse ayant enregistre la vente. `null` sur l'historique anterieur. */
  sessionId: number | null
  dateVente: string
  caissier: string
  articles: ApiLine[]
  totalHT: number
  totalTVA?: number | null
  totalTTC?: number | null
  fingerprintVersion?: number
  montantPaye: number
  monnaie: number
  modePaiement: 'espèces' | 'carte' | 'chèque'
  createdAt: string
}

/**
 * Ligne de comptage d'une session cloturee.
 *
 * `denomination` est un montant en euros : `10.00` represente un billet de
 * 10 EUR, pas un indice de coupure.
 */
export type ApiCashCountLine = {
  denomination: number
  quantite: number
  sousTotal: number
}

/** Session de caisse renvoyee par `GET /api/caisse`. */
export type ApiCashSession = {
  id: number
  caissier: string
  utilisateurId: number
  statut: 'ouverte' | 'clôturée'
  /** Fond remis au caissier a l'ouverture. */
  fondsCaisse: number
  /** Somme des ventes en especes de la session (encaissements moins monnaie). */
  totalEspeces: number
  /** `fondsCaisse + totalEspeces`. `null` tant que la session est ouverte. */
  totalTheorique: number | null
  /** Total compte au comptage final. `null` tant que la session est ouverte. */
  totalReel: number | null
  /** `totalReel - totalTheorique`. Positif = excédent. `null` si ouverte. */
  ecart: number | null
  openedAt: string
  closedAt: string | null
  notes: string | null
  nombreVentes: number
  /** Vide tant que la session est ouverte. */
  comptage: ApiCashCountLine[]
  createdAt: string
  updatedAt: string
}

/** Mouvement de caisse renvoye par `GET /api/caisse/:id/mouvements`. */
export type ApiCashMovement = {
  id: number
  sessionId: number
  type: 'ouverture' | 'encaissement' | 'rendu' | 'clôture' | 'ajustement'
  /** Montant signe : positif = entree de liquide, negatif = sortie. */
  montant: number
  venteId: number | null
  libelle: string
  createdAt: string
}

/** Commande renvoyee par `GET /api/commandes`. */
export type ApiCommande = {
  id: number
  numero?: string | null
  clientId: number
  dateCommande: string
  articles: ApiLine[]
  statut: 'en attente' | 'validée' | 'expédiée' | 'livrée' | 'annulée'
  dateLivraisonPrevue: string | null
  createdAt: string
  updatedAt: string
}

/** Coordonnées figées à la création ou à la modification explicite du client du devis. */
export type ApiDevisClientSnapshot = {
  nom: string
  prenom: string
  email: string
  telephone: string
  adresse: string
  ville: string
  codePostal: string
  numeroClient: string
  siret: string | null
  typeClient?: ApiClient['type']
}

export type ApiDevisLine = {
  ligne: number
  reference: string
  designation: string
  quantite: number
  prixUnitaire: number
  tauxTva: number
  montant: number
  montantTVA: number
  montantTTC: number
}

export type ApiDevis = {
  id: number
  numero: string
  clientId: number
  clientSnapshot: ApiDevisClientSnapshot
  dateDevis: string
  dateValidite: string | null
  notes: string | null
  statut: 'brouillon' | 'envoyé' | 'converti' | 'annulé'
  version: number
  commandeId: number | null
  articles: ApiDevisLine[]
  totalHT: number
  totalTVA: number
  totalTTC: number
  createdAt: string
  updatedAt: string
}

export type DevisInput = {
  clientId: number
  dateDevis: string
  dateValidite?: string | null
  notes?: string | null
  articles: Array<{ reference: string; quantite: number; prixUnitaire: number }>
}

export type DevisUpdateInput = DevisInput & {
  version: number
  statut?: Exclude<ApiDevis['statut'], 'converti'>
}

export type ApiArticleACommander = {
  id: number
  commandeId: number
  commandeNumero: string | null
  clientId: number
  reference: string
  designation: string
  quantite: number
  fournisseurId: number | null
  modeLivraison: ApiFournisseur['modeLivraison']
}

export type ApiCommandeFournisseur = {
  id: number
  fournisseurId: number
  fournisseur: string
  modeLivraison: ApiFournisseur['modeLivraison']
  statut: 'brouillon' | 'envoyée' | 'partielle' | 'reçue' | 'annulée'
  reliquatInconnu: boolean
  dateCommande: string
  articles: {
    ligne: number
    besoinId: number | null
    commandeClientId: number | null
    commandeClientNumero: string | null
    reference: string
    designation: string
    quantite: number
    quantiteRecue: number
    quantiteAttribuee: number
    prixUnitaire: number
  }[]
}

export type ApiHoraireFournisseur = {
  fournisseurId: number
  heureBlocage: string | null
  dureeBlocageMinutes: number | null
  bloque: boolean
}

export type ApiDevisConversion = {
  devis: ApiDevis
  commande: ApiCommande & { numero: string | null }
  articlesACommander: ApiArticleACommander[]
}

/** Livraison renvoyee par `GET /api/livraisons`. */
export type ApiLivraison = {
  id: number
  numero: string
  commandeId: number
  transporteur: string
  dateExpedition: string
  dateLivraisonPrevue: string
  adresseLivraison: string
  statut: 'en transit' | 'livrée' | 'en attente'
  tracking: string | null
  auteurId: number | null
  dateEmission: string | null
  clientSnapshot: unknown | null
  adresseLivraisonSnapshot: string | null
  createdAt: string
  updatedAt: string
}

/** Ligne de livraison renvoyee par `GET /api/livraisons/:id/lignes`. */
export type ApiLivraisonLigne = {
  livraisonId: number
  ligne: number
  reference: string
  designation: string
  quantite: number
  prixUnitaire: number
  tauxTva: number | null
  commandeLigne: number | null
}

/** Article renvoye par `GET /api/articles`. */
export type ApiArticle = {
  id: number
  reference: string
  designation: string
  category: string
  prixUnitaireHT: number
  tvaId: number
  ean13: string | null
  emplacement: string | null
  description: string | null
  delaiDisponibilite: number
  forcerSurCommande: boolean
  prixUnitaireTTC: number
  createdAt: string
  updatedAt: string
}

/** Emplacement et stock cumule de ses descendants (`GET /api/emplacements`). */
export type ApiStockEmplacement = {
  id: number
  niveau: 'allee' | 'etagere' | 'place'
  parentId: number | null
  code: string
  libelle: string | null
  capacite: number
  actif: boolean
  chemin: string
  quantite: number
  nombreReferences: number
}

/** Répartition d'un article (`GET /api/articles/:reference/emplacements`). */
export type ApiArticleEmplacements = {
  reference: string
  quantiteTotale: number
  quantiteNonAffectee: number
  emplacements: Array<{
    emplacementId: number
    chemin: string
    quantite: number
  }>
}

/** Corps de `POST /api/articles/:reference/transfert`. `null` désigne le stock non affecté. */
export type StockTransfertInput = {
  source_emplacement_id: number | null
  emplacement_id: number | null
  quantite: number
  motif?: string | null
}

export type InventaireLigne = {
  emplacementId: number | null
  chemin: string
  quantiteAvant: number
}

export type ApiInventairePreparation = {
  reference: string
  designation: string
  version: string
  quantiteTotale: number
  incoherent: boolean
  lignes: InventaireLigne[]
}

export type ApiInventaire = {
  id: number
  reference: string
  designation: string
  utilisateurId: number
  auteur: string
  motif: string
  quantiteAvant: number
  quantiteComptee: number
  lignes: Array<InventaireLigne & { quantiteComptee: number }>
  createdAt: string
}

/** Retour renvoye par `GET /api/retours`. */
export type ApiRetour = {
  id: number
  venteId: number | null
  clientId: number
  dateRetour: string
  motif: string
  articles: ApiLine[]
  montantRembourse: number
  createdAt: string
}
