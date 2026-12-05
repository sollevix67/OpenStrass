/**
 * Vue receptions : saisie des articles recus et historique.
 *
 * Branchee sur l'API (`/api/receptions`). Le formulaire en fenêtre modale suit le meme patron que
 * le catalogue : React Hook Form + Zod + `useFieldArray`, resume d'erreurs
 * focusable, et suppression confirmee par `ConfirmDialog`.
 *
 * Les lignes sont ecrites dans la meme transaction que l'entete par le
 * repository : une reception sans ses lignes laisse la base intacte. Le total
 * n'est jamais saisi, il est recalcule par le serveur a partir des lignes.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { zodResolver } from '@hookform/resolvers/zod'
import { useFieldArray, useForm } from 'react-hook-form'
import { PageLayout } from '../components/PageLayout'
import { DataTable, type ColumnDef } from '../components/DataTable'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { useConfirm } from '../components/useConfirm'
import { useToast } from '../components/useToast'
import { Icon } from '../components/Icon'
import { ResourceBanners } from '../components/ResourceBanners'
import { FormInput, FormSelect, type FieldRegister } from '../components/forms/FormFields'
import { useResource } from '../hooks/useResource'
import { useRemoteValue } from '../hooks/useRemoteValue'
import { useAuth, canWrite } from '../components/useAuth'
import { receptionSchema, type ReceptionFormValues, type DocumentLineFormValues } from '../schemas'
import { formatEuros, today } from '../options'
import type { ApiFournisseur, ApiReception } from '../services/contracts'

/** Ligne vide : jamais de champ `undefined` dans un `useFieldArray`. */
const EMPTY_LINE: DocumentLineFormValues = { reference: '', designation: '', quantite: 1, prixUnitaire: 0 }

const EMPTY_RECEPTION: ReceptionFormValues = {
  fournisseur: '',
  dateReception: today(),
  notes: '',
  articles: [EMPTY_LINE],
}

const byDateDesc = (rows: ApiReception[]) =>
  [...rows].sort((a, b) => b.dateReception.localeCompare(a.dateReception))

