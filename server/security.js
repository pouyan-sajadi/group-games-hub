'use strict';

/**
 * Zero-dependency security utilities for Group Games Hub:
 * - Anti-spoofing client IP extraction (Cloudflare / Render proxy-safe)
 * - Same-origin validation (REST + WebSocket CSWSH protection)
 * - Defense-in-depth HTTP security headers (CSP, HSTS, framing, MIME sniffing)
 * - Bounded sliding-window rate limiter (memory-safe under IP floods)
 * - Crash-proof URL parsing
 */

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/**
 * Extract client IP safely behind Cloudflare/Render reverse proxies.
 * Never trusts client-spoofable leftmost X-Forwarded-For values:
 * 1. Prefer single-valued edge headers (CF-Connecting-IP, True-Client-IP).
 * 2. Otherwise use the rightmost hop appended by the trusted reverse proxy.
 * 3. Fall back to req.socket.remoteAddress.
 */
function getClientIp(req) {
  const headers = (req && req.headers) || {};
  const cfIp = headers['cf-connecting-ip'] || headers['true-client-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim().slice(0, 64);
  }

  const xff = headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1].slice(0, 64);
    }
  }

  return String((req && req.socket && req.socket.remoteAddress) || 'unknown').slice(0, 64);
}

/**
 * Check if a request's Origin header matches the server's Host (or X-Forwarded-Host).
 * Prevents Cross-Site Request Forgery on sensitive APIs and Cross-Site WebSocket Hijacking.
 */
function isSameOrigin(req) {
  const headers = (req && req.headers) || {};
  const origin = headers.origin;
  if (!origin) return true;

  const rawHost = headers['x-forwarded-host'] || headers.host || '';
  const host = String(rawHost).split(',')[0].trim().toLowerCase();
  if (!host) return false;

  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.host.toLowerCase() === host;
  } catch (_) {
    return false;
  }
}

/**
 * Detect whether the incoming request arrived over HTTPS (directly or via proxy).
 */
function isHttpsRequest(req) {
  const headers = (req && req.headers) || {};
  const proto = String(headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (proto === 'https') return true;
  return Boolean(req && req.socket && req.socket.encrypted);
}

/**
 * Build standard defense-in-depth HTTP security headers.
 * Note: Permissions-Policy intentionally omits accelerometer/gyroscope so
 * mobile Heads Up! forehead tilt sensors continue working on iOS & Android.
 */
function getSecurityHeaders(req, { isHtml = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };

  if (isHttpsRequest(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }

  if (isHtml) {
    headers['Content-Security-Policy'] = CSP_POLICY;
  }

  return headers;
}

/**
 * Safely parse req.url without ever interpolating untrusted req.headers.host
 * (which could throw TypeError on malformed Host headers and crash Node).
 */
function safeParseUrl(rawUrl) {
  try {
    return new URL(String(rawUrl || '/'), 'http://localhost');
  } catch (_) {
    return null;
  }
}

/**
 * Bounded sliding-window rate limiter with automatic stale-key eviction
 * so memory stays strictly O(maxKeys) even under distributed IP floods.
 */
class SlidingWindowRateLimiter {
  constructor({ windowMs, max, maxKeys = 5000 }) {
    this.windowMs = windowMs;
    this.max = max;
    this.maxKeys = maxKeys;
    this.hits = new Map();
  }

  check(key, now = Date.now()) {
    const k = String(key || 'unknown');
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(k);
    const active = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.max) {
      this.hits.set(k, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((active[0] + this.windowMs - now) / 1000)),
      };
    }

    active.push(now);
    this.hits.set(k, active);

    if (this.hits.size > this.maxKeys) {
      this._prune(cutoff);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.max - active.length),
      retryAfterSec: 0,
    };
  }

  _prune(cutoff) {
    for (const [k, list] of this.hits.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        this.hits.delete(k);
      } else {
        this.hits.set(k, kept);
      }
    }
    // Hard eviction of oldest entries if still over maxKeys under active attack
    if (this.hits.size > this.maxKeys) {
      const overflow = this.hits.size - this.maxKeys;
      let removed = 0;
      for (const k of this.hits.keys()) {
        this.hits.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  clear() {
    this.hits.clear();
  }
}

module.exports = {
  CSP_POLICY,
  getClientIp,
  isSameOrigin,
  isHttpsRequest,
  getSecurityHeaders,
  safeParseUrl,
  SlidingWindowRateLimiter,
};
