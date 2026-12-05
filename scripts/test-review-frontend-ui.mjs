/** Régressions des réceptions, du tableau de bord, du catalogue et de la caisse avec Chromium et API simulée.
 * npm run build puis node scripts/test-review-frontend-ui.mjs
 * --development teste seulement Vite/StrictMode ; --production teste le build.
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer, preview } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const output = resolve(process.env.REVIEW_UI_OUTPUT ?? 'specs/screenshots/revue-correctifs-frontend')
const checks = [], errors = []
const modes = process.argv.includes('--development') ? ['development']
  : process.argv.includes('--production') ? ['production'] : ['development', 'production']
let browser, server, mode, base
const check = (condition, label) => { assert.ok(condition, label); checks.push(`${mode} : ${label}`) }
const waitFor = async (condition) => {
  const deadline = Date.now() + 10000
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'La condition attendue doit être remplie en dix secondes')
    await new Promise((done) => setTimeout(done, 20))
  }
}
const snapshot = (dialog) => dialog.locator('input, select, textarea').evaluateAll((nodes) => nodes.map((node) => [node.name || node.id, node.value, node.checked]))

async function setup(path, overrides = {}, preparePage) {
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
  const article = { reference: 'REV-1', designation: 'Article initial', category: 'freins', sousCategorieId: null, prixUnitaireHT: 12.5, prixUnitaireTTC: 15, quantite: 10, minimum: 2, emplacement: null, description: null, tvaId: 1, ean13: null, delaiDisponibilite: 0, forcerSurCommande: false }
  const client = { id: 1, numeroClient: '000001', nom: 'Client', prenom: 'Revue', type: 'particulier', adresse: '1 rue du Dépôt', ville: 'Strasbourg', codePostal: '67000', secteurId: null }
  const state = {
    article, clients: [client], receptions: [], writes: [], clientReads: 0, clientResponses: [], movementReads: 0,
    dashboardReads: 0, anonymous: false,
    clientsGate: null, failClients: false, failMovements: false, failWrite: true,
    fournisseurs: [], failSuppliers: false, failDashboard: false,
    dashboard: { stockValue: 0, references: 1, lowStock: 0, pendingOrders: 0, lowStockItems: [], activity: [] },
    movements: [], session: { id: 17, utilisateurId: 7, caissier: 'Camille Test', statut: 'ouverte', fondsCaisse: 100, totalEspeces: 0, totalCartes: 0, totalCheques: 0, nombreVentes: 0, openedAt: '2026-11-14T08:00:00Z' }, ...overrides,
  }
  await context.route('**/api/**', async (route) => {
    const request = route.request(), url = new URL(request.url()), requestPath = url.pathname
    if (request.method() === 'GET') {
      if (requestPath === '/api/auth/me' && state.anonymous) return route.fulfill({ status: 401, json: { error: 'UNAUTHENTICATED' } })
      if (requestPath === '/api/dashboard') state.dashboardReads++
      if ((requestPath === '/api/fournisseurs' && state.failSuppliers) || (requestPath === '/api/dashboard' && state.failDashboard)) {
        return route.fulfill({ status: 503, json: { error: 'DATABASE_UNAVAILABLE', message: 'Base indisponible.' } })
      }
      if (requestPath === '/api/clients') {
        state.clientReads++
        const rows = structuredClone(state.clients)
        if (state.clientsGate) await state.clientsGate
        if (state.failClients) return route.fulfill({ status: 503, json: { error: 'DATABASE_UNAVAILABLE' } })
        return route.fulfill({ status: 200, json: rows })
      }
      if (requestPath === '/api/caisse/17/mouvements') {
        state.movementReads++
        if (state.failMovements) return route.fulfill({ status: 503, json: { error: 'DATABASE_UNAVAILABLE' } })
      }
      const json = requestPath === '/api/auth/me' ? { user: { id: 7, prenom: 'Camille', nom: 'Test', role: 'admin', email: 'revue@example.test' }, csrfToken: 'revue-fixture' }
        : requestPath === '/api/dashboard' ? state.dashboard
        : requestPath === '/api/fournisseurs' ? state.fournisseurs
        : requestPath === '/api/articles' ? [article]
        : requestPath === '/api/categories' ? [{ id: 1, code: 'freins', libelle: 'Freins', actif: true }]
        : requestPath === '/api/tva' ? [{ id: 1, taux: 20, libelle: '20 %', actif: true }]
        : requestPath === '/api/receptions' ? state.receptions
        : requestPath === '/api/caisse/actuelle' ? state.session
        : requestPath === '/api/caisse/configuration' ? { maxFondsCaisse: 10000 }
        : requestPath === '/api/caisse/17/mouvements' ? state.movements : []
      return route.fulfill({ status: 200, json })
    }
    assert.equal(request.headers()['x-csrf-token'], 'revue-fixture')
    const body = request.method() === 'DELETE' ? null : request.postDataJSON()
    state.writes.push({ path: requestPath, method: request.method(), body })
    if (state.failWrite) return route.fulfill({ status: 503, json: { error: 'DATABASE_UNAVAILABLE', message: 'Base indisponible.' } })
    if (request.method() === 'POST' && requestPath === '/api/clients') {
      const result = { ...body, id: 2, numeroClient: '000002' }
      state.clients.push(result)
      return route.fulfill({ status: 201, json: result })
    }
    if (requestPath === '/api/receptions') {
      const articles = body.articles.map((line) => ({ ...line, montant: line.quantite * line.prixUnitaire }))
      const result = { id: 25, ...body, articles, totalHT: articles.reduce((sum, line) => sum + line.montant, 0) }
      state.receptions.push(result)
      return route.fulfill({ status: 201, json: result })
    }
    Object.assign(article, body)
    return route.fulfill({ status: 200, json: article })
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/clients') state.clientResponses.push(response)
  })
  await preparePage?.(page)
  await page.goto(base + path)
  return { context, page, state }
}

try {
  await mkdir(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  for (mode of modes) {
    if (mode === 'development') {
      server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false } })
      await server.listen()
    } else server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
    base = `http://127.0.0.1:${server.httpServer.address().port}`

    {
      const supplier = 'Pièces du Rhin'
      const { context, page, state } = await setup('/receptions', { failSuppliers: true })
      await page.getByRole('button', { name: 'Nouvelle réception', exact: true }).click()
      const dialog = page.locator('dialog.reception-modal')
      const select = dialog.getByRole('combobox', { name: 'Fournisseur', exact: true })
      const submit = dialog.getByRole('button', { name: 'Enregistrer la réception', exact: true })
      const retry = dialog.getByRole('button', { name: 'Actualiser les fournisseurs' })
      await dialog.getByRole('alert').filter({ hasText: 'Annuaire fournisseurs indisponible' }).waitFor()
      check(await submit.isDisabled() && await select.locator('option').count() === 1, 'Réception : annuaire indisponible, aucun choix fictif')
      state.failSuppliers = false
      state.fournisseurs = [{ id: 17, nom: 'Fiche archivée', actif: false }]
      await retry.click()
      await dialog.getByText(/Aucun fournisseur actif/).waitFor()
      check(await submit.isDisabled(), 'Réception : annuaire sans fournisseur actif signalé')
      state.fournisseurs.push({ id: 18, nom: supplier, actif: true })
      await retry.click()
      await select.selectOption(supplier)
      check(await select.locator('option').count() === 2, 'Réception : seul le nouveau fournisseur actif est proposé')
      await dialog.locator('[name="dateReception"]').fill('2026-11-14')
      await dialog.locator('[name="articles.0.reference"]').fill('REV-1')
      await dialog.locator('[name="articles.0.designation"]').fill('Réception conservée')
      await dialog.locator('[name="articles.0.quantite"]').fill('2')
      await dialog.locator('[name="articles.0.prixUnitaire"]').fill('12.50')
      const before = await snapshot(dialog)
      await dialog.getByRole('button', { name: 'Enregistrer la réception', exact: true }).click()
      await dialog.getByRole('alert').waitFor()
      check(await dialog.isVisible(), 'R07 réception refusée : dialogue conservé')
      check(JSON.stringify(before) === JSON.stringify(await snapshot(dialog)), 'R07 réception refusée : toute la saisie conservée')
      check(await page.locator('.toast-success').count() === 0 && await page.locator('tbody').getByText(supplier).count() === 0, 'R07 réception refusée : aucun faux succès ni ligne locale')
      await page.screenshot({ path: resolve(output, `reception-refus-${mode}.png`) })
      state.failWrite = false
      await dialog.getByRole('button', { name: 'Enregistrer la réception', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.locator('.toast-success').waitFor()
      check(state.writes.length === 2 && state.receptions.length === 1 && state.receptions[0].totalHT === 25, 'R07 réception : nouvelle tentative confirmée par API et total serveur')
      check(state.receptions[0].fournisseur === supplier, 'Réception : le nom choisi dans l’annuaire figure dans le document')
      await page.locator('.toast-success .toast-close').click()
      state.failWrite = true
      await page.getByRole('button', { name: 'Supprimer la reception du 2026-11-14', exact: true }).click()
      await page.locator('dialog.confirm-modal').getByRole('button', { name: 'Supprimer', exact: true }).click()
      await page.getByRole('alert').waitFor()
      check(await page.locator('tbody').getByText(supplier).count() === 1 && await page.locator('.toast-success').count() === 0, 'R07 suppression réception refusée : historique conservé')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/')
      const cards = page.getByRole('region', { name: 'Indicateurs du dépôt' })
      const orders = cards.locator('article').filter({ hasText: 'Commandes en cours' }).locator('strong')
      const refresh = page.getByRole('button', { name: 'Actualiser', exact: true })
      await orders.getByText('0', { exact: true }).waitFor()
      check(!/mois dernier|préparer|preparer|Action requise/i.test(await cards.innerText()), 'Tableau de bord : aucune tendance ni tâche fictive')
      check(await page.locator('.nav-badge').count() === 0, 'Tableau de bord : aucune alerte de stock à zéro')
      Object.assign(state.dashboard, {
        pendingOrders: 7, lowStock: 1,
        lowStockItems: [{ reference: 'REV-1', label: 'Article au seuil', quantity: 0, minimum: 0, location: 'A01' }],
      })
      await refresh.click()
      await orders.getByText('7', { exact: true }).waitFor()
      await page.getByText('Article au seuil', { exact: true }).waitFor()
      check(await page.locator('.nav-badge').innerText() === '1', 'Tableau de bord : le badge suit les alertes servies')
      state.failDashboard = true
      await refresh.click()
      await page.getByRole('alert').waitFor()
      check((await cards.locator('strong').allTextContents()).every((value) => value === '—'), 'Tableau de bord : une panne laisse les compteurs indéterminés')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/', { anonymous: true }, (page) => page.clock.install())
      await page.getByRole('heading', { name: 'Connexion au depot' }).waitFor()
      await page.clock.fastForward(61_000)
      check(state.dashboardReads === 0, 'Tableau de bord : aucune lecture sur la connexion')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/', {}, async (page) => {
        await page.clock.install()
        await page.addInitScript(() => {
          let visibility = 'visible'
          Object.defineProperty(document, 'visibilityState', { get: () => visibility })
          window.setDashboardVisibility = (value) => {
            visibility = value
            document.dispatchEvent(new Event('visibilitychange'))
          }
        })
      })
      await page.getByRole('button', { name: 'Actualiser', exact: true }).waitFor()
      const reads = state.dashboardReads
      await page.evaluate(() => window.setDashboardVisibility('hidden'))
      await page.clock.fastForward(121_000)
      check(state.dashboardReads === reads, 'Tableau de bord : aucun sondage dans un onglet masqué')
      await page.evaluate(() => window.setDashboardVisibility('visible'))
      await waitFor(() => state.dashboardReads > reads)
      check(state.dashboardReads === reads + 1, 'Tableau de bord : une actualisation au retour de l’onglet visible')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/catalogue')
      await page.getByRole('button', { name: 'Modifier REV-1', exact: true }).click()
      const dialog = page.locator('dialog.article-modal')
      await dialog.locator('[name="designation"]').fill('Article modifié')
      const before = await snapshot(dialog)
      await dialog.getByRole('button', { name: "Enregistrer l'article", exact: true }).click()
      await dialog.getByRole('alert').waitFor()
      check(await dialog.isVisible() && JSON.stringify(before) === JSON.stringify(await snapshot(dialog)), 'R07 catalogue PUT refusé : dialogue et saisie conservés')
      check(await page.locator('.toast-success').count() === 0 && await page.locator('tbody').getByText('Article initial', { exact: true }).count() === 1, 'R07 catalogue PUT refusé : article serveur intact, aucun faux succès')
      await page.screenshot({ path: resolve(output, `catalogue-refus-${mode}.png`) })
      state.failWrite = false
      await dialog.getByRole('button', { name: 'Actualiser la connexion', exact: true }).click()
      const submit = dialog.getByRole('button', { name: "Enregistrer l'article", exact: true })
      await submit.waitFor()
      await page.waitForFunction(() => !document.querySelector('dialog.article-modal button[type="submit"]').disabled)
      check(JSON.stringify(before) === JSON.stringify(await snapshot(dialog)), 'R07 catalogue : actualisation sans perte de saisie')
      await submit.click()
      await dialog.waitFor({ state: 'hidden' })
      check(state.writes.length === 2 && state.article.designation === 'Article modifié', 'R07 catalogue : nouvelle tentative confirmée par API')
      await page.locator('.toast-success .toast-close').click()
      state.failWrite = true
      await page.getByRole('button', { name: 'Supprimer REV-1', exact: true }).click()
      await page.locator('dialog.confirm-modal').getByRole('button', { name: 'Supprimer', exact: true }).click()
      await page.getByRole('alert').waitFor()
      check(await page.getByRole('button', { name: 'Modifier REV-1', exact: true }).count() === 1 && await page.locator('.toast-success').count() === 0, 'R07 suppression catalogue refusée : article conservé')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/catalogue')
      await page.getByRole('button', { name: 'Nouvel article', exact: true }).click()
      const dialog = page.locator('dialog.article-modal')
      await dialog.locator('[name="reference"]').fill('NEW-REV')
      await dialog.locator('[name="designation"]').fill('Nouvel article conservé')
      await dialog.locator('[name="category"]').selectOption('freins')
      await dialog.locator('[name="prixUnitaireHT"]').fill('10')
      const before = await snapshot(dialog)
      await dialog.getByRole('button', { name: "Créer l'article", exact: true }).click()
      await dialog.getByRole('alert').waitFor()
      check(await dialog.isVisible() && JSON.stringify(before) === JSON.stringify(await snapshot(dialog)), 'R07 catalogue POST refusé : dialogue et saisie conservés')
      check(state.writes.length === 1 && state.writes[0].method === 'POST' && await page.locator('.toast-success').count() === 0 && await page.locator('tbody').getByText('NEW-REV', { exact: true }).count() === 0, 'R07 catalogue POST refusé : aucun article local ni faux succès')
      await context.close()
    }

    {
      let releaseClients
      const clientsGate = new Promise((resolve) => { releaseClients = resolve })
      const { context, page, state } = await setup('/commandes-clients', { clientsGate })
      await page.getByRole('button', { name: 'Nouvelle commande', exact: true }).waitFor()
      await waitFor(() => state.clientReads > 0)
      await page.getByRole('link', { name: 'Retours', exact: true }).click()
      await page.getByRole('button', { name: 'Nouveau retour', exact: true }).click()
      releaseClients()
      await page.locator('dialog [name="clientId"] option[value="1"]').waitFor({ state: 'attached' })
      check(state.clientReads === 1, 'R10 StrictMode et navigation pendant chargement : une requête partagée, client disponible')
      await page.keyboard.press('Escape')
      await page.getByRole('link', { name: 'Commandes clients', exact: true }).click()
      await page.getByRole('button', { name: 'Nouvelle commande', exact: true }).click()
      await page.locator('dialog [name="clientId"] option[value="1"]').waitFor({ state: 'attached' })
      check(state.clientReads === 1, 'R10 référentiel valide réutilisé au remontage')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/commandes-clients', { failClients: true })
      await page.getByRole('button', { name: 'Nouvelle commande', exact: true }).waitFor()
      await waitFor(() => state.clientResponses.length > 0)
      // Attendre que l'échec ait réellement été traité avant le remontage.
      await state.clientResponses[0].finished()
      await page.evaluate(() => new Promise(requestAnimationFrame))
      state.failClients = false
      await page.getByRole('link', { name: 'Retours', exact: true }).click()
      await page.getByRole('button', { name: 'Nouveau retour', exact: true }).click()
      await page.locator('dialog [name="clientId"] option[value="1"]').waitFor({ state: 'attached' })
      check(state.clientReads === 2, 'R10 échec de référentiel : aucune liste vide mise en cache, nouvelle tentative au remontage')
      await context.close()
    }

    {
      const { context, page, state } = await setup('/commandes-clients', { failWrite: false })
      let releaseClients
      try {
        await page.getByRole('button', { name: 'Nouvelle commande', exact: true }).click()
        await page.locator('dialog [name="clientId"] option[value="1"]').waitFor({ state: 'attached' })
        await page.keyboard.press('Escape')
        const reads = state.clientReads
        state.clientsGate = new Promise((resolve) => { releaseClients = resolve })
        await page.getByRole('link', { name: 'Clients', exact: true }).click()
        await waitFor(() => state.clientReads > reads)
        await page.getByRole('button', { name: 'Nouveau client', exact: true }).click()
        const fields = {
          nom: 'Durand', prenom: 'Roxane', telephone: '0388000002', email: 'roxane@example.test',
          adresse: '2 rue des Artisans', ville: 'Colmar', codePostal: '68000',
        }
        for (const [name, value] of Object.entries(fields)) await page.locator(`dialog [name="${name}"]`).fill(value)
        state.clientsGate = null
        await page.getByRole('button', { name: 'Ajouter le client', exact: true }).click()
        await page.locator('dialog.client-modal').waitFor({ state: 'hidden' })
        const client = page.getByRole('cell', { name: '000002', exact: true })
        await client.waitFor()
        releaseClients()
        await waitFor(() => state.clientReads > reads + 1)
        await page.getByRole('cell', { name: '000001', exact: true }).waitFor()
        check(await client.isVisible(), 'Clients : une lecture tardive laisse visible la création confirmée')
        await page.getByRole('link', { name: 'Commandes clients', exact: true }).click()
        await page.getByRole('button', { name: 'Nouvelle commande', exact: true }).click()
        await page.locator('dialog [name="clientId"] option[value="2"]').waitFor({ state: 'attached' })
        check(state.clients.length === 2, 'Commandes : le client créé apparaît sans rechargement de la page')
      } finally {
        releaseClients?.()
        await context.close()
      }
    }

    {
      const { context, page, state } = await setup('/caisse')
      const refresh = page.getByRole('button', { name: 'Actualiser', exact: true }).and(page.locator('.secondary-button'))
      await page.getByText('Aucun mouvement enregistré.', { exact: true }).waitFor()
      await page.waitForFunction(() => ![...document.querySelectorAll('button.secondary-button')].find((node) => node.textContent.trim() === 'Actualiser').disabled)
      const initialReads = state.movementReads
      state.movements.push({ id: 1, sessionId: 17, type: 'encaissement', montant: 10, venteId: 1, libelle: 'Vente après chargement', createdAt: '2026-11-14T10:00:00Z' })
      state.session.totalEspeces = 10
      await refresh.click()
      await page.getByText('Vente après chargement', { exact: true }).waitFor()
      check(state.movementReads === initialReads + 1, 'R11 Actualiser recharge le journal de la même session')
      state.failMovements = true
      await refresh.click()
      await page.getByRole('alert').waitFor()
      check(await page.getByText('Vente après chargement', { exact: true }).isVisible(), 'R11 panne journal signalée et dernière lecture conservée')
      state.failMovements = false
      await refresh.click()
      await page.getByRole('alert').waitFor({ state: 'hidden' })
      check(state.movementReads === initialReads + 3, 'R11 journal rechargeable après panne')
      await context.close()
    }
    await server.close()
    server = null
  }
  check(errors.length === 0, 'aucune erreur JavaScript')
  await writeFile(resolve(output, 'verification.json'), JSON.stringify({ date: new Date().toISOString().slice(0, 10), api: 'simulated', modes, checks, errors }, null, 2) + '\n')
  console.log(`${checks.length} contrôles frontend réussis (${modes.join(', ')}).`)
} finally {
  if (browser) await browser.close()
  if (server) await server.close()
}