export default function ReceptionsView() {
  const { user } = useAuth()
  const toast = useToast()
  const { dialogProps, confirm } = useConfirm()
  const { rows, loading, saving, error, offline, reload, create, remove, pagination } = useResource<ApiReception>({
    path: '/receptions',
    paginated: true,
    sort: byDateDesc,
  })
  const suppliers = useRemoteValue<ApiFournisseur[]>('/fournisseurs')
  const supplierOptions = (suppliers.data ?? [])
    .filter((supplier) => supplier.actif)
    .map(({ nom }) => ({ value: nom, label: nom }))

  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    setFocus,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ReceptionFormValues>({
    resolver: zodResolver(receptionSchema) as any,
    mode: 'onSubmit',
    defaultValues: EMPTY_RECEPTION,
  })
  const [dialogOpen, setDialogOpen] = useState(false)
  const [submitFailed, setSubmitFailed] = useState(false)
  const receptionDialogRef = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)

  /**
   * `useFieldArray` gere les cles de ligne et l'insertion/suppression. La cle
   * qu'il genere (`field.id`) est stable entre deux rendus : c'est elle qui
   * évite qu'une ligne d'erreur se déplace quand on saisit une quantité.
   */
  const { fields, append, remove: removeLine } = useFieldArray({ control, name: 'articles' })

  // `register` est type sur les noms de champs du formulaire ; on l'elargit
  // pour nos composants generiques (le nom reste identique a l'attribut name).
  const reg = register as unknown as FieldRegister

  const watchedArticles = watch('articles')
  const totalHT = (watchedArticles ?? []).reduce(
    (sum, line) => sum + (line.quantite || 0) * (line.prixUnitaire || 0),
    0,
  )

  const canEdit = canWrite(user?.role, 'depot')
  const busy = saving || isSubmitting

  useEffect(() => {
    const dialog = receptionDialogRef.current
    if (!dialogOpen || !canEdit || !dialog) return

    const trigger = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    dialog.showModal()
    setFocus('fournisseur')
    document.body.style.overflow = 'hidden'

    return () => {
      dialog.close()
      document.body.style.overflow = previousOverflow
      if (trigger?.isConnected) trigger.focus()
    }
  }, [dialogOpen, canEdit, setFocus])

  function openReceptionDialog() {
    if (!canEdit || busy || pending.current) return
    reset({ ...EMPTY_RECEPTION, dateReception: today() })
    setSubmitFailed(false)
    setDialogOpen(true)
  }

  const closeReceptionDialog = useCallback(() => {
    if (busy || pending.current) return
    setDialogOpen(false)
    reset(EMPTY_RECEPTION)
    setSubmitFailed(false)
  }, [busy, reset])

  useEffect(() => {
    if (!dialogOpen) return
    // Compatibilité avec les aperçus relayant keydown sans cancel natif.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeReceptionDialog()
    }
    document.addEventListener('keydown', onEscape, true)
    return () => document.removeEventListener('keydown', onEscape, true)
  }, [dialogOpen, closeReceptionDialog])

  const onSubmit = handleSubmit(async (values) => {
    if (!canEdit || saving || pending.current || suppliers.loading) return
    if (!supplierOptions.some((option) => option.value === values.fournisseur)) {
      setError('fournisseur', { message: 'Sélectionnez un fournisseur actif dans l’annuaire.' }, { shouldFocus: true })
      return
    }
    pending.current = true
    setSubmitFailed(false)
    try {
      const created = await create({
        fournisseur: values.fournisseur,
        dateReception: values.dateReception,
        notes: values.notes,
        articles: values.articles,
      })
      if (created === null) {
        setSubmitFailed(true)
        return
      }
      setDialogOpen(false)
      reset(EMPTY_RECEPTION)
      toast.success(
        `Reception enregistree (${created.articles.length} ligne(s), ${formatEuros(created.totalHT)} HT).`,
      )
    } finally {
      pending.current = false
    }
  })

  const handleDeleteHistory = (reception: ApiReception) => {
    confirm(
      `Supprimer la reception du ${reception.dateReception} ?`,
      <>
        La reception chez <strong>{reception.fournisseur}</strong> ({reception.articles.length}
        ligne(s), {formatEuros(reception.totalHT)}) sera retirees de l'historique.
      </>,
      () => {
        void remove(reception.id).then((deleted) => {
          if (deleted) toast.success('Reception supprimee de l\'historique.')
        })
      },
    )
  }

  const columns: ColumnDef<ApiReception>[] = [
    {
      key: 'fournisseur',
      header: 'FOURNISSEUR',
      sortable: true,
      sortValue: (row) => row.fournisseur,
      render: (row) => <><b>{row.fournisseur}</b>{row.commandeFournisseurId != null && <small className="form-hint">
        {canEdit ? <Link className="text-button" to={`/commandes-fournisseurs?vue=commandes&commande=${row.commandeFournisseurId}`}>Commande fournisseur n° {row.commandeFournisseurId}</Link>
          : <>Commande fournisseur n° {row.commandeFournisseurId}</>}
      </small>}</>,
    },
    {
      key: 'dateReception',
      header: 'DATE',
      sortable: true,
      sortValue: (row) => row.dateReception,
      render: (row) => row.dateReception,
    },
    {
      key: 'articles',
      header: 'ARTICLES',
      align: 'right',
      sortValue: (row) => row.articles.length,
      render: (row) => <>{row.articles.length} ligne(s){row.commandeFournisseurId != null && <small className="form-hint">
        {row.articles.reduce((somme, line) => somme + (line.quantiteAttribuee ?? 0), 0)} unité(s) attribuée(s) aux clients
      </small>}</>,
    },
    {
      key: 'totalHT',
      header: 'TOTAL HT',
      align: 'right',
      sortable: true,
      sortValue: (row) => row.totalHT,
      render: (row) => <b>{formatEuros(row.totalHT)}</b>,
    },
    {
      key: 'actions',
      header: 'ACTIONS',
      width: '60px',
      render: (row) =>
        canEdit && row.commandeFournisseurId == null ? (
          <button
            type="button"
            className="action-btn delete"
            onClick={() => handleDeleteHistory(row)}
            disabled={saving}
            title="Supprimer"
            aria-label={`Supprimer la reception du ${row.dateReception}`}
          >
            <Icon name="trash" size="sm" />
          </button>
        ) : null,
    },
  ]

  return (
    <PageLayout
      eyebrow="RECEPTIONS"
      title="Réceptions fournisseurs"
      description="Consultez l'historique et enregistrez les articles reçus de vos fournisseurs."
      actions={
        <>
          <button type="button" className="secondary-button" onClick={() => {
            reload()
            suppliers.reload()
          }} disabled={loading || suppliers.loading}>
            <Icon name="rotate-ccw" size="sm" /> Actualiser
          </button>
          {canEdit && (
            <Link className="secondary-button" to="/commandes-fournisseurs?vue=commandes">Réceptionner une commande</Link>
          )}
          {canEdit && (
            <button type="button" className="primary-button" onClick={openReceptionDialog} disabled={busy} aria-haspopup="dialog">
              <Icon name="plus" size="sm" /> Nouvelle réception
            </button>
          )}
        </>
      }
    >
      <ResourceBanners
        error={dialogOpen ? null : error}
        offline={!dialogOpen && offline}
        readOnly={canEdit ? null : 'La saisie des receptions est reservee au depot. Consultez l\'historique ci-dessous.'}
        resource="receptions"
      />

      {canEdit && (
        <dialog
          closedby="closerequest"
          ref={receptionDialogRef}
          className="modal reception-modal"
          aria-labelledby="reception-dialog-title"
          onKeyDown={(event) => {
            if (event.key !== 'Tab') return
            const controls = event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]',
            )
            const first = controls[0]
            const last = controls[controls.length - 1]
            if (!first) {
              event.preventDefault()
            } else if (event.shiftKey && document.activeElement === first) {
              event.preventDefault()
              last.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first.focus()
            }
          }}
          onCancel={(event) => {
            event.preventDefault()
            closeReceptionDialog()
          }}
        >
          <div className="reception-modal-header">
            <h2 id="reception-dialog-title">Nouvelle réception</h2>
            <button type="button" className="action-btn" aria-label="Fermer la fenêtre" onClick={closeReceptionDialog} disabled={busy}>
              <Icon name="close" size="lg" />
            </button>
          </div>
          <ResourceBanners error={submitFailed ? error : null} offline={offline} readOnly={null} resource="receptions" />
          <form onSubmit={onSubmit} noValidate aria-busy={busy}>
            {/*
              Erreur de collection : Zod la place sur `articles`. On affiche un
              resume global au-dessus des lignes ; chaque ligne garde son
              erreur inline, qui est la source la plus utile pour l'utilisateur.
            */}
            {errors.articles && (
              <p className="error-banner" role="alert">
                {typeof errors.articles.message === 'string'
                  ? errors.articles.message
                  : "Completez chaque ligne d'article avant d'enregistrer la reception."}
              </p>
            )}

            <fieldset className="reception-form-fields" disabled={busy}>
              <legend className="sr-only">Détails de la réception</legend>
              <div className="form-grid-2">
                <FormSelect
                  label="Fournisseur"
                  name="fournisseur"
                  options={supplierOptions}
                  register={reg}
                  error={errors.fournisseur?.message}
                  required
                />
                <FormInput
                  label="Date de reception"
                  name="dateReception"
                  type="date"
                  register={reg}
                  error={errors.dateReception?.message}
                  required
                />
              </div>
              {suppliers.loading ? <p role="status">Chargement de l’annuaire fournisseurs…</p> : supplierOptions.length === 0 && (
                <div>
                  {suppliers.error
                    ? <p className="error-banner" role="alert">Annuaire fournisseurs indisponible. {suppliers.error}</p>
                    : <p role="status">Aucun fournisseur actif. Ajoutez ou réactivez une fiche dans l’annuaire fournisseurs.</p>}
                  <button type="button" className="secondary-button" onClick={suppliers.reload}>Actualiser les fournisseurs</button>
                </div>
              )}

              <h3 className="sub-heading">Articles recus</h3>

              {fields.map((field, index) => {
                const lineErrors = errors.articles?.[index]
                return (
                  <div key={field.id} className="reception-article">
                    <div className="form-grid-2">
                      <FormInput
                        label="Reference"
                        name={`articles.${index}.reference`}
                        register={reg}
                        error={lineErrors?.reference?.message}
                        required
                        placeholder="ex: BRK-0428"
                      />
                      <FormInput
                        label="Designation"
                        name={`articles.${index}.designation`}
                        register={reg}
                        error={lineErrors?.designation?.message}
                        required
                      />
                      <FormInput
                        label="Quantite recue"
                        name={`articles.${index}.quantite`}
                        type="number"
                        min="1"
                        register={reg}
                        error={lineErrors?.quantite?.message}
                        required
                      />
                      <FormInput
                        label="Prix unitaire"
                        name={`articles.${index}.prixUnitaire`}
                        type="number"
                        step="0.01"
                        min="0"
                        register={reg}
                        error={lineErrors?.prixUnitaire?.message}
                        required
                      />
                    </div>
                    <button
                      type="button"
                      className="action-btn delete"
                      onClick={() => removeLine(index)}
                      aria-label={`Retirer la ligne ${index + 1}`}
                      disabled={fields.length === 1}
                      title={fields.length === 1 ? 'Une ligne minimum est requise' : 'Retirer cette ligne'}
                    >
                      <Icon name="close" size="sm" />
                    </button>
                  </div>
                )
              })}

              <button
                type="button"
                className="secondary-button"
                onClick={() => append(EMPTY_LINE)}
                disabled={fields.length >= 200}
                title={fields.length >= 200 ? 'Maximum 200 lignes par document' : undefined}
              >
                <Icon name="plus" size="sm" /> Ajouter un article
              </button>

              <div className="reception-total">
                <strong>Total HT : {formatEuros(totalHT)}</strong>
              </div>

              <div className="form-actions">
                <button type="button" className="secondary-button reception-form-reset" onClick={() => reset({ ...EMPTY_RECEPTION, dateReception: today() })}>
                  Effacer
                </button>
                <button type="button" className="secondary-button" onClick={closeReceptionDialog}>Annuler</button>
                <button type="submit" className="primary-button" disabled={suppliers.loading || supplierOptions.length === 0}>
                  <Icon name="check" size="sm" /> {busy ? 'Enregistrement...' : 'Enregistrer la réception'}
                </button>
              </div>
            </fieldset>
          </form>
        </dialog>
      )}

      <DataTable
        columns={columns}
        rows={rows}
        pagination={pagination}
        rowKey={(row) => String(row.id)}
        emptyMessage="Aucune reception enregistree."
        loading={loading}
        defaultSort={{ key: 'dateReception', direction: 'desc' }}
        caption="Historique des receptions fournisseurs"
      />

      <ConfirmDialog {...dialogProps} confirmLabel="Supprimer" destructive />
    </PageLayout>
  )
}
