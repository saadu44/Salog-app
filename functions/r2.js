'use strict';
// Minimal Cloudflare R2 (S3-compatible) presigned-URL signer. No dependencies, uses AWS Signature V4 (query-string form).
// The secret key never leaves the server; the phone only ever receives a short-lived URL for ONE object.
const crypto = require('crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
// RFC 3986 encoding as required by SigV4
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split('/').map(enc).join('/');

function r2Config(env = process.env) {
  const accountId = (env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = (env.R2_BUCKET || '').trim();
  const publicUrl = (env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !/^https:\/\//.test(publicUrl)) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket, publicUrl };
}

// A SECOND bucket, on the SAME account/key, that is never given public read access - unlike
// R2_BUCKET above, nothing at R2_PRIVATE_BUCKET is ever reachable except through a presign() URL
// we hand out ourselves, on purpose, for a short time. Used for voice messages (see
// index.js's /api/audio/upload-url and /api/audio/playback-url): a security audit found their old
// public R2 address stayed fetchable by anyone who ever saw it, forever, with no membership check -
// a plain public bucket cannot fix that (public is public for every object in it, R2 has no per-key
// ACL), so this is a second bucket instead. Returns null - exactly like r2Config() returning null
// when unconfigured - until whoever runs the Cloudflare account creates that bucket and sets
// R2_PRIVATE_BUCKET on Render; until then, every caller below falls back to today's public-bucket
// behaviour unchanged (see index.js), so shipping this is not itself a behaviour change.
function r2PrivateConfig(env = process.env) {
  const base = r2Config(env);
  const bucket = (env.R2_PRIVATE_BUCKET || '').trim();
  if (!base || !bucket) return null;
  return { accountId: base.accountId, accessKeyId: base.accessKeyId, secretAccessKey: base.secretAccessKey, bucket, publicUrl: null };
}

// Generic SigV4 query-string presigner (exported separately so it can be checked against AWS's published test vector).
function sigv4Presign({ host, region, uri, accessKeyId, secretAccessKey, method, expires, headers = {}, now }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');          // 20260101T000000Z
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const all = { host, ...headers };
  const names = Object.keys(all).map((n) => n.toLowerCase()).sort();
  const canonicalHeaders = names.map((n) => `${n}:${String(all[n]).trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': signedHeaders,
  };
  const canonicalQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const canonicalRequest = [method, uri, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const kDate = hmac('AWS4' + secretAccessKey, day);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return `https://${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

// headers: lowercase-name -> value that the client MUST send exactly (e.g. content-type, content-length)
function presign(cfg, { method, key, expires = 300, headers = {}, now = new Date() }) {
  return sigv4Presign({
    host: `${cfg.accountId}.r2.cloudflarestorage.com`,
    region: 'auto',
    uri: `/${cfg.bucket}/${encPath(key)}`,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    method, expires, headers, now,
  });
}

module.exports = { r2Config, r2PrivateConfig, presign, sigv4Presign };
