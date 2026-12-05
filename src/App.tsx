import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BrowserRouter, Routes, Route, NavLink, useLocation } from 'react-router-dom'
import { APP_MONOGRAM, APP_NAME, APP_SIGNATURE } from './branding'

type ThemeMode = 'light' | 'dark' | 'auto'

function getSystemTheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function getStoredTheme(): ThemeMode {
  const stored = window.localStorage.getItem('autostrass-theme')
  if (stored === 'light' || stored === 'dark' || stored === 'auto') {
    return stored
  }
  return 'auto'
}
import './App.css'
import './components.css'
import './forms.css'
import './auth.css'
import { useDashboard } from './hooks/useDashboard'
import { ToastProvider } from './components/Toast'
import { Icon, type IconName } from './components/Icon'
import { AuthProvider } from './components/AuthProvider'
import { canWrite, useAuth } from './components/useAuth'
import { LoginView } from './views/LoginView'
import DashboardView from './views/DashboardView'
import CatalogueView from './views/CatalogueView'
import StockView from './views/StockView'
import InventaireView from './views/InventaireView'
import ReceptionsView from './views/ReceptionsView'
import VentesComptoirView from './views/VentesComptoirView'
import CaisseView from './views/CaisseView'
import DevisView from './views/DevisView'
import CommandesClientsView from './views/CommandesClientsView'
import LivraisonsView from './views/LivraisonsView'
import RetoursView from './views/RetoursView'
import ClientsView from './views/ClientsView'
import FournisseursView from './views/FournisseursView'
import VehiculesView from './views/VehiculesView'
import UtilisateursView from './views/UtilisateursView'
import ParametresLayout, { ParametresAdminGuard } from './views/parametres/ParametresLayout'
import ParametresView from './views/parametres/ParametresView'
import BaseDonneesView from './views/parametres/BaseDonneesView'
import LimitesApiView from './views/parametres/LimitesApiView'
import ConnexionView from './views/parametres/ConnexionView'
import CaisseSettingsView from './views/parametres/CaisseSettingsView'
import DocumentsPdfView from './views/parametres/DocumentsPdfView'
import EmplacementsView from './views/parametres/EmplacementsView'
import SecteursView from './views/parametres/SecteursView'
import CategoriesView from './views/parametres/CategoriesView'
import HttpsView from './views/parametres/HttpsView'
import TurnstileView from './views/parametres/TurnstileView'
import { parametreTitle, visibleParametres } from './parametres'

const CommandesFournisseursView = lazy(() => import('./views/CommandesFournisseursView'))

const navigation = [
  { label: 'Vue d’ensemble', path: '/', icon: 'grid' },
  { label: 'Catalogue', path: '/catalogue', icon: 'clipboard' },
  { label: 'Stock', path: '/stock', icon: 'box' },
  { label: 'Commandes fournisseurs', path: '/commandes-fournisseurs', icon: 'truck' },
  { label: 'Receptions', path: '/receptions', icon: 'download' },
  { label: 'Ventes comptoir', path: '/ventes-comptoir', icon: 'cart' },
  { label: 'Caisse', path: '/caisse', icon: 'clipboard' },
  { label: 'Devis', path: '/devis', icon: 'clipboard' },
  { label: 'Commandes clients', path: '/commandes-clients', icon: 'layers' },
  { label: 'Livraisons', path: '/livraisons', icon: 'truck' },
  { label: 'Retours', path: '/retours', icon: 'rotate-ccw' },
  { label: 'Clients', path: '/clients', icon: 'users' },
  { label: 'Fournisseurs', path: '/fournisseurs', icon: 'truck' },
  { label: 'Vehicules', path: '/vehicules', icon: 'car' }
] as const satisfies ReadonlyArray<{ label: string; path: string; icon: IconName }>

/** Initiales pour l'avatar : premiere lettre du prenom et du nom. */
function initials(prenom: string, nom: string): string {
  return `${prenom.charAt(0)}${nom.charAt(0)}`.toUpperCase()
}

/** Libelle lisible du role, pour le pied de la barre laterale. */
function roleLabel(role: string): string {
  if (role === 'admin') return 'Administrateur'
  if (role === 'magasinier') return 'Magasinier'
  if (role === 'caissier') return 'Caissier'
  return role
}

