/**
 * Routes REST des 8 metiers du schema v2.
 *
 * Toute la surface metier est derriere `requireAuth` : meme la lecture exige
 * un jeton valide. Les droits sont affines par metier :
 * - lecture        : tout utilisateur authentifie
 * - écriture dépôt : admin, magasinier
 * - caisse         : admin, caissier
 * - administration : admin seul
 *
 * `admin` passe partout : c'est le role de supervision du depot, pas un role
 * metier parmi d'autres.
 */

import { createHash } from 'node:crypto'
import { Router, type Request } from 'express'
import { desc, eq, lt, sql } from 'drizzle-orm'
import { venteTotals, ventePayment, type TaxedLine } from '../../src/utils/venteTotals.js'
import { requireAuth, requireRole, hashPassword, validatePasswordStrength, AuthError, type AuthenticatedRequest } from './auth.js'
import { crudRoutes, handler, parseBody, requireDb, requireId, type CrudRepository } from './crud.js'
import { requireCsrf } from './csrf.js'
import { documentRoutes, type LinePayload } from './documentRoutes.js'
import { fingerprintVente, GENESIS_HASH } from './compliance.js'
import * as schema from '../db/schema.js'
import { getSettings } from '../services/settingsStore.js'
import {
  caisseClotureSchema,
  caisseOuvertureSchema,
  clientBodySchema,
  clientPatchSchema,
  fournisseurBodySchema,
  fournisseurPatchSchema,
  commandeBodySchema,
  commandeHeadPatchSchema,
  livraisonBodySchema,
  livraisonPatchSchema,
  receptionBodySchema,
  receptionHeadPatchSchema,
  retourBodySchema,
  retourHeadPatchSchema,
  utilisateurBodySchema,
  utilisateurPatchSchema,
  venteBodySchema,
  venteHeadPatchSchema,
  vehiculeBodySchema,
  vehiculePatchSchema,
  type ClientInput,
  type ClientPatch,
  type FournisseurInput,
  type FournisseurPatch,
  type LivraisonInput,
  type LivraisonPatch,
  type VehiculeInput,
  type VehiculePatch,
} from './schemas.js'
import { ClientRepository, FournisseurRepository, VehiculeRepository } from '../repositories/referentielRepositories.js'
import { createVenteRepository, readClientSnapshot } from '../repositories/documentRepositories.js'
import { generateVentePdf } from '../services/pdfInvoice.js'
import { generateLivraisonPdf } from '../services/pdfLivraison.js'
import { UtilisateurRepository } from '../repositories/utilisateurRepository.js'
import { LivraisonRepository } from '../repositories/livraisonRepository.js'
import { CashRegisterRepository } from '../repositories/cashRegisterRepository.js'
import { RepositoryError } from '../repositories/simpleRepositories.js'
import {
  createCommandeRepository,
  createReceptionRepository,
  createRetourRepository,
} from '../repositories/documentRepositories.js'
import type { UserRole } from '../db/schema.js'

/** Roles autorises a ecrire dans le depot. */
const DEPOT_WRITE: readonly UserRole[] = ['magasinier']
/** Roles autorises a encaisser. */
const CAISSE_WRITE: readonly UserRole[] = ['caissier']

/** Vrai si la requete vise le compte authentifie lui-meme. */
function isSelf(request: Request, id: number): boolean {
  return (request as Request & { user?: { id: number } }).user?.id === id
}

