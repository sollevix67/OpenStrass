/**
 * Vue ventes au comptoir : panier, encaissement et journal des ventes.
 *
 * Branchee sur l'API (`/api/ventes`). Le panier est un état **local** tant que
 * la vente n'est pas validee : il n'a pas d'existence en base, et il ne doit
 * pas déclencher d'écriture à chaque ligne ajoutée. Seule la validation
 * finale envoie le document complet, entete et lignes, dans une transaction.
 *
 * Le total et la monnaie ne sont jamais saisis : ils sont recalcules par le
 * serveur a partir des lignes et du montant encaisse, ce qui empeche un total
 * incoherent avec le detail.
 *
 * Une vente ne peut etre enregistree que dans une **session de caisse
 * ouverte** : le serveur la refuse en 409 sinon. L'écran renvoie donc vers la
 * page Caisse plutot que de laisser l'utilisateur decouvrir le refus apres
 * avoir rempli un panier.
 */

import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { PageLayout } from '../components/PageLayout'
import { FormDialog } from '../components/FormDialog'
import { PdfPreviewDialog, type PdfPreviewRequest } from '../components/PdfPreviewDialog'
import { DataTable, type ColumnDef } from '../components/DataTable'
import { Icon } from '../components/Icon'
import { useToast } from '../components/useToast'
import { ResourceBanners } from '../components/ResourceBanners'
import { ErrorSummary } from '../components/forms/ErrorSummary'
import { FormInput, FormSelect, type FieldRegister } from '../components/forms/FormFields'
import { useResource } from '../hooks/useResource'
import { invalidateReferentials, useClientOptions } from '../hooks/useReferentials'
import { useCashSession } from '../hooks/useCashSession'
import { useRemoteValue } from '../hooks/useRemoteValue'
import { venteTotals, type TaxedLine } from '../utils/venteTotals'
import { useAuth, canWrite } from '../components/useAuth'
import { venteSchema, type DocumentLineFormValues } from '../schemas'
import { PAYMENT_MODE_OPTIONS, formatEuros } from '../options'
import type { ApiVente } from '../services/contracts'
import { api, ApiError, toErrorMessage } from '../services/api'
import { cleOperation, confirmationIncertaine } from '../services/rejeuOperation'
import { lireVenteEnCours, memoriserVenteEnCours, type VenteEnCours } from '../services/ventes'
import type { Article } from '../types'

/** Ligne du panier local. `lineId` est la cle React stable de la ligne. */
type CartLine = DocumentLineFormValues & TaxedLine & { lineId: string }

const todayIso = () => new Date().toISOString()

const byDateDesc = (rows: ApiVente[]) =>
  [...rows].sort((a, b) => b.dateVente.localeCompare(a.dateVente))

function formatLineTotal(line: CartLine): string {
  try { return formatEuros(venteTotals([line]).totalTTC) }
  catch { return 'Limite dépassée' }
}