function AppContent() {
  const { user, status, signOut } = useAuth()
  const { dashboard, apiMode, error, lastUpdated, refresh } = useDashboard(status === 'authenticated')
  const [mobileNav, setMobileNav] = useState(false)
  const mobileMenuRef = useRef<HTMLButtonElement>(null)
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme())
  const location = useLocation()

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const syncTheme = () => {
      const resolvedTheme = theme === 'auto' ? getSystemTheme() : theme
      document.documentElement.dataset.theme = resolvedTheme
    }

    syncTheme()
    window.localStorage.setItem('autostrass-theme', theme)

    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', syncTheme)
      return () => media.removeEventListener('change', syncTheme)
    }

    media.addListener(syncTheme)
    return () => media.removeListener(syncTheme)
  }, [theme])

  useEffect(() => {
    if (!mobileNav) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileNav(false)
        mobileMenuRef.current?.focus()
      }
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [mobileNav])

  const cycleTheme = () => {
    setTheme((current) => {
      const order: ThemeMode[] = ['light', 'dark', 'auto']
      const currentIndex = order.indexOf(current)
      return order[(currentIndex + 1) % order.length]
    })
  }

  const themeLabel = theme === 'auto' ? 'Mode : automatique (système)' : theme === 'dark' ? 'Mode : sombre' : 'Mode : clair'

  // Tant que la session n'est pas verifiee, on n'affiche ni le depot ni
  // l'écran de connexion : sans cette attente, un rechargement de page fait
  // clignoter le formulaire de connexion avant de retrouver la session.
  if (status === 'checking') {
    return (
      <div className="boot-screen" role="status" aria-live="polite">
        <span className="boot-spinner" aria-hidden="true" />
        <p>Verification de la session...</p>
      </div>
    )
  }

  if (status === 'anonymous' || user === null) {
    return <LoginView />
  }

  return (
    <div className="app-shell">
      {mobileNav && <button className="sidebar-backdrop" aria-label="Fermer le menu" onClick={() => setMobileNav(false)} />}
      <aside id="main-navigation" className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">{APP_MONOGRAM}</span>
          <div className="brand-copy"><span className="brand-name">{APP_NAME}</span><span className="brand-signature">{APP_SIGNATURE}</span></div>
        </div>
        <div className="workspace-switcher"><span className="workspace-dot"></span><span><b>Depot principal</b><small>Ouvert aujourd hui</small></span><span className="chevron">⌄</span></div>
        <nav aria-label="Navigation principale">
          <p className="nav-label">ESPACE DE TRAVAIL</p>
          {navigation.filter((item) =>
            (item.path !== '/devis' || canWrite(user.role, 'caisse')) &&
            (item.path !== '/commandes-fournisseurs' || canWrite(user.role, 'depot'))
          ).map((item) => (
            <NavLink
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              to={item.path}
              key={item.label}
              end
              onClick={() => setMobileNav(false)}
            >
              <Icon name={item.icon} size="sm" />
              <span>{item.label}</span>
              {item.path === '/stock' && apiMode === 'connected' && dashboard.lowStock > 0 && (
                <span className="nav-badge" title="Références au seuil minimum">{dashboard.lowStock}</span>
              )}
            </NavLink>
          ))}
          <p className="nav-label nav-label-bottom">ADMINISTRATION</p>
          <NavLink
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            to="/utilisateurs"
            end
            onClick={() => setMobileNav(false)}
          >
            <Icon name="settings" size="sm" />
            <span>Utilisateurs & droits</span>
          </NavLink>
          {visibleParametres(user.role).length > 0 && <NavLink className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} to="/parametres" onClick={() => setMobileNav(false)}>
            <Icon name="settings" size="sm" /><span>Paramètres</span>
          </NavLink>}
        </nav>
        <div className="sidebar-footer"><div className="profile-avatar">{initials(user.prenom, user.nom)}</div><div><b>{user.prenom} {user.nom}</b><small>{roleLabel(user.role)}</small></div><button className="more-button" aria-label="Se déconnecter" onClick={() => void signOut()}><Icon name="chevron-right" size="lg" /></button></div>
      </aside>

      <main className="main-content">
        <header className="topbar"><button ref={mobileMenuRef} className="mobile-menu" onClick={() => setMobileNav(!mobileNav)} aria-label="Ouvrir le menu" aria-controls="main-navigation" aria-expanded={mobileNav}><Icon name="menu" size="lg" /></button><div className="breadcrumbs"><span>Accueil</span><span>/</span><strong>{(location.pathname === '/stock/inventaire' ? 'Inventaire physique' : parametreTitle(location.pathname)) ?? navigation.find(n => n.path === location.pathname)?.label ?? location.pathname.slice(1).replace(/-/g, ' ')}</strong></div><div className="topbar-actions"><button className="icon-button" aria-label="Rechercher"><Icon name="search" size="lg" /></button><button className="icon-button notification" aria-label="Notifications"><Icon name="bell" size="lg" /><i></i></button><button className="icon-button" aria-label={themeLabel} title={themeLabel} onClick={cycleTheme}><Icon name={theme === 'dark' ? 'sun' : theme === 'light' ? 'moon' : 'sun'} size="lg" /></button><div className="topbar-divider"></div><div className="topbar-profile"><span className="profile-avatar small">{initials(user.prenom, user.nom)}</span><span>{user.prenom} {user.nom}</span><Icon name="chevron-down" size="sm" /></div></div></header>
        <div className="content-wrap">
          {location.pathname === '/' && (
            <div className="page-heading">
              <div>
                <p className="eyebrow">{lastUpdated ? lastUpdated.toLocaleDateString('fr-FR', { dateStyle: 'full', timeZone: 'Europe/Paris' }) : 'Votre dépôt'}</p>
                <h1>Bonjour {user.prenom} <Icon name="star" size="sm" /></h1>
                <p className="heading-copy">Voici ce qui se passe dans votre dépôt aujourd’hui.</p>
              </div>
              <button className="primary-button"><Icon name="plus" size="sm" /> Nouvelle opération <Icon name="chevron-down" size="sm" /></button>
            </div>
          )}
          <div className="status-line">
            <span className={`status-dot ${apiMode === 'connected' ? 'connected' : apiMode === 'error' ? 'error' : ''}`}></span>
            {apiMode === 'connected'
              ? 'Donnees MariaDB synchronisees'
              : apiMode === 'loading'
                ? 'Connexion a MariaDB...'
                : 'Erreur de connexion a la base de donnees MariaDB'}
            <span className="status-time">
              {lastUpdated
                ? `Derniere mise a jour : ${lastUpdated.toLocaleTimeString('fr-FR')}`
                : 'Derniere mise a jour : en cours'}
            </span>
            <button className="link-button" onClick={refresh} disabled={apiMode === 'loading'}>
              {apiMode === 'loading' ? 'Actualisation...' : 'Actualiser'}
            </button>
          </div>
          {error && apiMode === 'error' && (
            <p className="error-banner" role="alert">{error}</p>
          )}

          <Routes>
            <Route path="/" element={<DashboardView dashboard={dashboard} apiMode={apiMode} />} />
            <Route path="/catalogue" element={<CatalogueView />} />
            <Route path="/stock" element={<StockView />} />
            <Route path="/stock/inventaire" element={<InventaireView />} />
            <Route path="/commandes-fournisseurs" element={<Suspense fallback={<p role="status">Chargement des commandes fournisseurs…</p>}><CommandesFournisseursView /></Suspense>} />
            <Route path="/receptions" element={<ReceptionsView />} />
            <Route path="/ventes-comptoir" element={<VentesComptoirView />} />
            <Route path="/caisse" element={<CaisseView />} />
            <Route path="/devis" element={<DevisView />} />
            <Route path="/commandes-clients" element={<CommandesClientsView />} />
            <Route path="/livraisons" element={<LivraisonsView />} />
            <Route path="/retours" element={<RetoursView />} />
            <Route path="/clients" element={<ClientsView />} />
            <Route path="/fournisseurs" element={<FournisseursView />} />
            <Route path="/vehicules" element={<VehiculesView />} />
            <Route path="/utilisateurs" element={<UtilisateursView />} />
            <Route path="/parametres" element={<ParametresLayout />}>
              <Route index element={<ParametresView />} />
              <Route path="emplacements" element={<EmplacementsView />} />
              <Route element={<ParametresAdminGuard />}>
                <Route path="base-de-donnees" element={<BaseDonneesView />} />
                <Route path="limites-api" element={<LimitesApiView />} />
                <Route path="connexion" element={<ConnexionView />} />
                <Route path="caisse" element={<CaisseSettingsView />} />
                <Route path="documents-pdf" element={<DocumentsPdfView />} />
                <Route path="secteurs" element={<SecteursView />} />
                <Route path="categories" element={<CategoriesView />} />
                <Route path="https" element={<HttpsView />} />
                <Route path="turnstile" element={<TurnstileView />} />
              </Route>
              <Route path="*" element={<h1>Paramètre introuvable</h1>} />
            </Route>
            <Route path="*" element={<h1>404 - Page non trouvée</h1>} />
          </Routes>
        </div>

        <footer className="app-footer" role="status" aria-live="polite">
          <div className="footer-status">
            <span className={`status-dot ${apiMode === 'connected' ? 'connected' : apiMode === 'error' ? 'error' : 'loading'}`}></span>
            <span className="status-text">
              {apiMode === 'connected'
                ? 'MariaDB connectee'
                : apiMode === 'loading'
                  ? 'Connexion a MariaDB en cours...'
                  : 'MariaDB deconnectee'}
            </span>
            <span className="status-divider" aria-hidden="true">|</span>
            {lastUpdated ? (
              <time className="status-time" dateTime={lastUpdated.toISOString()}>
                Derniere mise a jour : {lastUpdated.toLocaleTimeString('fr-FR')}
              </time>
            ) : (
              <span className="status-time">Derniere mise a jour : en cours</span>
            )}
          </div>
          <div className="footer-version">
            <small className="footer-signature">{APP_SIGNATURE}</small>
            <small>Version 0.1.0</small>
          </div>
        </footer>
      </main>
    </div>
  )
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <AppContent />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
