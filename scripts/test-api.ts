/**
 * Test de bout en bout de l'API : authentification, RBAC et CRUD.
 *
 * Usage : demarrer l'API (`npm run dev:api`) puis
 *         `npx tsx scripts/test-api.ts`
 *
 * ATTENTION : ce script manipule la base reelle. Il cree puis supprime des
 * enregistrements de test, et n'exerce aucune suppression sur les comptes de
 * demonstration. Ne pas l'executer sur une base de production.
 *
 * Il recharge `database/seed_v2.sql` en ouverture : le seed est idempotent,
 * donc les comptes de demonstration sont retablis si un run precedent les a
 * modifies. Les tests de suppression visent un compte cree par le script
 * lui-meme, jamais un compte existant.
 */

const BASE = process.env.API_URL ?? 'http://localhost:3001'

/** Mots de passe des comptes de demonstration (cf. database/seed_v2.sql). */
const DEMO_PASSWORD = 'demo1234'

let passed = 0
let failed = 0

/** Cookies renvoyés par l'API (session + CSRF), reproduits à chaque appel. */
let cookie = ''
/** Jeton CSRF courant, lu dans le cookie. */
let csrf: string | null = null

function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1
    console.log(`  OK   ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`)
  }
}

async function call(
  path: string,
  options: { method?: string; body?: unknown; token?: string; includeCsrf?: boolean } = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.token) headers.authorization = `Bearer ${options.token}`
  // Le serveur lit l 'authentification dans l 'en-tete Bearer, mais verifie
  // aussi le jeton CSRF par double soumission : cookie + en-tete.
  if (cookie) headers.cookie = cookie
  if (options.includeCsrf !== false && csrf && options.method !== undefined && options.method !== 'GET') {
    headers['x-csrf-token'] = csrf
  }

  const response = await fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })

  const text = await response.text()
  let body: unknown = null
  if (text.length > 0) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }
  return { status: response.status, body }
}

/**
 * Connexion. Le mot de passe est un parametre : les comptes de demonstration
 * partagent `demo1234`, mais un compte cree par ce script en a un autre.
 *
 * La connexion fournit aussi le couple de jetons CSRF : le serveur pose un
 * cookie lisible (`autostrass_csrf`) et renvoie la meme valeur dans le corps.
 * Toute écriture ultérieure doit renvoyer ce couple, sans quoi l'API répond
 * 403 `CSRF_INVALID` — c'est le comportement attendu, pas une panne.
 */
async function login(email: string, password: string = DEMO_PASSWORD): Promise<string | null> {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, motDePasse: password }),
  })
  if (response.status !== 200) return null
  const payload = (await response.json()) as { token?: string }
  // Les deux cookies sont necessaires : session pour l 'authentification,
  // CSRF pour la vérification de double soumission.
  cookie = (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .filter((value) => value.length > 0)
    .join('; ')
  csrf = csrfFromCookie(cookie) ?? null
  return payload.token ?? null
}