export function createApiRouter(): Router {
  const router = Router()

  // Toute la surface metier exige un jeton valide.
  router.use(requireAuth)

  // `SameSite=Lax` sur le cookie de session n'interdit pas les requetes
  // emanant du meme site. Le double-soumission CSRF ferme ce reste : toute
  // écriture doit aussi porter un `X-CSRF-Token` égal au cookie. Montre
  // apres `requireAuth` : inutile de verifier un jeton sur une requete qui va
  // de toute facon etre refusee.
  router.use(requireCsrf)

  // --- Clients ------------------------------------------------------------
  // `Router()` doit etre cree dans une variable puis monte : `router.use()`
  // renvoie le routeur PARENT, pas le sous-routeur. Passer sa valeur a
  // `crudRoutes` enregistrait les routes a la racine `/api`, d'ou un
  // « 400 Identifiant invalide » sur `GET /api/clients` (id vaut « clients »)
  // et des 404 sur `POST /api/clients`.
  const clientsRouter = Router()
  router.use('/clients', clientsRouter)

  // Recherche par numero de dossier, enregistree AVANT le CRUD : sinon
  // `GET /:id` avalerait le segment « numero ».
  clientsRouter.get(
    '/numero/:numero',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const found = await new ClientRepository(client).findByNumber(String(request.params.numero ?? ''))
      if (found === null) {
        response.status(404).json({ error: 'NOT_FOUND', message: 'Client introuvable.' })
        return
      }
      response.json(found)
    }),
  )

  crudRoutes<ClientInput, ClientPatch>({
    resource: 'Client',
    router: clientsRouter,
    factory: (client) =>
      new ClientRepository(client) as unknown as CrudRepository<ClientInput, ClientPatch>,
    createSchema: clientBodySchema,
    patchSchema: clientPatchSchema,
    // Le referentiel client est gere par le depot, pas par la caisse.
    rolesWrite: DEPOT_WRITE,
  })

  // --- Fournisseurs ------------------------------------------------------
  const fournisseursRouter = Router()
  router.use('/fournisseurs', fournisseursRouter)

  crudRoutes<FournisseurInput, FournisseurPatch>({
    resource: 'Fournisseur',
    router: fournisseursRouter,
    factory: (client) => new FournisseurRepository(client),
    createSchema: fournisseurBodySchema,
    patchSchema: fournisseurPatchSchema,
    rolesWrite: DEPOT_WRITE,
  })

  // --- Vehicules ---------------------------------------------------------
  const vehiculesRouter = Router()
  router.use('/vehicules', vehiculesRouter)
  crudRoutes<VehiculeInput, VehiculePatch>({
    resource: 'Vehicule',
    router: vehiculesRouter,
    factory: (client) =>
      new VehiculeRepository(client) as unknown as CrudRepository<VehiculeInput, VehiculePatch>,
    createSchema: vehiculeBodySchema,
    patchSchema: vehiculePatchSchema,
    rolesWrite: DEPOT_WRITE,
  })

  // --- Utilisateurs (administration) --------------------------------------
  // Ces routes sont ecrites explicitement plutot que via `crudRoutes` : le
  // mot de passe doit etre hashe, et un administrateur ne doit pas pouvoir se
  // supprimer, se desactiver ou se retirer ses propres droits. Enregistrement
  // de la fabrique plus bas, les ecritures ecrivaient deux fois la meme URL et
  // la premiere servie l'emportait : le garde-fou etait contourne.
  const utilisateursRouter = Router()
  router.use('/utilisateurs', utilisateursRouter)

  utilisateursRouter.get(
    '/',
    handler(async (_request, response) => {
      const client = requireDb(response)
      if (!client) return
      response.json(await new UtilisateurRepository(client).list())
    }),
  )

  utilisateursRouter.get(
    '/:id',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const id = requireId(request, response)
      if (id === null) return
      const found = await new UtilisateurRepository(client).findById(id)
      if (found === null) {
        response.status(404).json({ error: 'NOT_FOUND', message: 'Utilisateur introuvable.' })
        return
      }
      response.json(found)
    }),
  )

  /**
   * Le hash du mot de passe est traite ici : le schema fournit le mot de passe
   * en clair, le repository ne connait que le hash. Il ne figure jamais dans
   * la reponse — le type `UtilisateurRow` ne contient pas ce champ.
   */
  utilisateursRouter.post(
    '/',
    requireRole('admin'),
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const value = parseBody(utilisateurBodySchema, request.body)

      const weak = validatePasswordStrength(value.motDePasse)
      if (weak !== null) {
        response.status(422).json({ error: 'VALIDATION_ERROR', message: 'Donnees invalides.', details: { motDePasse: weak } })
        return
      }

      const created = await new UtilisateurRepository(client).create({
        nom: value.nom,
        prenom: value.prenom,
        email: value.email,
        telephone: value.telephone || null,
        role: value.role,
        actif: value.actif ?? true,
        passwordHash: hashPassword(value.motDePasse),
      })
      response.status(201).json(created)
    }),
  )

  utilisateursRouter.put(
    '/:id',
    requireRole('admin'),
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const id = requireId(request, response)
      if (id === null) return
      const value = parseBody(utilisateurPatchSchema, request.body)

      if (value.motDePasse !== undefined) {
        const weak = validatePasswordStrength(value.motDePasse)
        if (weak !== null) {
          response.status(422).json({ error: 'VALIDATION_ERROR', message: 'Donnees invalides.', details: { motDePasse: weak } })
          return
        }
      }

      const repository = new UtilisateurRepository(client)
      const current = await repository.findById(id)
      if (current === null) {
        response.status(404).json({ error: 'NOT_FOUND', message: 'Utilisateur introuvable.' })
        return
      }

      // Un administrateur ne doit pas pouvoir se retirer ses propres droits :
      // le depot resterait sans personne pour le gerer.
      if (isSelf(request, id) && (value.actif === false || (value.role !== undefined && value.role !== 'admin'))) {
        response.status(409).json({ error: 'SELF_LOCKOUT', message: 'Vous ne pouvez pas retirer vos propres droits.' })
        return
      }

      const updated = await repository.update(id, {
        ...(value.nom !== undefined && { nom: value.nom }),
        ...(value.prenom !== undefined && { prenom: value.prenom }),
        ...(value.email !== undefined && { email: value.email }),
        ...(value.telephone !== undefined && { telephone: value.telephone || null }),
        ...(value.role !== undefined && { role: value.role }),
        ...(value.actif !== undefined && { actif: value.actif }),
        ...(value.motDePasse !== undefined && { passwordHash: hashPassword(value.motDePasse) }),
      })
      if (updated === null) {
        response.status(404).json({ error: 'NOT_FOUND', message: 'Utilisateur introuvable.' })
        return
      }
      response.json(updated)
    }),
  )

  utilisateursRouter.delete(
    '/:id',
    requireRole('admin'),
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const id = requireId(request, response)
      if (id === null) return
      if (isSelf(request, id)) {
        response.status(409).json({ error: 'SELF_LOCKOUT', message: 'Vous ne pouvez pas supprimer votre propre compte.' })
        return
      }
      const deleted = await new UtilisateurRepository(client).remove(id)
      if (!deleted) {
        response.status(404).json({ error: 'NOT_FOUND', message: 'Utilisateur introuvable.' })
        return
      }
      response.status(204).end()
    }),
  )

  // --- Receptions --------------------------------------------------------
  documentRoutes({
    router,
    path: '/receptions',
    resource: 'Reception',
    repository: createReceptionRepository,
    rolesWrite: DEPOT_WRITE,
    createSchema: receptionBodySchema,
    headPatch: receptionHeadPatchSchema,
    toHead: (value) => ({
      fournisseur: value.fournisseur,
      date_reception: value.dateReception,
      notes: (value.notes as string | undefined) || null,
    }),
    toHeadPatch: (value) => ({
      ...(value.fournisseur !== undefined && { fournisseur: value.fournisseur }),
      ...(value.dateReception !== undefined && { date_reception: value.dateReception }),
      ...(value.notes !== undefined && { notes: value.notes || null }),
    }),
  })

  // --- Ventes ------------------------------------------------------------
  // Seule entête dont la création est conditionnée à un état externe : une
  // vente sans session de caisse ouverte ne serait pas imputable a un tiroir,
  // et son montant n'entrerait dans aucun comptage. Le controle est fait dans
  // `beforeCreate`, donc dans la meme transaction que l'insertion.
  //
  // `session_id` est pose par le repository a partir de la session trouvee,
  // et non transmis par le client : on n'accepte pas qu une vente se
  // rattache a la session d'un autre poste.
  documentRoutes({
    router,
    path: '/ventes',
    resource: 'Vente',
    repository: createVenteRepository,
    selection: (client) => client.select({ id: schema.ventes.id, clientId: schema.ventes.client_id, dateVente: schema.ventes.date_vente })
      .from(schema.ventes).orderBy(desc(schema.ventes.date_vente), desc(schema.ventes.id)),
    rolesWrite: CAISSE_WRITE,
    createSchema: venteBodySchema,
    headPatch: venteHeadPatchSchema,
    // NF525 : une vente enregistree est figee. La correction passe par un
    // avoir puis une nouvelle vente, jamais par une edition a posteriori.
    frozen: true,
    // Montants calculés une seule fois, après lecture des taux dans `before`.
    toHead: (value, request) => {
      const date = new Date(String(value.dateVente))
      const clientId = value.clientId ?? null
      const head = { client_id: clientId, date_vente: date, mode_paiement: value.modePaiement }
      if (!value.cleOperation) return head
      const user = (request as AuthenticatedRequest).user
      if (!user) throw new AuthError(401, 'UNAUTHENTICATED', 'Authentification requise.')
      const empreinte = createHash('sha256').update(JSON.stringify([
        user.id, value.sessionId ?? null, clientId, date.toISOString(), value.modePaiement,
        value.montantPaye, value.monnaie ?? null, value.articles,
      ])).digest('hex')
      return { ...head, cle_operation: value.cleOperation, empreinte_operation: empreinte }
    },
    toHeadPatch: (value) => ({
      ...(value.clientId !== undefined && { client_id: value.clientId }),
      ...(value.dateVente !== undefined && { date_vente: new Date(String(value.dateVente)) }),
      ...(value.caissier !== undefined && { caissier: value.caissier }),
      ...(value.modePaiement !== undefined && { mode_paiement: value.modePaiement }),
      ...(value.montantPaye !== undefined && { montant_paye: Number(value.montantPaye).toFixed(2) }),
      ...(value.monnaie !== undefined && { monnaie: Number(value.monnaie).toFixed(2) }),
    }),
    /**
     * Rattache la vente a la session de caisse du caissier authentifie et
     * journalise l'encaissement, dans la meme transaction que l'insertion.
     *
     * Une vente sans session ouverte est refusee en 409 : elle ne serait
     * imputable a aucun tiroir, et son montant n'entrerait dans aucun
     * comptage. Une session fermee presente aussi le meme risque, d'ou le
     * `FOR UPDATE` dans `findOpenForUpdate`.
     */
    createHooks: (value, request) => {
      const user = (request as AuthenticatedRequest).user
      if (!user) {
        throw new RepositoryError(401, 'UNAUTHENTICATED', 'Session expiree.')
      }
      // L'identite authentifiee est commune a l'enregistrement et a son
      // empreinte fiscale. Un nom transmis par le client est ignore.
      const caissier = `${user.prenom} ${user.nom}`.trim()

      // Resolue dans la transaction de creation : c'est elle qui doit ecrire
      // le mouvement d'encaissement, pas une transaction separee.
      let sessionId = 0
      let totals: ReturnType<typeof venteTotals>

      return {
        before: async (tx) => {
          const session = await new CashRegisterRepository(tx as never).findOpenForUpdate(tx, user.id)
          if (!session) {
            throw new RepositoryError(
              409,
              'CAISSE_FERMEE',
              'Aucune caisse ouverte. Ouvrez votre caisse avant d\'enregistrer une vente.',
            )
          }
          if (value.sessionId !== undefined && value.sessionId !== session.id) {
            throw new RepositoryError(409, 'CAISSE_MODIFIEE', 'La caisse a changé. Vérifiez le panier avant de valider la vente.')
          }
          sessionId = session.id
          // Figer le taux du catalogue dans la même transaction que la vente.
          const articles = value.articles
          const references = [...new Set(articles.map((line) => line.reference))]
          const [taxRows] = await tx.execute(sql`
            SELECT a.reference, t.taux FROM articles a JOIN tva t ON t.id = a.tva_id
            WHERE a.reference IN (${sql.join(references.map((reference) => sql`${reference}`), sql`, `)})
          `)
          const taxes = new Map((taxRows as unknown as Array<{ reference: string; taux: string }>).map((row) => [row.reference, Number(row.taux)]))
          for (const line of articles) {
            const rate = taxes.get(line.reference)
            if (rate === undefined) throw new RepositoryError(422, 'UNKNOWN_REFERENCE', `Article ou TVA introuvable : ${line.reference}.`)
            if (line.tauxTva !== undefined && line.tauxTva !== rate) {
              throw new RepositoryError(409, 'TVA_MODIFIEE', 'Le taux de TVA a changé. Actualisez le catalogue et recommencez la vente.')
            }
            line.tauxTva = rate
          }
          try {
            totals = venteTotals(articles as TaxedLine[])
            const payment = ventePayment(totals.totalTTC, String(value.modePaiement), Number(value.montantPaye), value.monnaie as number | undefined)
            value.montantPaye = payment.montantPaye
            value.monnaie = payment.monnaie
          } catch (error) {
            throw new RepositoryError(422, 'INVALID_PAYMENT', (error as Error).message)
          }
          return {
            session_id: sessionId, caissier, fingerprint_version: 2,
            client_snapshot: value.clientId == null ? null : await readClientSnapshot(tx, Number(value.clientId)),
            total_ht: totals.totalHT.toFixed(2), total_tva: totals.totalTVA.toFixed(2), total_ttc: totals.totalTTC.toFixed(2),
            montant_paye: Number(value.montantPaye).toFixed(2), monnaie: Number(value.monnaie).toFixed(2),
          }
        },
        after: async (tx, venteId) => {
          // Seules les ventes en especes touchent le tiroir. Une vente par
          // carte ou cheque ne modifie pas le solde de la caisse : la
          // journaliser fausserait le comptage.
          if (value.modePaiement === 'espèces') {
            await new CashRegisterRepository(tx as never).recordVente(
              tx,
              { id: sessionId },
              {
                id: venteId,
                montantPaye: Number(value.montantPaye),
                monnaie: Number(value.monnaie ?? 0),
                totalTTC: totals.totalTTC,
              },
            )
          }

          // NF525 : la vente est scellee par l'empreinte de la precedente.
          //
          // `precedente` est la derniere vente **avant** celle-ci : le
          // chainon doit precéder la vente qu'il scelle, sinon on la signerait
          // elle-même et la chaîne ne progresserait jamais. `id < venteId`
          // l'exclut explicitement plutot que de compter sur l'ordre du
          // `ORDER BY`, qui dependrait du plan d'execution.
          //
          // `FOR UPDATE` verrouille la ligne lue : deux ventes simultanees ne
          // peuvent pas signer sur la meme empreinte et produire deux
          // branches concurrentes.
          const [precedente] = await tx
            .select({
              id: schema.ventes.id,
              fingerprint: schema.ventes.fingerprint,
            })
            .from(schema.ventes)
            .where(lt(schema.ventes.id, venteId))
            .orderBy(desc(schema.ventes.id))
            .limit(1)
            .for('update')

          const fingerprint = fingerprintVente(
            {
              id: venteId,
              sessionId,
              // La date est transmise telle quelle : `fingerprintVente` la
              // convertit en instant absolu, ce qui rend l'empreinte
              // reproductible independamment du fuseau de lecture.
              dateVente: String(value.dateVente),
              caissier,
              modePaiement: String(value.modePaiement),
              fingerprintVersion: 2,
              ...totals,
              montantPaye: Number(value.montantPaye),
              monnaie: Number(value.monnaie ?? 0),
              articles: (value.articles as LinePayload[]) ?? [],
            },
            // Une vente sans empreinte (historique anterieur a la mise en
            // conformite) ne peut pas servir de chainon : on repart du genine.
            precedente?.fingerprint ?? GENESIS_HASH,
          )

          await tx.update(schema.ventes).set({ fingerprint }).where(eq(schema.ventes.id, venteId))
        },
      }
    },
  })

  // --- Commandes clients -------------------------------------------------
  documentRoutes({
    router,
    path: '/commandes',
    resource: 'Commande',
    repository: createCommandeRepository,
    selection: (client) => client.select({ id: schema.commandes.id, dateCommande: schema.commandes.date_commande })
      .from(schema.commandes).orderBy(desc(schema.commandes.date_commande), desc(schema.commandes.id)),
    rolesWrite: CAISSE_WRITE,
    createSchema: commandeBodySchema,
    headPatch: commandeHeadPatchSchema,
    toHead: (value) => ({
      client_id: value.clientId,
      date_commande: value.dateCommande,
      statut: (value.statut as string | undefined) ?? 'en attente',
      date_livraison_prevue: (value.dateLivraisonPrevue as string | undefined) || null,
    }),
    toHeadPatch: (value) => ({
      ...(value.clientId !== undefined && { client_id: value.clientId }),
      ...(value.dateCommande !== undefined && { date_commande: value.dateCommande }),
      ...(value.statut !== undefined && { statut: value.statut }),
      ...(value.dateLivraisonPrevue !== undefined && {
        date_livraison_prevue: (value.dateLivraisonPrevue as string) || null,
      }),
    }),
  })

  // --- Livraisons --------------------------------------------------------
  const livraisonsRouter = Router()
  router.use('/livraisons', livraisonsRouter)

  // Filtre par commande, enregistre avant `GET /:id` du CRUD.
  livraisonsRouter.get(
    '/commande/:commandeId',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const commandeId = requireId(request, response, 'commandeId')
      if (commandeId === null) return
      response.json(await new LivraisonRepository(client).listByCommande(commandeId))
    }),
  )

  crudRoutes<LivraisonInput, LivraisonPatch>({
    resource: 'Livraison',
    router: livraisonsRouter,
    factory: (client) => new LivraisonRepository(client) as unknown as CrudRepository<LivraisonInput, LivraisonPatch>,
    createSchema: livraisonBodySchema,
    patchSchema: livraisonPatchSchema,
    rolesWrite: CAISSE_WRITE,
  })

    // Génération PDF du bon de livraison
    livraisonsRouter.get(
      '/:id/pdf',
      handler(async (request, response) => {
        const client = requireDb(response)
        if (!client) return
        const id = requireId(request, response)
        if (id === null) return

        const repo = new LivraisonRepository(client)
        const livraison = await repo.findById(id)
        if (!livraison) {
          response.status(404).json({ error: 'NOT_FOUND', message: 'Livraison introuvable.' })
          return
        }

            const lines = await repo.listLines(id)
            let totalHT = 0
            let totalTVA = 0
                        const lignesPourPdf = lines.map((line) => {
              const montantHT = line.quantite * line.prixUnitaire
              const tva = line.tauxTva != null ? Math.round(montantHT * 100 * (line.tauxTva / 100)) / 100 : null
              totalHT += montantHT
              if (tva != null) totalTVA += tva
              return {
                ligne: line.ligne,
                reference: line.reference,
                designation: line.designation,
                quantite: line.quantite,
                prixUnitaire: line.prixUnitaire,
                tauxTva: line.tauxTva,
                montantHT,
                montantTTC: tva != null ? montantHT + tva : null,
              }
            })

                    // Get author name from auteurId
                    let auteurNom = null
                    if (livraison.auteurId != null) {
                      const [userRow] = await client
                        .select({ nom: schema.users.nom })
                        .from(schema.users)
                        .where(eq(schema.users.id, livraison.auteurId))
                      auteurNom = userRow?.nom ?? null
                    }

        const pdfBuffer = await generateLivraisonPdf(
          {
            id: livraison.id,
            numero: livraison.numero,
                        dateExpedition: livraison.dateExpedition,
            dateLivraisonPrevue: livraison.dateLivraisonPrevue ?? '',
                        auteur: auteurNom,
            statut: livraison.statut ?? '',
            tracking: livraison.tracking ?? null,
                        clientSnapshot: (livraison.clientSnapshot as {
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
                        } | null) ?? null,
            adresseLivraisonSnapshot: livraison.adresseLivraisonSnapshot,
                        lignes: lignesPourPdf,
                        totalHT,
                        totalTVA,
                        totalTTC: totalHT + totalTVA,
            modeLivraison: livraison.modeLivraison,
            reference: livraison.reference,
            vehicule: livraison.vehicule,
            observations: livraison.observations,
            validite: livraison.validite,
            conditionsRetour: livraison.conditionsRetour,
          },
          getSettings().documentsPdf,
        )
        response.setHeader('Content-Type', 'application/pdf')
        response.setHeader('Content-Disposition', `attachment; filename="bon-livraison-${livraison.numero}.pdf"`)
        response.setHeader('Cache-Control', 'no-store')
        response.send(pdfBuffer)
      }),
    )

  // --- Retours -----------------------------------------------------------
  documentRoutes({
    router,
    path: '/retours',
    resource: 'Retour',
    repository: createRetourRepository,
    rolesWrite: CAISSE_WRITE,
    createSchema: retourBodySchema,
    headPatch: retourHeadPatchSchema,
    toHead: (value) => ({
      vente_id: (value.venteId as number | null | undefined) ?? null,
      client_id: value.clientId,
      date_retour: value.dateRetour,
      motif: value.motif,
    }),
    toHeadPatch: (value) => ({
      ...(value.venteId !== undefined && { vente_id: value.venteId }),
      ...(value.clientId !== undefined && { client_id: value.clientId }),
      ...(value.dateRetour !== undefined && { date_retour: value.dateRetour }),
      ...(value.motif !== undefined && { motif: value.motif }),
    }),
  })

  // --- Caisse : sessions, comptage, journal --------------------------------
  // Ecrit explicitement plutot que via une fabrique : l'ouverture et la
  // cloture sont des operations metier, pas un CRUD. `GET /actuelle` est
  // enregistre AVANT `GET /:id` — sans cela, `requireId` recevrait la chaine
  // « actuelle » et repondrait 400 au lieu de renvoyer la session ouverte.
  const caisseRouter = Router()
  router.use('/caisse', caisseRouter)
  // Lecture métier authentifiée, sans exposer les paramètres administratifs.
  caisseRouter.get('/configuration', (_request, response) => response.json(getSettings().caisse))

  /** Session ouverte du caissier connecte, ou `null` s'il n'en a pas. */
  caisseRouter.get(
    '/actuelle',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const user = (request as Request & { user?: { id: number } }).user
      if (!user) return
      response.json(await new CashRegisterRepository(client).findOpenByUser(user.id))
    }),
  )

  caisseRouter.get(
    '/',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const limit = Number.parseInt(String(request.query.limit ?? '100'), 10)
      response.json(await new CashRegisterRepository(client).list(Number.isInteger(limit) ? limit : 100))
    }),
  )

  caisseRouter.get(
    '/:id',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const id = requireId(request, response)
      if (id === null) return
      const found = await new CashRegisterRepository(client).findById(id)
      if (found === null) {
        response.status(404).json({ error: 'NOT_FOUND', message: 'Session de caisse introuvable.' })
        return
      }
      response.json(found)
    }),
  )

  /** Journal des mouvements d'une session. */
  caisseRouter.get(
    '/:id/mouvements',
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const id = requireId(request, response)
      if (id === null) return
      response.json(await new CashRegisterRepository(client).listMovements(id))
    }),
  )

  /**
   * Ouvre la caisse du caissier connecte.
   *
   * Le caissier est pris du jeton, pas du corps : un client ne choisit pas
   * l'identite de la personne qui detient reellement le tiroir.
   */
  caisseRouter.post(
    '/ouvrir',
    requireRole('caissier'),
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const user = (request as Request & { user?: { id: number; nom: string; prenom: string } }).user
      if (!user) return
      const value = parseBody(caisseOuvertureSchema(getSettings().caisse.maxFondsCaisse), request.body)

      const opened = await new CashRegisterRepository(client).open({
        utilisateurId: user.id,
        caissier: `${user.prenom} ${user.nom}`.trim(),
        fondsCaisse: value.fondsCaisse,
        notes: value.notes,
      })
      response.status(201).json(opened)
    }),
  )

  /** Cloture apres comptage : calcule le total theorique et l'ecart. */
  caisseRouter.post(
    '/:id/cloturer',
    requireRole('caissier'),
    handler(async (request, response) => {
      const client = requireDb(response)
      if (!client) return
      const id = requireId(request, response)
      if (id === null) return
      const value = parseBody(caisseClotureSchema, request.body)
      const user = (request as Request & { user?: { id: number } }).user
      if (!user) throw new AuthError(401, 'UNAUTHENTICATED', 'Authentification requise.')

      const closed = await new CashRegisterRepository(client).close({
        sessionId: id,
        utilisateurId: user.id,
        comptage: value.comptage,
        notes: value.notes,
      })
      response.json(closed)
    }),
  )

  // --- Ventes : génération PDF de facture ---------------------------------
    // Génère une facture PDF pour une vente existante.
    const ventesRouter = Router()
    router.use('/ventes', ventesRouter)

    // La route /ventes/:id/facture est enregistrée AVANT le CRUD standard.
    ventesRouter.get(
      '/:id/facture',
      handler(async (request, response) => {
        const client = requireDb(response)
        if (!client) return
        const id = requireId(request, response)
        if (id === null) return

        const repo = createVenteRepository(client)
        const vente = await repo.findById(id)
        if (!vente) {
          response.status(404).json({ error: 'NOT_FOUND', message: 'Vente introuvable.' })
          return
        }

        const clientInfo = await repo.findClientSnapshot(id)
          ?? (vente.clientId === null ? null : await new ClientRepository(client).findById(vente.clientId))

        const pdfBuffer = await generateVentePdf(vente, clientInfo, getSettings().documentsPdf)
        response.setHeader('Content-Type', 'application/pdf')
        response.setHeader('Content-Disposition', `attachment; filename="facture-${vente.id}.pdf"`)
        response.setHeader('Cache-Control', 'no-store')
        response.send(pdfBuffer)
      }),
    )

  return router
}

export { AuthError }
