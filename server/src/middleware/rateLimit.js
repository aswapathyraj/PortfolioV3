import rateLimit from 'express-rate-limit'
import { ApiError } from '../lib/errors.js'

/** Login brute-force protection: tight window, per IP, plus a harder cap overall. */
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) =>
    next(new ApiError(429, 'RATE_LIMITED', 'Too many sign-in attempts. Try again in a few minutes.')),
})

/** Generous global API limiter so a misbehaving client cannot pin the process. */
export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) =>
    next(new ApiError(429, 'RATE_LIMITED', 'Too many requests. Slow down and try again shortly.')),
})

/** Contact form: a handful of messages per IP per window is plenty. */
export const contactRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) =>
    next(new ApiError(429, 'RATE_LIMITED', 'Too many messages sent. Please try again later.')),
})

/** Analytics intake: generous per-IP cap so a script cannot flood the table. */
export const eventsRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) =>
    next(new ApiError(429, 'RATE_LIMITED', 'Too many events. Slow down and try again shortly.')),
})