/** Extrait le jeton CSRF du couple de cookies. */
function csrfFromCookie(value: string): string | null {
  const match = value.match(/autostrass_csrf=([^;]+)/)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

console.log(`Test de l'API sur ${BASE}\n`)

// --- Sante et refus sans jeton --------------------------------------------
console.log('Sante et acces non authentifie')
const health = await call('/api/health')
check('GET /api/health repond 200', health.status === 200, health.body)
check('la base est declaree connectee', health.body?.database === 'connected', health.body?.database)

for (const path of ['/api/clients', '/api/fournisseurs', '/api/vehicules', '/api/utilisateurs', '/api/receptions', '/api/ventes', '/api/emplacements']) {
  const { status, body } = await call(path)
  check(`GET ${path} sans jeton repond 401`, status === 401, { status, body })
}
check('le refus 401 est type', (await call('/api/clients')).body?.error === 'UNAUTHENTICATED')

const anonymousArticleReference = `__anonymous_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
for (const [method, path, body] of [
  ['POST', '/api/articles', {}],
  ['PUT', `/api/articles/${anonymousArticleReference}`, {}],
  ['PATCH', `/api/articles/${anonymousArticleReference}/quantite`, {}],
  ['DELETE', `/api/articles/${anonymousArticleReference}`, undefined],
] as const) {
  const response = await call(path, { method, body })
  check(`${method} ${path} sans authentification repond 401`, response.status === 401, response)
}

// --- Connexion -------------------------------------------------------------
console.log('\nAuthentification')
const adminToken = await login('marie.laurent@autostrass.fr')
check('connexion admin', adminToken !== null)

const magasinierToken = await login('karim.moreau@autostrass.fr')
check('connexion magasinier', magasinierToken !== null)

const caissierToken = await login('sophie.bernard@autostrass.fr')
check('connexion caissier', caissierToken !== null)

const articleSansCsrf = await call('/api/articles', {
  method: 'POST',
  token: adminToken!,
  body: {},
  includeCsrf: false,
})
check('une mutation article sans jeton CSRF est refusee (403)', articleSansCsrf.status === 403, articleSansCsrf)

const articleParCaissier = await call('/api/articles', {
  method: 'POST',
  token: caissierToken!,
  body: {},
})
check('un caissier ne modifie pas le catalogue (403)', articleParCaissier.status === 403, articleParCaissier)

console.log('\nEmplacements de stock')
const locations = await call('/api/emplacements', { token: adminToken ?? undefined })
check('GET /api/emplacements authentifie repond 200', locations.status === 200, locations.body)
check(
  'les emplacements exposent leur hierarchie et leur stock',
  Array.isArray(locations.body) && locations.body.every((item: Record<string, unknown>) =>
    typeof item.id === 'number' &&
    ['allee', 'etagere', 'place'].includes(String(item.niveau)) &&
    typeof item.chemin === 'string' &&
    typeof item.quantite === 'number' &&
    typeof item.nombreReferences === 'number',
  ),
)

const inactifToken = await login('luc.petit@autostrass.fr')
check('un compte desactive est refuse (403)', inactifToken === null)

const mauvais = await call('/api/auth/login', {
  method: 'POST',
  body: { email: 'marie.laurent@autostrass.fr', motDePasse: 'mauvais-mot-de-passe' },
})
check('un mot de passe errone repond 401', mauvais.status === 401)
check(
  "le message ne revele pas si l'email existe",
  mauvais.body?.message === 'Email ou mot de passe incorrect.',
  mauvais.body?.message,
)

const emailInexistant = await call('/api/auth/login', {
  method: 'POST',
  body: { email: 'personne@example.fr', motDePasse: 'mauvais-mot-de-passe' },
})
check(
  'un email inconnu donne le meme message',
  emailInexistant.body?.message === mauvais.body?.message,
  { inconnu: emailInexistant.body?.message, connu: mauvais.body?.message },
)

const me = await call('/api/auth/me', { token: adminToken! })
check('GET /api/auth/me renvoie le role', me.body?.user?.role === 'admin', me.body?.user)
const restoredSession = await fetch(`${BASE}/api/auth/me`, { headers: { cookie: cookie ?? '' } })
check('la restauration dans un second onglet conserve le jeton CSRF', restoredSession.status === 200
  && Boolean(csrf) && (await restoredSession.json()).csrfToken === csrf
  && !restoredSession.headers.getSetCookie().some((value) => value.startsWith('autostrass_csrf=')))
const restoredWithoutCsrf = await fetch(`${BASE}/api/auth/me`, { headers: { authorization: `Bearer ${adminToken}` } })
const restoredCookie = restoredWithoutCsrf.headers.getSetCookie().find((value) => value.startsWith('autostrass_csrf=')) ?? ''
check('la restauration recrée le cookie CSRF absent', restoredWithoutCsrf.status === 200
  && Boolean(restoredCookie) && (await restoredWithoutCsrf.json()).csrfToken === csrfFromCookie(restoredCookie))
// On retient l'id reel de l'admin : les identifiants sequentiels varient selon
// que la base a ete re-seedee ou non, un id code en dur viserait un autre compte.
const adminId = me.body?.user?.id as number

// --- Lecture des 8 metiers -------------------------------------------------
console.log('\nLecture des metiers (jeton admin)')
const metiers: Array<[string, string]> = [
  ['/api/clients', 'Client'],
  ['/api/fournisseurs', 'Fournisseur'],
  ['/api/vehicules', 'Vehicule'],
  ['/api/utilisateurs', 'Utilisateur'],
  ['/api/receptions', 'Reception'],
  ['/api/ventes', 'Vente'],
  ['/api/commandes', 'Commande'],
  ['/api/livraisons', 'Livraison'],
  ['/api/retours', 'Retour'],
]
for (const [path, label] of metiers) {
  const { status, body } = await call(path, { token: adminToken! })
  check(`GET ${path} renvoie un tableau (${label})`, status === 200 && Array.isArray(body), { status, body })
}

// Le hash de mot de passe ne doit apparaitre dans aucune reponse.
const utilisateurs = await call('/api/utilisateurs', { token: adminToken! })
const fuite = JSON.stringify(utilisateurs.body).match(/passwordHash|password_hash|\$2b\$/)
check('aucun hash de mot de passe expose', fuite === null, fuite?.[0])

// --- Validation ------------------------------------------------------------
console.log('\nValidation')
const emailInvalide = await call('/api/clients', {
  method: 'POST',
  token: adminToken!,
  body: {
    nom: '',
    prenom: 'Test',
    telephone: 'abc',
    email: 'pas-un-email',
    adresse: 'x',
    ville: 'Lyon',
    codePostal: 'abc',
    type: 'particulier',
  },
})
check('un client invalide repond 422', emailInvalide.status === 422, emailInvalide.status)
check('le detail liste les champs fautifs', Object.keys(emailInvalide.body?.details ?? {}).length > 0, emailInvalide.body?.details)

// La validation prime sur l'absence de base : ici elle doit primer sur le 404.
const updateInexistant = await call('/api/clients/999999', {
  method: 'PUT',
  token: adminToken!,
  body: { nom: '' },
})
check('un PUT invalide sur id inconnu repond 422 (pas 404)', updateInexistant.status === 422, {
  status: updateInexistant.status,
})

// --- CRUD client -----------------------------------------------------------
console.log('\nCRUD client')
const nouveauClient = {
  nom: 'Essai',
  prenom: 'Script',
  telephone: '0699000011',
  email: 'essai.script@example.fr',
  adresse: '1 rue du Test',
  ville: 'Villeurbanne',
  codePostal: '69100',
  type: 'professionnel',
}
const creation = await call('/api/clients', { method: 'POST', token: adminToken!, body: nouveauClient })
check('POST /api/clients repond 201', creation.status === 201, creation.body)
check('un numero de dossier est attribue', /^[0-9]{1,6}$/.test(creation.body?.numeroClient ?? ''), creation.body?.numeroClient)
const clientId = creation.body?.id as number

const doublon = await call('/api/clients', { method: 'POST', token: adminToken!, body: nouveauClient })
check('un email en doublon est tolere (pas de contrainte unique)', doublon.status === 201, doublon.status)
if (doublon.body?.id) {
  await call(`/api/clients/${doublon.body.id}`, { method: 'DELETE', token: adminToken! })
}

const lecture = await call(`/api/clients/${clientId}`, { token: adminToken! })
check('GET /api/clients/:id renvoie le client', lecture.body?.id === clientId, lecture.body)

const miseAJour = await call(`/api/clients/${clientId}`, {
  method: 'PUT',
  token: adminToken!,
  body: { ville: 'Lyon' },
})
check('PUT met a jour un champ', miseAJour.body?.ville === 'Lyon', miseAJour.body?.ville)
check('le numero de dossier reste inchange quand il est omis', miseAJour.body?.numeroClient === creation.body?.numeroClient, {
  avant: creation.body?.numeroClient,
  apres: miseAJour.body?.numeroClient,
})

const parNumero = await call(`/api/clients/numero/${creation.body?.numeroClient}`, { token: adminToken! })
check('recherche par numero de dossier', parNumero.body?.id === clientId, parNumero.body?.id)

const introuvable = await call('/api/clients/999999', { token: adminToken! })
check('un id inconnu repond 404', introuvable.status === 404, introuvable.status)

const idInvalide = await call('/api/clients/abc', { token: adminToken! })
check('un id non numerique repond 400', idInvalide.status === 400, idInvalide.status)

const suppression = await call(`/api/clients/${clientId}`, { method: 'DELETE', token: adminToken! })
check('DELETE repond 204', suppression.status === 204, suppression.status)
const apresSuppression = await call(`/api/clients/${clientId}`, { token: adminToken! })
check('le client supprime est introuvable', apresSuppression.status === 404, apresSuppression.status)

// --- RBAC ------------------------------------------------------------------
console.log('\nControle d acces par role')
const clientParCaissier = await call('/api/clients', {
  method: 'POST',
  token: caissierToken!,
  body: { ...nouveauClient, email: 'caissier@example.fr' },
})
check('un caissier ne cree pas de client (403)', clientParCaissier.status === 403, {
  status: clientParCaissier.status,
  body: clientParCaissier.body,
})

const lectureParCaissier = await call('/api/clients', { token: caissierToken! })
check('un caissier peut lire les clients', lectureParCaissier.status === 200, lectureParCaissier.status)

const clientsParMagasinier = await call('/api/clients', { method: 'POST', token: magasinierToken!, body: nouveauClient })
check('un magasinier cree un client', clientsParMagasinier.status === 201, clientsParMagasinier.status)
if (clientsParMagasinier.body?.id) {
  await call(`/api/clients/${clientsParMagasinier.body.id}`, { method: 'DELETE', token: magasinierToken! })
}

const utilisateursParMagasinier = await call('/api/utilisateurs', { method: 'POST', token: magasinierToken!, body: {} })
check("un magasinier ne cree pas d'utilisateur (403)", utilisateursParMagasinier.status === 403, {
  status: utilisateursParMagasinier.status,
})

const autoSuppression = await call(`/api/utilisateurs/${adminId}`, { method: 'DELETE', token: adminToken! })
check('un admin ne peut pas se supprimer lui-meme (409)', autoSuppression.status === 409, {
  status: autoSuppression.status,
  body: autoSuppression.body,
})

const autoDemotion = await call(`/api/utilisateurs/${adminId}`, {
  method: 'PUT',
  token: adminToken!,
  body: { role: 'caissier' },
})
check('un admin ne peut pas se retirer ses propres droits (409)', autoDemotion.status === 409, {
  status: autoDemotion.status,
  body: autoDemotion.body,
})

const desactivation = await call(`/api/utilisateurs/${adminId}`, {
  method: 'PUT',
  token: adminToken!,
  body: { actif: false },
})
check('un admin ne peut pas se desactiver lui-meme (409)', desactivation.status === 409, {
  status: desactivation.status,
  body: desactivation.body,
})

// --- Cycle de vie d'un compte cree par l'API -------------------------------
console.log('\nCycle de vie d un compte')
const nouvelEmail = `nouveau.${Date.now()}@autostrass.fr`
const creationCompte = await call('/api/utilisateurs', {
  method: 'POST',
  token: adminToken!,
  body: {
    nom: 'Nouveau',
    prenom: 'Compte',
    email: nouvelEmail,
    telephone: '0699000099',
    role: 'magasinier',
    motDePasse: 'motdepasse-solide-1',
  },
})
check('POST /api/utilisateurs (admin) repond 201', creationCompte.status === 201, creationCompte.body)
check('le hash ne figure pas dans la reponse', !JSON.stringify(creationCompte.body).match(/\$2b\$/), creationCompte.body)
check(
  'le champ motDePasse ne figure pas dans la reponse',
  !('motDePasse' in (creationCompte.body ?? {})),
  Object.keys(creationCompte.body ?? {}),
)
const nouveauId = creationCompte.body?.id as number

// Le magasinier ne doit pas pouvoir supprimer un compte, meme un compte cree
// par l'API. On vise le compte de test, pas un compte de demonstration.
if (nouveauId) {
  const supprimerParMagasinier = await call(`/api/utilisateurs/${nouveauId}`, {
    method: 'DELETE',
    token: magasinierToken!,
  })
  check('un magasinier ne supprime pas un utilisateur (403)', supprimerParMagasinier.status === 403, {
    status: supprimerParMagasinier.status,
  })
}

const motDePasseCourt = await call('/api/utilisateurs', {
  method: 'POST',
  token: adminToken!,
  body: { nom: 'Court', prenom: 'Test', email: `court.${Date.now()}@autostrass.fr`, role: 'caissier', motDePasse: 'court' },
})
check('un mot de passe trop court est refuse (422)', motDePasseCourt.status === 422, {
  status: motDePasseCourt.status,
  details: motDePasseCourt.body?.details,
})

const motDePasseDemo = await call('/api/utilisateurs', {
  method: 'POST',
  token: adminToken!,
  body: {
    nom: 'Demo',
    prenom: 'Test',
    email: `demo.${Date.now()}@autostrass.fr`,
    role: 'caissier',
    motDePasse: 'demo1234',
  },
})
check('le mot de passe de demonstration est refuse (422)', motDePasseDemo.status === 422, {
  status: motDePasseDemo.status,
  details: motDePasseDemo.body?.details,
})

// Le compte cree doit pouvoir se connecter avec SON mot de passe, et sa
// session doit etre invalidee des que le compte est desactive.
const nouveauToken = await login(nouvelEmail, 'motdepasse-solide-1')
check('le compte cree peut se connecter', nouveauToken !== null)

if (nouveauId) {
  await call(`/api/utilisateurs/${nouveauId}`, {
    method: 'PUT',
    token: adminToken!,
    body: { actif: false },
  })
  const accesApresDesactivation = await call('/api/clients', { token: nouveauToken! })
  check('un jeton valide mais compte desactive est refuse (403)', accesApresDesactivation.status === 403, {
    status: accesApresDesactivation.status,
    body: accesApresDesactivation.body,
  })

  const suppressionCompte = await call(`/api/utilisateurs/${nouveauId}`, {
    method: 'DELETE',
    token: adminToken!,
  })
  check('le compte de test est supprime (204)', suppressionCompte.status === 204, suppressionCompte.status)
}

// --- Documents -------------------------------------------------------------
console.log('\nDocuments')
const reception = await call('/api/receptions', {
  method: 'POST',
  token: magasinierToken!,
  body: {
    fournisseur: 'Fournisseur Test',
    dateReception: '2026-09-26',
    notes: 'Note de test',
    articles: [
      { reference: 'PLA-2841', designation: 'Plaquettes avant', quantite: 4, prixUnitaire: 15.5 },
      { reference: 'FIL-0920', designation: 'Filtre huile', quantite: 2, prixUnitaire: 8.2 },
    ],
  },
})
check('POST /api/receptions (magasinier) repond 201', reception.status === 201, reception.body)
check('le total est recalcule par le serveur', reception.body?.totalHT === 78.4, reception.body?.totalHT)
check('les lignes sont numerotees a partir de 1', reception.body?.articles?.[0]?.ligne === 1, reception.body?.articles?.[0])
const receptionId = reception.body?.id as number

const receptionParCaissier = await call('/api/receptions', {
  method: 'POST',
  token: caissierToken!,
  body: {
    fournisseur: 'Interdit',
    dateReception: '2026-09-26',
    articles: [{ reference: 'PLA-2841', designation: 'X', quantite: 1, prixUnitaire: 1 }],
  },
})
check('un caissier ne saisit pas de reception (403)', receptionParCaissier.status === 403, {
  status: receptionParCaissier.status,
})

const receptionLignesVides = await call('/api/receptions', {
  method: 'POST',
  token: magasinierToken!,
  body: { fournisseur: 'X', dateReception: '2026-09-26', articles: [] },
})
check('une reception sans ligne est refusee (422)', receptionLignesVides.status === 422, {
  status: receptionLignesVides.status,
  details: receptionLignesVides.body?.details,
})

const remplacement = await call(`/api/receptions/${receptionId}/lignes`, {
  method: 'PUT',
  token: magasinierToken!,
  body: { articles: [{ reference: 'BAT-7710', designation: 'Batterie', quantite: 3, prixUnitaire: 45 }] },
})
check('PUT /:id/lignes remplace le detail', remplacement.body?.articles?.length === 1, remplacement.body?.articles)
check('le total suit le nouveau detail', remplacement.body?.totalHT === 135, remplacement.body?.totalHT)

const venteInsuffisante = await call('/api/ventes', {
  method: 'POST',
  token: caissierToken!,
  body: {
    dateVente: '2026-09-26T10:00:00.000Z',
    caissier: 'Sophie Bernard',
    modePaiement: 'especes',
    montantPaye: 5,
    articles: [{ reference: 'PLA-2841', designation: 'Plaquettes', quantite: 2, prixUnitaire: 15.5 }],
  },
})
check('une vente sous-encaissée est refusee (422)', venteInsuffisante.status === 422, {
  status: venteInsuffisante.status,
  details: venteInsuffisante.body?.details,
})

// --- Caisse : ouverture, rattachement des ventes, comptage ------------------
// Une vente n'existe pas hors d'une session de caisse : sans tiroir auquel
// l'imputer, son montant n'entrerait dans aucun comptage. Le test vérifie donc
// le refus **et** la levee, dans cet ordre.
console.log('\nCaisse')

const venteSansCaisse = await call('/api/ventes', {
  method: 'POST',
  token: caissierToken!,
  body: {
    dateVente: '2026-09-26T10:00:00.000Z',
    caissier: 'Sophie Bernard',
    modePaiement: 'carte',
    montantPaye: 31,
    articles: [{ reference: 'PLA-2841', designation: 'Plaquettes', quantite: 2, prixUnitaire: 15.5 }],
  },
})
check(
  'une vente sans caisse ouverte est refusee (409)',
  venteSansCaisse.status === 409 && venteSansCaisse.body?.error === 'CAISSE_FERMEE',
  { status: venteSansCaisse.status, body: venteSansCaisse.body },
)

const ouverture = await call('/api/caisse/ouvrir', {
  method: 'POST',
  token: caissierToken!,
  body: { fondsCaisse: 200 },
})
check('POST /api/caisse/ouvrir repond 201', ouverture.status === 201, ouverture.body)
check('la session est ouverte', ouverture.body?.statut === 'ouverte', ouverture.body?.statut)
check('le fond de caisse est conserve', ouverture.body?.fondsCaisse === 200, ouverture.body?.fondsCaisse)
const sessionId = ouverture.body?.id as number

const clotureParUnAutreUtilisateur = await call(`/api/caisse/${sessionId}/cloturer`, {
  method: 'POST',
  token: adminToken!,
  body: { comptage: [] },
})
check(
  'un utilisateur ne cloture pas la caisse d un autre (404)',
  clotureParUnAutreUtilisateur.status === 404,
  clotureParUnAutreUtilisateur,
)

check(
  'un magasinier n ouvre pas de caisse (403)',
  (await call('/api/caisse/ouvrir', { method: 'POST', token: magasinierToken!, body: { fondsCaisse: 10 } }))
    .status === 403,
)

const doubleOuverture = await call('/api/caisse/ouvrir', {
  method: 'POST',
  token: caissierToken!,
  body: { fondsCaisse: 10 },
})
check(
  'deux sessions ouvertes pour le meme caissier sont refusees (409)',
  doubleOuverture.status === 409 && doubleOuverture.body?.error === 'SESSION_DEJA_OUVERTE',
  { status: doubleOuverture.status, body: doubleOuverture.body },
)

const caisseConfiguration = await call('/api/caisse/configuration', { token: adminToken! })
check('le plafond de caisse courant est accessible après authentification', caisseConfiguration.status === 200 && typeof caisseConfiguration.body?.maxFondsCaisse === 'number')
const fondTropEleve = await call('/api/caisse/ouvrir', {
  method: 'POST',
  token: adminToken!,
  body: { fondsCaisse: Number((caisseConfiguration.body!.maxFondsCaisse + 0.01).toFixed(2)) },
})
check('un fond de caisse hors bornes est refuse (422)', fondTropEleve.status === 422, fondTropEleve.status)

const clientsPourAvoir = await call('/api/clients', { token: caissierToken! })
const clientPourAvoir = clientsPourAvoir.body?.[0]?.id as number
const autreClient = clientsPourAvoir.body?.[1]?.id as number
check('deux clients disponibles pour les retours', Number.isInteger(clientPourAvoir) && Number.isInteger(autreClient))

const vente = await call('/api/ventes', {
  method: 'POST',
  token: caissierToken!,
  body: {
    clientId: clientPourAvoir,
    dateVente: '2026-09-26T10:00:00.000Z',
    modePaiement: 'carte',
    montantPaye: 37.2,
    articles: [{ reference: 'PLA-2841', designation: 'Plaquettes', quantite: 2, prixUnitaire: 15.5 }],
  },
})
check('POST /api/ventes (caissier) repond 201', vente.status === 201, vente.body)
check('une vente sans champ caissier utilise le compte connecte', vente.body?.caissier === 'Sophie Bernard', vente.body?.caissier)
check('le total de la vente est correct', vente.body?.totalHT === 31, vente.body?.totalHT)
check('le paiement couvre le TTC figé', vente.body?.totalTVA === 6.2 && vente.body?.totalTTC === 37.2, vente.body)
check('la vente est rattachee a la session', vente.body?.sessionId === sessionId, vente.body?.sessionId)

// Vente de 31 EUR HT, 37,20 TTC payés en 40 : 2,80 de monnaie rendue.
const venteEspeces = await call('/api/ventes', {
  method: 'POST',
  token: caissierToken!,
  body: {
    dateVente: '2026-09-26T10:05:00.000Z',
    caissier: 'Identite falsifiee',
    modePaiement: 'espèces',
    montantPaye: 40,
    monnaie: 2.8,
    articles: [{ reference: 'FIL-0920', designation: 'Filtre a huile', quantite: 1, prixUnitaire: 31 }],
  },
})
check('une vente en especes est acceptee', venteEspeces.status === 201, venteEspeces.body)
check('un caissier fourni par le client est ignore', venteEspeces.body?.caissier === 'Sophie Bernard', venteEspeces.body?.caissier)
const venteRelue = await call(`/api/ventes/${venteEspeces.body?.id}`, { token: caissierToken! })
check('le compte connecte est conserve a la relecture', venteRelue.status === 200 && venteRelue.body?.caissier === 'Sophie Bernard', venteRelue.body)

const courante = await call('/api/caisse/actuelle', { token: caissierToken! })
check('la session ouverte est retrouvee', courante.body?.id === sessionId, courante.body?.id)
check(
  'la recette especes exclut la carte et deduit la monnaie',
  courante.body?.totalEspeces === 37.2,
  courante.body?.totalEspeces,
)
check(
  'le total theorique n est pas calcule avant la cloture',
  courante.body?.totalTheorique === null,
  courante.body?.totalTheorique,
)

const mouvements = await call(`/api/caisse/${sessionId}/mouvements`, { token: caissierToken! })
const types = (mouvements.body as Array<{ type: string }> | null)?.map((m) => m.type) ?? []
check("le journal contient l'ouverture", types.includes('ouverture'), types)
check("le journal contient l'encaissement especes", types.includes('encaissement'), types)
check('le journal contient le rendu de monnaie', types.includes('rendu'), types)
check(
  'une vente par carte ne touche pas le tiroir',
  (mouvements.body as Array<{ venteId: number | null }> | null)?.filter((m) => m.type === 'encaissement').length === 1,
)

// Comptage exact : fond 200 + recette espèces 37,20 TTC = 237,20.
const cloture = await call(`/api/caisse/${sessionId}/cloturer`, {
  method: 'POST',
  token: caissierToken!,
  body: { comptage: [{ denomination: 200, quantite: 1 }, { denomination: 20, quantite: 1 }, { denomination: 10, quantite: 1 }, { denomination: 5, quantite: 1 }, { denomination: 2, quantite: 1 }, { denomination: 0.2, quantite: 1 }] },
})
check('POST /api/caisse/:id/cloturer repond 200', cloture.status === 200, cloture.body)
check('le total reel est la somme des billets', cloture.body?.totalReel === 237.2, cloture.body?.totalReel)
check('le total theorique vaut fond + recettes TTC', cloture.body?.totalTheorique === 237.2, cloture.body?.totalTheorique)
check('un comptage conforme donne un ecart nul', cloture.body?.ecart === 0, cloture.body?.ecart)
check('le detail du comptage est conserve', (cloture.body?.comptage as unknown[])?.length === 6, cloture.body?.comptage)
check('la session est cloturee', cloture.body?.statut === 'clôturée', cloture.body?.statut)

const reCloture = await call(`/api/caisse/${sessionId}/cloturer`, {
  method: 'POST',
  token: caissierToken!,
  body: { comptage: [] },
})
check(
  'une session deja cloturee ne se recloture pas (409)',
  reCloture.status === 409 && reCloture.body?.error === 'SESSION_DEJA_CLOTUREE',
  { status: reCloture.status, body: reCloture.body },
)

const venteApresCloture = await call('/api/ventes', {
  method: 'POST',
  token: caissierToken!,
  body: {
    dateVente: '2026-09-26T11:00:00.000Z',
    caissier: 'Sophie Bernard',
    modePaiement: 'espèces',
    montantPaye: 10,
    articles: [{ reference: 'HUI-5400', designation: 'Huile', quantite: 1, prixUnitaire: 10 }],
  },
})
check(
  'une vente apres cloture est refusee (409)',
  venteApresCloture.status === 409 && venteApresCloture.body?.error === 'CAISSE_FERMEE',
  { status: venteApresCloture.status, body: venteApresCloture.body },
)

const apresCloture = await call('/api/caisse/actuelle', { token: caissierToken! })
check('aucune session ouverte apres cloture', apresCloture.body === null, apresCloture.body)

// Ecart : session a fond 100 sans vente, comptee 125 -> excedant de +25.
const sessionEcart = await call('/api/caisse/ouvrir', { method: 'POST', token: caissierToken!, body: { fondsCaisse: 100 } })
const sessionEcartId = sessionEcart.body?.id as number
const clotureEcart = await call(`/api/caisse/${sessionEcartId}/cloturer`, {
  method: 'POST',
  token: caissierToken!,
  body: {
    comptage: [{ denomination: 100, quantite: 1 }, { denomination: 20, quantite: 1 }, { denomination: 5, quantite: 1 }],
    notes: 'Billet en trop',
  },
})
check('un excedant est calcule et signe positivement', clotureEcart.body?.ecart === 25, clotureEcart.body?.ecart)
check('le motif de l ecart est conserve', clotureEcart.body?.notes === 'Billet en trop', clotureEcart.body?.notes)

// Deficit : meme fond, comptage a 90 -> -10.
const sessionDeficit = await call('/api/caisse/ouvrir', { method: 'POST', token: caissierToken!, body: { fondsCaisse: 100 } })
const sessionDeficitId = sessionDeficit.body?.id as number
const clotureDeficit = await call(`/api/caisse/${sessionDeficitId}/cloturer`, {
  method: 'POST',
  token: caissierToken!,
  body: { comptage: [{ denomination: 50, quantite: 1 }, { denomination: 20, quantite: 1 }, { denomination: 20, quantite: 1 }] },
})
check('un deficit est calcule et signe negativement', clotureDeficit.body?.ecart === -10, clotureDeficit.body?.ecart)

// --- Conformite NF525 : inalterabilite et mode degrade ---------------------
console.log('\nConformite NF525')

const controle = await call('/api/nf525/controle', { token: adminToken! })
check(
  'le controle d inalterabilite passe',
  controle.status === 200 || controle.status === 409,
  { status: controle.status, body: controle.body },
)
check(
  'aucune vente n est declaree rompue',
  controle.status === 200,
  { rupture: controle.body?.details?.rupture, état: controle.body?.état ?? controle.body?.details?.état },
)

// La regle centrale de la norme : une vente validee ne s'ecrit plus.
const modifVente = await call(`/api/ventes/${vente.body.id}`, {
  method: 'PUT',
  token: adminToken!,
  body: { caissier: 'Autre caissier' },
})
check(
  'une vente validee ne peut pas etre modifiee (409)',
  modifVente.status === 409 && modifVente.body?.error === 'VENTE_FROME',
  { status: modifVente.status, body: modifVente.body },
)

const lignesVente = await call(`/api/ventes/${vente.body.id}/lignes`, {
  method: 'PUT',
  token: adminToken!,
  body: { articles: [{ reference: 'PLA-2841', designation: 'Plaquettes', quantite: 99, prixUnitaire: 1 }] },
})
check(
  'les lignes d une vente validee ne peuvent pas etre remplacees (409)',
  lignesVente.status === 409 && lignesVente.body?.error === 'VENTE_FROME',
  { status: lignesVente.status, body: lignesVente.body },
)

const suppressionVente = await call(`/api/ventes/${vente.body.id}`, { method: 'DELETE', token: adminToken! })
check(
  'une vente validee ne peut pas etre supprimee (409)',
  suppressionVente.status === 409 && suppressionVente.body?.error === 'VENTE_FROME',
  { status: suppressionVente.status, body: suppressionVente.body },
)

const ligneRetour = { reference: 'PLA-2841', designation: 'Plaquettes', quantite: 1, prixUnitaire: 15.5 }
const retourVente = { venteId: vente.body.id, clientId: clientPourAvoir, dateRetour: '2026-09-26', motif: 'Erreur de saisie', articles: [ligneRetour] }
const creerRetour = (body: Omit<typeof retourVente, 'venteId'> & { venteId: number | null }) =>
  call('/api/retours', { method: 'POST', token: caissierToken!, body })
const mauvaisClient = await creerRetour({ ...retourVente, clientId: autreClient })
const mauvaiseReference = { ...ligneRetour, reference: 'FIL-0920' }
const mauvaiseLigne = await creerRetour({ ...retourVente, articles: [mauvaiseReference] })
const mauvaisPrix = await creerRetour({ ...retourVente, articles: [{ ...ligneRetour, prixUnitaire: 15 }] })
check('un retour lié exige le client, la référence et le prix du ticket',
  mauvaisClient.status === 422 && mauvaisClient.body?.error === 'RETOUR_CLIENT_MISMATCH'
  && mauvaiseLigne.status === 422 && mauvaiseLigne.body?.error === 'RETOUR_REFERENCE_NOT_SOLD'
  && mauvaisPrix.status === 422 && mauvaisPrix.body?.error === 'RETOUR_PRICE_MISMATCH')

const avoir = await creerRetour(retourVente)
check('un retour partiel lié conserve le montant HT du ticket', avoir.status === 201 && avoir.body?.montantRembourse === 15.5, avoir.body)
const concurrents = await Promise.all([creerRetour(retourVente), creerRetour(retourVente)])
check('deux retours concurrents ne consomment le dernier article qu’une fois',
  concurrents.filter((result) => result.status === 201).length === 1
  && concurrents.some((result) => result.status === 409 && result.body?.error === 'RETOUR_QUANTITY_EXCEEDED'), concurrents)

const avoirPath = `/api/retours/${avoir.body?.id}`
const modifierAvoir = (body: unknown, suffix = '') => call(avoirPath + suffix, { method: 'PUT', token: caissierToken!, body })
check('rééditer un retour exclut ses propres quantités', (await modifierAvoir({ articles: [ligneRetour] }, '/lignes')).status === 200)
check('éditer un retour refuse d’excéder la quantité vendue',
  (await modifierAvoir({ articles: [ligneRetour, ligneRetour] }, '/lignes')).status === 409)
check('éditer un retour refuse de changer le client du ticket', (await modifierAvoir({ clientId: autreClient })).status === 422)
const avoirRelu = await call(avoirPath, { token: caissierToken! })
check('l’édition refusée conserve le retour et son montant', avoirRelu.body?.clientId === clientPourAvoir && avoirRelu.body?.montantRembourse === 15.5)
const retourLibre = await creerRetour({ ...retourVente, venteId: null, articles: [mauvaiseReference] })
check('un retour hors vente reste possible', retourLibre.status === 201 && retourLibre.body?.venteId === null)
if (retourLibre.status === 201) {
  const rattachement = await call(`/api/retours/${retourLibre.body.id}`, { method: 'PUT', token: caissierToken!, body: { venteId: vente.body.id } })
  check('le rattachement ultérieur contrôle les lignes existantes', rattachement.status === 422 && rattachement.body?.error === 'RETOUR_REFERENCE_NOT_SOLD')
}
for (const result of [avoir, ...concurrents, retourLibre]) {
  if (result.status === 201) await call(`/api/retours/${result.body.id}`, { method: 'DELETE', token: adminToken! })
}

// Mode degrade : evenement systeme et file de rejeu.
const degradation = await call('/api/nf525/mode-degrade/ouvrir', {
  method: 'POST',
  token: caissierToken!,
  body: { motif: 'Coupure reseau simulee' },
})
check('le mode degrade peut etre ouvert (201)', degradation.status === 201, degradation.body)

const file = await call('/api/nf525/mode-degrade/file', { token: adminToken! })
check('la file hors ligne est consultable', file.status === 200 && Array.isArray(file.body), file.status)

const retour = await call('/api/nf525/mode-degrade/fermer', { method: 'POST', token: caissierToken! })
check('le retour nominal est enregistre (201)', retour.status === 201, retour.body)

const evenements = await call('/api/nf525/evenements', { token: adminToken! })
const typesEvenements = (evenements.body as Array<{ type: string }> | null)?.map((e) => e.type) ?? []
check("le journal systeme contient la coupure", typesEvenements.includes('mode dégradé'), typesEvenements)
check('le journal systeme contient le retour nominal', typesEvenements.includes('retour nominal'), typesEvenements)

check(
  'un magasinier n actionne pas le mode degrade (403)',
  (await call('/api/nf525/mode-degrade/ouvrir', { method: 'POST', token: magasinierToken!, body: {} })).status === 403,
)

check(
  'le controle exige une authentification (401)',
  (await call('/api/nf525/controle')).status === 401,
)

await call(`/api/receptions/${receptionId}`, { method: 'DELETE', token: adminToken! })

// --- Reference inexistante -------------------------------------------------
console.log('\nReferentialite')
const commandeClientInconnu = await call('/api/commandes', {
  method: 'POST',
  token: caissierToken!,
  body: {
    clientId: 999999,
    dateCommande: '2026-09-26',
    articles: [{ reference: 'PLA-2841', designation: 'Plaquettes', quantite: 1, prixUnitaire: 15.5 }],
  },
})
check('une commande pour un client inconnu est refusee', commandeClientInconnu.status === 422, {
  status: commandeClientInconnu.status,
  body: commandeClientInconnu.body,
})

// --- Routes v1 toujours ouvertes ------------------------------------------
console.log('\nCompatibilite v1')
for (const path of ['/api/dashboard', '/api/articles', '/api/stock']) {
  const { status } = await call(path)
  check(`GET ${path} reste accessible sans jeton (v1)`, status === 200, status)
}

const initialDashboard = (await call('/api/dashboard')).body
const catalogue = (await call('/api/articles')).body as Array<{ reference: string; quantite: number; minimum: number }>
const alerts = catalogue.filter((item) => item.quantite <= item.minimum)
check('le tableau de bord dénombre les références au seuil réel', initialDashboard.lowStock === alerts.length)
check('le tableau de bord affiche les articles à surveiller', initialDashboard.lowStockItems.length === Math.min(8, alerts.length)
  && initialDashboard.lowStockItems.every((item: { reference: string }) => alerts.some((article) => article.reference === item.reference)))

const order = await call('/api/commandes', {
  method: 'POST', token: adminToken!,
  body: {
    clientId: clientPourAvoir, dateCommande: '2026-11-27',
    articles: [{ reference: 'PLA-2841', designation: 'Plaquettes', quantite: 1, prixUnitaire: 15.5 }],
  },
})
check('création de la commande témoin du tableau de bord', order.status === 201, order.body)
if (order.status === 201) {
  const path = `/api/commandes/${order.body.id}`
  try {
    for (const [statut, delta] of [['en attente', 1], ['validée', 1], ['expédiée', 1], ['livrée', 0], ['annulée', 0]] as const) {
      const update = await call(path, { method: 'PUT', token: adminToken!, body: { statut } })
      const dashboard = await call('/api/dashboard')
      check(`le compteur des commandes en cours suit le statut « ${statut} »`,
        update.status === 200 && dashboard.body?.pendingOrders === initialDashboard.pendingOrders + delta)
    }
    const livraison = await call('/api/livraisons', {
      method: 'POST', token: adminToken!,
      body: { commandeId: order.body.id, transporteur: 'Transport test', dateExpedition: '2026-11-28',
        dateLivraisonPrevue: '2026-11-29', adresseLivraison: '1 rue des Tests' },
    })
    const suppression = await call(path, { method: 'DELETE', token: adminToken! })
    check('une livraison empêche la suppression de sa commande', livraison.status === 201
      && suppression.status === 409 && suppression.body?.error === 'IN_USE', suppression)
    if (livraison.status === 201) {
      const livraisonPath = `/api/livraisons/${livraison.body.id}`
      check('la livraison et la commande restent consultables après le refus',
        (await call(livraisonPath, { token: adminToken! })).status === 200 && (await call(path, { token: adminToken! })).status === 200)
      await call(livraisonPath, { method: 'DELETE', token: adminToken! })
    }
  } finally {
    check('une commande directe sans livraison peut être supprimée', (await call(path, { method: 'DELETE', token: adminToken! })).status === 204)
  }
}

for (const path of ['/api/ventes', '/api/receptions', '/api/commandes', '/api/retours']) {
  const legacy = await call(path, { token: adminToken! })
  const page = await call(`${path}?page=1`, { token: adminToken! })
  check(`${path} garde la liste historique et renvoie des lignes complètes en mode paginé`,
    Array.isArray(legacy.body) && Array.isArray(page.body?.rows) && typeof page.body.hasNext === 'boolean'
    && page.body.rows.every((row: { id: number; articles: unknown[] }) =>
      JSON.stringify(row.articles) === JSON.stringify(legacy.body.find((full: { id: number }) => full.id === row.id)?.articles)))
}
const selections = await call('/api/ventes?selection=true', { token: adminToken! })
check('le sélecteur de vente reçoit son historique sans les lignes', Array.isArray(selections.body)
  && selections.body.some((row: { id: number; clientId: number; articles?: unknown[] }) =>
    row.id === vente.body.id && row.clientId === clientPourAvoir && row.articles === undefined))
check('un numéro de page invalide est refusé', (await call('/api/retours?page=1x', { token: adminToken! })).status === 400)

// --- Bilan -----------------------------------------------------------------
console.log(`\n${passed} reussis, ${failed} echecs`)
process.exit(failed === 0 ? 0 : 1)