export default function VentesComptoirView() {
  const { user } = useAuth()
  const toast = useToast()
  const catalogue = useRemoteValue<Article[]>('/articles')
  const articles = Array.isArray(catalogue.data) ? catalogue.data : []
  const taxes = useRemoteValue<Array<{ id: number; taux: number }>>('/tva')
  const clients = useClientOptions()
  const { session: cashSession, reload: reloadCashSession } = useCashSession()
  const { rows, loading, error, offline, reload, pagination } = useResource<ApiVente>({
    path: '/ventes',
    paginated: true,
    sort: byDateDesc,
  })

  const [venteEnCours, setVenteEnCours] = useState(() => user ? lireVenteEnCours(user.id) : null)
  const [cart, setCart] = useState<CartLine[]>(() => venteEnCours?.articles.map((line, index) => ({
    ...line, lineId: `${venteEnCours.cleOperation}-${index}`,
  })) ?? [])
  const [saving, setSaving] = useState(false)
  const [saleError, setSaleError] = useState<string | null>(null)
  const [selection, setSelection] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [invoicePreview, setInvoicePreview] = useState<PdfPreviewRequest | null>(null)
  const pending = useRef(false)

  const totals = useMemo(() => {
    try { return venteTotals(cart) } catch { return null }
  }, [cart])
  const { totalHT, totalTVA, totalTTC } = totals ?? { totalHT: 0, totalTVA: 0, totalTTC: 0 }

  const canEdit = canWrite(user?.role, 'caisse')

  /**
   * Le resolver depend du total calcule : la regle « montant encaisse >=
   * total » ne peut pas etre un schema statique. On garde un schema constant
   * pour les types et on appelle `venteSchema` à chaque rendu.
   */
  const form = useForm({
    resolver: zodResolver(venteSchema(totalTTC)),
    mode: 'onSubmit',
    defaultValues: {
      clientId: venteEnCours?.clientId ?? null,
      dateVente: venteEnCours?.dateVente ?? todayIso(),
      modePaiement: venteEnCours?.modePaiement ?? 'espèces',
      montantPaye: venteEnCours?.montantPaye ?? 0,
    },
  })
  const register = form.register as unknown as FieldRegister
  const busy = saving || form.formState.isSubmitting

  const modePaiement = form.watch('modePaiement')
  const montantPaye = form.watch('montantPaye') || 0
  const monnaie = modePaiement === 'espèces' ? Math.round((montantPaye - totalTTC) * 100) / 100 : 0

  const FIELD_LABELS = {
    clientId: 'Client',
    dateVente: 'Date de vente',
    modePaiement: 'Mode de paiement',
    montantPaye: 'Montant paye',
  } satisfies Record<string, string>

  function reloadData() {
    reload()
    catalogue.reload()
    taxes.reload()
  }

  /** Ajoute une ligne au panier, ou incremente si la reference est presente. */
  function addToCart(reference: string) {
    const article = articles.find((item) => item.reference === reference)
    if (!article) return
    const rate = taxes.data?.find((tax) => tax.id === article.tvaId)?.taux
    if (rate === undefined) {
      toast.error('Le taux de TVA est indisponible. Actualisez les données avant de vendre cet article.')
      return
    }

    setCart((current) => {
      const existing = current.find((line) => line.reference === article.reference)
      if (existing) {
        return current.map((line) =>
          line.reference === article.reference ? { ...line, quantite: Math.min(9999, line.quantite + 1) } : line,
        )
      }
      if (current.length >= 200) return current
      return [
        ...current,
        {
          // La cle de ligne est generee localement : elle n'est jamais envoyee
          // a l'API, qui replace chaque ligne par son rang.
          lineId: `${article.reference}-${Date.now()}`,
          reference: article.reference,
          designation: article.designation,
          quantite: 1,
          prixUnitaire: article.prixUnitaireHT,
          tauxTva: rate,
        },
      ]
    })

    setSelection('')
  }

  function updateQuantity(lineId: string, value: number) {
    setCart((current) =>
      current.map((line) => (line.lineId === lineId ? { ...line, quantite: Math.max(1, Math.min(9999, value)) } : line)),
    )
  }

  function removeLine(lineId: string) {
    setCart((current) => current.filter((line) => line.lineId !== lineId))
  }

  async function enregistrer(vente: VenteEnCours) {
    if (!user || !canEdit || pending.current) return
    pending.current = true
    setSaving(true)
    setSaleError(null)
    memoriserVenteEnCours(user.id, vente)
    try {
      const created = await api.post<ApiVente>('/ventes', vente)
      if (!Number.isInteger(created?.id) || created.id <= 0) throw new Error('La confirmation de la vente est illisible.')
      memoriserVenteEnCours(user.id, null)
      setVenteEnCours(null)
      setDialogOpen(false)
      setCart([])
      form.reset({
        clientId: null,
        dateVente: todayIso(),
        modePaiement: 'espèces',
        montantPaye: 0,
      })
      toast.success(`Vente enregistrée : ${formatEuros(created.totalTTC ?? created.totalHT)} TTC.`)
      pagination?.setPage(1)
      reload()
      invalidateReferentials(['/ventes'])
    } catch (cause) {
      // Un refus d’accès ou de quota ne confirme pas le résultat d’une vente déjà envoyée.
      const refusDefinitif = cause instanceof ApiError && [
        'VALIDATION_ERROR', 'CAISSE_FERMEE', 'CAISSE_MODIFIEE', 'TVA_MODIFIEE', 'UNKNOWN_REFERENCE', 'INVALID_PAYMENT',
      ].includes(cause.code)
      if (confirmationIncertaine(cause) || (venteEnCours && !refusDefinitif)) {
        setVenteEnCours(vente)
      } else {
        memoriserVenteEnCours(user.id, null)
        setVenteEnCours(null)
        if (cause instanceof ApiError && ['CAISSE_MODIFIEE', 'CAISSE_FERMEE'].includes(cause.code)) reloadCashSession()
      }
      setSaleError(toErrorMessage(cause))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  const submit = form.handleSubmit(async (values) => {
    if (!user || !cashSession || !cart.length || !totals || pending.current) return
    await enregistrer({
      ...values,
      cleOperation: cleOperation(),
      sessionId: cashSession.id,
      caissier: `${user.prenom} ${user.nom}`.trim(),
      monnaie: values.modePaiement === 'espèces' ? Math.max(0, Math.round((values.montantPaye - totalTTC) * 100) / 100) : 0,
      articles: cart.map(({ reference, designation, quantite, prixUnitaire, tauxTva }) => ({
        reference, designation, quantite, prixUnitaire, tauxTva,
      })),
    })
  })

  const columns: ColumnDef<ApiVente>[] = [
    {
      key: 'dateVente',
      header: 'DATE',
      sortable: true,
      sortValue: (row) => row.dateVente,
      render: (row) => new Date(row.dateVente).toLocaleString('fr-FR'),
    },
    { key: 'caissier', header: 'CAISSIER', sortable: true, sortValue: (row) => row.caissier, render: (row) => row.caissier },
    {
      key: 'articles',
      header: 'ARTICLES',
      align: 'right',
      sortValue: (row) => row.articles.length,
      render: (row) => `${row.articles.length} ligne(s)`,
    },
    {
      key: 'modePaiement',
      header: 'PAIEMENT',
      sortable: true,
      sortValue: (row) => row.modePaiement,
      render: (row) => <span className="type-badge">{row.modePaiement}</span>,
    },
    {
      key: 'totalTTC',
      header: 'TOTAL TTC',
      align: 'right',
      sortable: true,
      sortValue: (row) => row.totalTTC ?? row.totalHT,
      render: (row) => row.totalTTC == null ? <span>{formatEuros(row.totalHT)} HT (historique)</span> : <b>{formatEuros(row.totalTTC)}</b>,
    },
    {
      key: 'actions',
      header: 'FACTURE',
      align: 'center',
      render: ({ id }) => {
        const numero = String(id).padStart(6, '0')
        return <button
          type="button"
          className="secondary-button small"
          aria-haspopup="dialog"
          aria-label={`Voir la facture ${numero}`}
          onClick={() => setInvoicePreview({
            title: `Facture n° ${numero}`,
            filename: `facture-${id}.pdf`,
            loadFile: (signal) => api.getPdf(`/ventes/${id}/facture`, { signal }),
          })}
        >Voir la facture</button>
      },
    },
  ]

  return (
    <PageLayout
      eyebrow="VENTES COMPTOIR"
      title="Ventes au comptoir"
      description="Enregistrez les ventes au comptoir."
      actions={
        <>
        <button type="button" className="secondary-button" onClick={reloadData} disabled={loading || catalogue.loading || taxes.loading || busy}>
          <Icon name="rotate-ccw" size="sm" /> Actualiser
        </button>
        {canEdit && <button type="button" className="primary-button" disabled={(!cashSession && !venteEnCours) || busy} aria-haspopup="dialog" onClick={() => setDialogOpen(true)}><Icon name="plus" size="sm" /> {cart.length ? 'Reprendre la vente' : 'Nouvelle vente'}</button>}
        </>
      }
    >
      <ResourceBanners
        error={dialogOpen && (cashSession || venteEnCours) ? null : saleError ?? error}
        offline={offline}
        readOnly={canEdit ? null : 'La saisie des ventes est reservee a la caisse. Consultez le journal ci-dessous.'}
        resource="ventes"
      />

      {canEdit && cashSession === null && (
        <p className="info-banner" role="note">
          <Icon name="alert" size="sm" /> Aucune caisse ouverte : le serveur refusera
          d'enregistrer une vente. <Link to="/caisse">Ouvrir la caisse</Link> pour continuer.
        </p>
      )}

      {cart.length > 0 && <p className="info-banner">Vente en préparation : {cart.length} ligne(s), {formatEuros(totalTTC)} TTC.</p>}
      {!totals && <p className="error-banner" role="alert">Le montant du panier dépasse la limite autorisée.</p>}
      {taxes.error && <p className="error-banner" role="alert">TVA indisponible : {taxes.error} <button type="button" onClick={taxes.reload}>Actualiser la TVA</button></p>}
      <FormDialog open={dialogOpen && canEdit && (cashSession !== null || venteEnCours !== null)} title="Vente en cours" size="wide" busy={busy} onClose={() => setDialogOpen(false)} cancelLabel="Fermer et garder le panier">
        <ResourceBanners error={saleError} offline={offline} readOnly={null} resource="ventes" />
        {venteEnCours && <p className="info-banner" role="status">Confirmation en attente. Vérifiez cette vente avant un nouvel encaissement.</p>}
        <form onSubmit={venteEnCours ? (event) => {
          event.preventDefault()
          void enregistrer(venteEnCours)
        } : submit} noValidate>
          <fieldset className="form-dialog-fields" disabled={venteEnCours !== null}>
          <ErrorSummary errors={form.formState.errors} labels={FIELD_LABELS} />

          <div className="form-grid-2">
            <FormSelect
              label="Client"
              name="clientId"
              valueAsNumber
              options={clients.map((client) => ({
                value: String(client.id),
                label: `${client.numeroClient} - ${client.nom} ${client.prenom}`,
              }))}
              register={register}
              error={form.formState.errors.clientId?.message}
              placeholder="Client de passage (facultatif)"
            />
            <FormInput
              label="Date"
              name="dateVente"
              type="date"
              register={register}
              error={form.formState.errors.dateVente?.message}
              required
            />
            <FormSelect
              label="Mode de paiement"
              name="modePaiement"
              options={PAYMENT_MODE_OPTIONS}
              register={register}
              error={form.formState.errors.modePaiement?.message}
              placeholder={null}
              required
            />
          </div>

          <h3 className="sub-heading">Ajouter un article du catalogue</h3>
          {catalogue.loading ? (
            <p role="status">Chargement du catalogue…</p>
          ) : catalogue.error ? (
            <p className="error-banner" role="alert">
              Catalogue indisponible. {catalogue.error}{' '}
              <button type="button" className="secondary-button small" onClick={catalogue.reload}>Recharger le catalogue</button>
            </p>
          ) : (
            <div className="filter-bar">
              <FormSelect
                label="Article"
                name="catalogueSelection"
                value={selection}
                options={articles.map((article) => ({
                  value: article.reference,
                  label: `${article.reference} - ${article.designation}`,
                }))}
                onChange={(_name, value) => {
                  setSelection(value)
                  addToCart(value)
                }}
                placeholder={articles.length ? 'Rechercher une référence…' : 'Catalogue vide'}
              />
            </div>
          )}

          <h3 className="sub-heading">Articles vendus</h3>
          {cart.length === 0 && (
            <p className="empty-state">Le panier est vide.</p>
          )}

          {cart.map((line) => (
            <div key={line.lineId} className="reception-article">
              <div className="form-grid-3">
                <div className="form-group">
                  <label>Reference</label>
                  <span className="static-value">{line.reference}</span>
                </div>
                <div className="form-group">
                  <label>Designation</label>
                  <span className="static-value">{line.designation}</span>
                </div>
                <div className="form-group">
                  <label>Prix unitaire HT</label>
                  <span className="static-value">{formatEuros(line.prixUnitaire)}</span>
                </div>
                <div className="form-group">
                  <label htmlFor={`quantite-${line.lineId}`}>Quantite</label>
                  <input
                    id={`quantite-${line.lineId}`}
                    type="number"
                    min="1"
                    max="9999"
                    value={line.quantite}
                    onChange={(event) => {
                      const value = Number.parseInt(event.target.value, 10)
                      updateQuantity(line.lineId, Number.isNaN(value) ? 1 : value)
                    }}
                  />
                </div>
                <div className="form-group">
                  <label>Montant TTC (TVA {line.tauxTva} %)</label>
                  <span className="static-value">{formatLineTotal(line)}</span>
                </div>
              </div>
              <button
                type="button"
                className="action-btn delete"
                onClick={() => removeLine(line.lineId)}
                aria-label={`Retirer ${line.reference} du panier`}
              >
                <Icon name="close" size="sm" />
              </button>
            </div>
          ))}

          <div className="vente-total">
            <div>
              <strong>Total HT : {formatEuros(totalHT)}</strong>
              <p>TVA : {formatEuros(totalTVA)}</p>
              <strong>Total TTC : {formatEuros(totalTTC)}</strong>
            </div>
            <div className="form-group">
              <label htmlFor="montantPaye">Montant encaisse</label>
              <input
                id="montantPaye"
                type="number"
                step="0.01"
                min="0"
                value={Number.isFinite(montantPaye) ? montantPaye : 0}
                onChange={(event) => {
                  const value = event.target.value
                  form.setValue('montantPaye', value === '' ? 0 : Number.parseFloat(value))
                }}
                placeholder={totalTTC.toFixed(2)}
                aria-invalid={form.formState.errors.montantPaye ? true : undefined}
                aria-describedby={form.formState.errors.montantPaye ? 'montantPaye-error' : undefined}
              />
              {form.formState.errors.montantPaye && (
                <small id="montantPaye-error" className="form-error-text" role="alert">
                  {form.formState.errors.montantPaye.message}
                </small>
              )}
            </div>
            {monnaie > 0 && <div><strong>Monnaie : {formatEuros(monnaie)}</strong></div>}
          </div>

          </fieldset>
          <div className="form-actions">
            <button
              type="submit"
              className="primary-button"
              disabled={busy || (!venteEnCours && (cart.length === 0 || !totals || modePaiement === undefined))}
              title={cart.length === 0 ? 'Ajoutez au moins un article' : undefined}
            >
              <Icon name="check" size="sm" /> {venteEnCours ? 'Vérifier la vente' : 'Valider la vente'}
            </button>
            {!venteEnCours && cart.length > 0 && (
              <button type="button" className="secondary-button" onClick={() => setCart([])}>
                Vider le panier
              </button>
            )}
          </div>
        </form>
      </FormDialog>

      <DataTable
        columns={columns}
        rows={rows}
        pagination={pagination}
        rowKey={(row) => String(row.id)}
        caption="Journal des ventes au comptoir"
        loading={loading}
        emptyMessage="Aucune vente enregistree."
        defaultSort={{ key: 'dateVente', direction: 'desc' }}
      />
      {invoicePreview && <PdfPreviewDialog {...invoicePreview} onClose={() => setInvoicePreview(null)} />}
    </PageLayout>
  )
}
