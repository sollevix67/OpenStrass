import type { RequestHandler } from 'express'
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible'
import type { ApiLimits } from '../../src/schemas/parametres.js'

/** Crée un compteur par IP pour les routes qui partagent le middleware. */
export function rateLimit(getLimits: () => ApiLimits): RequestHandler {
  let limiter: RateLimiterMemory | undefined

  return async (request, response, next) => {
    const { maxRequests, windowSeconds } = getLimits()
    if (limiter?.duration !== windowSeconds) {
      limiter = new RateLimiterMemory({ points: maxRequests, duration: windowSeconds })
    } else {
      limiter.points = maxRequests
    }

    const now = Date.now()
    let quota: RateLimiterRes
    try {
      quota = await limiter.consume(request.ip ?? request.socket.remoteAddress ?? 'unknown')
    } catch (error) {
      if (!(error instanceof RateLimiterRes)) throw error
      quota = error
    }

    response.setHeader('RateLimit-Limit', String(maxRequests))
    response.setHeader('RateLimit-Remaining', String(quota.remainingPoints))
    response.setHeader('RateLimit-Reset', String(Math.ceil((now + quota.msBeforeNext) / 1000)))
    if (quota.consumedPoints > maxRequests) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil(quota.msBeforeNext / 1000))))
      response.status(429).json({ error: 'RATE_LIMITED', message: 'Trop de requêtes. Réessayez après le délai indiqué.' })
      return
    }
    next()
  }
}
