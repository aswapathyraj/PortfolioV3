import 'dotenv/config'

const required = (key, fallback) => process.env[key] ?? fallback

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  apiUrl: process.env.API_URL ?? 'http://localhost:4000',
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:5173',

  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  refreshTokenSecret: process.env.REFRESH_TOKEN_SECRET ?? 'dev-only-refresh-change-me',
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
  refreshTokenTtlMs: Number(process.env.REFRESH_TOKEN_TTL_MS ?? 14 * 24 * 60 * 60 * 1000),

  cookieSecure: process.env.COOKIE_SECURE === 'true',
  cookieDomain: process.env.COOKIE_DOMAIN ?? undefined,

  storageProvider: required('STORAGE_PROVIDER', 'local'),
  storageLocalDir: process.env.STORAGE_LOCAL_DIR ?? './uploads',

  // S3-compatible object storage (Supabase Storage, AWS S3, R2, …). Supabase
  // projects default to the ap-southeast-2 region used by this deployment;
  // override with S3_REGION when pointing at another bucket.
  s3Endpoint: process.env.S3_ENDPOINT ?? '',
  s3Bucket: process.env.S3_BUCKET ?? '',
  s3Region: process.env.S3_REGION ?? 'ap-southeast-2',
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  s3PublicBaseUrl: process.env.S3_PUBLIC_BASE_URL ?? '',
  s3ForcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',

  githubUsername: process.env.GITHUB_USERNAME ?? '',
  web3formsAccessKey: process.env.WEB3FORMS_ACCESS_KEY ?? '',

  // Optional AI helper for drafting project case-study content in the admin.
  groqApiKey: process.env.GROQ_API_KEY ?? '',
  groqModel: process.env.GROQ_MODEL ?? 'llama-3.1-8b-instant',
}

export const isProd = config.env === 'production'