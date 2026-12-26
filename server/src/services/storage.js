import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import multer from 'multer'
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { config } from '../config.js'
import { ApiError } from '../lib/errors.js'

/**
 * Storage abstraction.
 *
 * Every file written by the CMS flows through `saveFile` so the implementation
 * can be swapped between disk and cloud storage without touching route code.
 *
 *   STORAGE_PROVIDER=local → writes under STORAGE_LOCAL_DIR, served at /uploads/…
 *   STORAGE_PROVIDER=s3    → uploads to an S3-compatible bucket (Supabase
 *                            Storage, AWS S3, Cloudflare R2, …) and returns the
 *                            public object URL.
 */

export const allowedMime = {
  image: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'],
  resume: ['application/pdf'],
  ogimage: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
}

export const sizeLimits = {
  image: 5 * 1024 * 1024,
  resume: 10 * 1024 * 1024,
  ogimage: 5 * 1024 * 1024,
}

const EXTENSIONS = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
}

let s3Client = null

function getS3Client() {
  if (!s3Client) {
    const credentials =
      config.s3AccessKeyId && config.s3SecretAccessKey
        ? { accessKeyId: config.s3AccessKeyId, secretAccessKey: config.s3SecretAccessKey }
        : undefined

    s3Client = new S3Client({
      region: config.s3Region || 'ap-southeast-2',
      endpoint: config.s3Endpoint || undefined,
      forcePathStyle: config.s3ForcePathStyle,
      credentials,
      // Supabase Storage rejects the SDK's default flexible checksums on
      // PutObject; only calculate/validate them when an operation requires it.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    })
  }
  return s3Client
}

function s3Configured() {
  return Boolean(config.s3Bucket && config.s3AccessKeyId && config.s3SecretAccessKey)
}

/**
 * Public URL for an uploaded key. Prefers S3_PUBLIC_BASE_URL (which already
 * includes the bucket, e.g. Supabase's /storage/v1/object/public/<bucket>),
 * then derives the conventional URL from the endpoint.
 */
function s3PublicUrl(key) {
  const base = (config.s3PublicBaseUrl || '').replace(/\/+$/, '')
  if (base) return `${base}/${key}`

  const endpoint = (config.s3Endpoint || '').replace(/\/+$/, '')
  const supabase = endpoint.match(/^(https?:\/\/[^/]+)\/storage\/v1\/s3$/)
  if (supabase) return `${supabase[1]}/storage/v1/object/public/${config.s3Bucket}/${key}`
  if (endpoint) return `${endpoint}/${config.s3Bucket}/${key}`
  return `https://${config.s3Bucket}.s3.${config.s3Region}.amazonaws.com/${key}`
}

const resolveUploadDir = () =>
  path.resolve(process.cwd(), config.storageLocalDir.replace(/^\.\//, ''))

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

/**
 * Persists a file to the configured provider.
 *
 * @param {Buffer} buffer
 * @param {string} originalName
 * @param {string} mimeType
 * @param {'image'|'resume'|'ogimage'} kind  — decides MIME + size rules
 * @param {string} [subdir] — e.g. "project", "profile", "resume"
 * @returns {Promise<{ url: string, name: string, size: number, relative: string }>}
 */
export async function saveFile({ buffer, originalName, mimeType, kind = 'image', subdir = 'misc' }) {
  const allowed = allowedMime[kind] ?? allowedMime.image
  const maxBytes = sizeLimits[kind] ?? sizeLimits.image

  if (!allowed.includes(mimeType)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', `Unsupported file type " ${mimeType}".`)
  }
  if (buffer.length > maxBytes) {
    throw new ApiError(413, 'FILE_TOO_LARGE', `File exceeds the ${Math.round(maxBytes / 1024 / 1024)}MB limit.`)
  }

  const extension = EXTENSIONS[mimeType] ?? path.extname(originalName).toLowerCase() ?? '.bin'
  const safeName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${extension}`

  if (config.storageProvider === 's3') {
    if (!s3Configured()) {
      throw new ApiError(
        501,
        'STORAGE_NOT_CONFIGURED',
        'S3 storage is missing bucket or credential configuration.',
      )
    }

    const key = `${subdir}/${safeName}`
    try {
      await getS3Client().send(
        new PutObjectCommand({
          Bucket: config.s3Bucket,
          Key: key,
          Body: buffer,
          ContentType: mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      )
    } catch (err) {
      const detail = err?.message ? `: ${String(err.message).slice(0, 240)}` : ''
      throw new ApiError(
        502,
        'STORAGE_UPLOAD_FAILED',
        `Could not store the uploaded file (${err?.name ?? 'S3 error'})${detail}`,
      )
    }

    return { url: s3PublicUrl(key), name: safeName, size: buffer.length, relative: key }
  }

  if (config.storageProvider !== 'local') {
    // A defined-but-unimplemented provider must not silently lose uploads.
    throw new ApiError(501, 'STORAGE_NOT_CONFIGURED', `Storage provider "${config.storageProvider}" is not configured.`)
  }

  const dir = path.join(resolveUploadDir(), subdir)
  ensureDir(dir)

  const fullPath = path.join(dir, safeName)
  fs.writeFileSync(fullPath, buffer)

  const relative = path.join(config.storageLocalDir.replace(/^\.\//, ''), subdir, safeName).replace(/\\/g, '/')
  return { url: `/uploads/${subdir}/${safeName}`, name: safeName, size: buffer.length, relative }
}

/** Health probe for the configured storage provider (shown on the dashboard). */
export function storageStatus() {
  if (config.storageProvider === 's3') {
    return s3Configured()
      ? { status: 'ok', detail: `S3 bucket "${config.s3Bucket}" configured` }
      : { status: 'down', detail: 'S3 storage configuration is incomplete' }
  }

  if (config.storageProvider !== 'local') {
    return { status: 'down', detail: `Storage provider "${config.storageProvider}" is not implemented` }
  }

  try {
    const dir = path.resolve(config.storageLocalDir)
    fs.mkdirSync(dir, { recursive: true })
    fs.accessSync(dir, fs.constants.W_OK)
    return { status: 'ok', detail: 'Local storage writable' }
  } catch {
    return { status: 'down', detail: 'Local storage not writable' }
  }
}

/** Multer memory-storage instance; validation is done in saveFile. */
export const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
})

export function resolveMediaUrl(url) {
  return url
}

export { config as storageConfig }
