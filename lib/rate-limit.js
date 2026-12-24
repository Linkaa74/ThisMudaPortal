'use strict';

/* Lightweight in-memory rate limiter (per IP + route bucket).
 * For distributed/multi-region Vercel production enforcement, pair with Vercel Firewall WAF rate limits. */
const buckets = new Map();

function checkRateLimit(bucket, req, maxHits, windowMs) {
  const ip = String(
    (req && req.headers && req.headers['x-forwarded-for']) ||
    (req && req.ip) ||
    (req && req.socket && req.socket.remoteAddress) ||
    'unknown'
  ).split(',')[0].trim();
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, v] of buckets.entries()) {
      if (now >= v.resetAt) buckets.delete(k);
    }
  }
  let entry = buckets.get(key);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    buckets.set(key, entry);
  }
  entry.count += 1;
  return {
    ok: entry.count <= maxHits,
    retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
  };
}

function resetRateLimits() {
  buckets.clear();
}

module.exports = { checkRateLimit, resetRateLimits };
