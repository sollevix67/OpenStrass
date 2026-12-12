/**
 * Constantes centralisées pour éviter les nombres magiques.
 */

/** Durée de validité du jeton JWT (12h). */
export const TOKEN_TTL = '12h' as const

/** Coût par défaut de bcrypt pour le hachage des mots de passe. */
export const BCRYPT_COST = 10 as const

/** Limites API par défaut (600 req / 15 min). */
export const DEFAULT_API_LIMITS = { maxRequests: 600, windowSeconds: 900 }

/** Limites de connexion par défaut (10 essais / 15 min, blocage 15 min). */
export const DEFAULT_LOGIN_LIMITS = { maxAttempts: 10, windowSeconds: 900, blockSeconds: 900 }

/** Intervalle de rafraîchissement du dashboard (60s). */
export const DASHBOARD_REFRESH_INTERVAL_MS = 60_000 as const

/** Longueur du jeton CSRF en octets (32 octets = 64 caractères hex). */
export const CSRF_TOKEN_BYTES = 32 as const

/** Durée de vie du cookie CSRF (12h). */
export const CSRF_COOKIE_MAX_AGE_MS = 12 * 60 * 60 * 1000

/** Durée de vie du cookie de session (12h). */
export const SESSION_COOKIE_MAX_AGE_MS = 12 * 60 * 60 * 1000

/** Limites de test pour l'API (1000 req / 15 min). */
export const TEST_API_LIMITS = { maxRequests: 1000, windowSeconds: 900 }

/** Limites de test pour le rate-limit probe (5 req / 1 min, blocage 1 min). */
export const TEST_PROBE_LIMITS = { limit: 5, windowMs: 60_000, blockMs: 60_000 }

/** Limites pour les fichiers statiques (100 req / 15 min). */
export const STATIC_FILES_LIMITS = { maxRequests: 100, windowSeconds: 900 }