// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Host-header allowlist: the DNS-rebinding guard for the HTTP server and the
 * WebSocket upgrade handler.
 *
 * Binding to loopback keeps other machines off the server, but it does not keep
 * out a web page in the user's own browser. A page on attacker.example can
 * re-point its DNS name at 127.0.0.1 and then make same-origin requests to
 * http://attacker.example:7247/; the browser sends them to pair-review with
 * `Host: attacker.example:7247`. Rejecting every request whose Host names
 * anything but a loopback name (or the configured bind host) closes that hole.
 *
 * With a wildcard bind (`0.0.0.0` or `::`), a Host that is an IP address is
 * accepted too, so the server can be reached over the LAN by IP. That does not
 * reopen the hole: rebinding needs an attacker-controlled hostname, since a
 * browser sets Host from the page's URL, and a page on attacker.example can
 * never send `Host: 192.168.1.5`.
 *
 * Only the Host header is read. X-Forwarded-Host and similar proxy headers are
 * ignored (no proxy is trusted), and absolute-form request targets
 * (`GET http://other/ HTTP/1.1`), whose authority would override Host, are
 * rejected outright. The one proxy header read is X-Forwarded-Proto, and only
 * by the WebSocket Origin check, to choose the scheme it expects (see
 * isAllowedOrigin); it never widens which hosts are accepted.
 */

const net = require('net');
const logger = require('./logger');

/** Hostnames always accepted, in the canonical form `canonicalHostname` returns. */
const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

// host[:port] where host is a bracketed IPv6 literal or a DNS name / IPv4
// address. Anything else (userinfo, paths, spaces, empty) does not match.
const HOST_HEADER_RE = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(?::(\d{1,5}))?$/;

/**
 * Canonicalize a hostname the way browsers do (lowercase, compressed IPv6,
 * dotted-quad IPv4), using the WHATWG URL parser.
 * @param {string} hostname - Bare hostname, IPv4 address or bracketed IPv6 literal
 * @returns {string|null} Canonical hostname, or null if it does not parse
 */
function canonicalHostname(hostname) {
  try {
    return new URL(`http://${hostname}/`).hostname;
  } catch {
    return null;
  }
}

/** Wildcard bind addresses, in canonical form. */
const WILDCARD_HOSTNAMES = new Set(['0.0.0.0', '[::]']);

/**
 * Whether a canonical hostname is an IP address (IPv4, or bracketed IPv6).
 * @param {string} hostname - From canonicalHostname()
 * @returns {boolean}
 */
function isIpAddress(hostname) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return net.isIPv6(hostname.slice(1, -1));
  return net.isIPv4(hostname);
}

/**
 * @typedef {Object} AllowedHosts
 * @property {Set<string>} hostnames - Canonical hostnames always accepted
 * @property {boolean} anyIpAddress - Also accept any IP address (wildcard bind)
 */

/**
 * Build the Host names the server accepts: the loopback names plus the
 * configured bind host, if any; with a wildcard bind host, any IP address too.
 * @param {string} [bindHost] - The `host` config value (e.g. '127.0.0.1', '::1', '0.0.0.0', 'mybox.local')
 * @returns {AllowedHosts}
 */
function buildAllowedHosts(bindHost) {
  const hostnames = new Set(LOOPBACK_HOSTNAMES);
  let anyIpAddress = false;
  if (typeof bindHost === 'string' && bindHost !== '') {
    // A bare IPv6 address (the form `listen()` takes) appears bracketed in Host.
    const bracketed = bindHost.includes(':') && !bindHost.startsWith('[') ? `[${bindHost}]` : bindHost;
    const canonical = canonicalHostname(bracketed);
    if (canonical && WILDCARD_HOSTNAMES.has(canonical)) anyIpAddress = true;
    else if (canonical) hostnames.add(canonical);
  }
  return { hostnames, anyIpAddress };
}

/**
 * Whether a canonical hostname is accepted.
 * @param {string} hostname - From parseHostHeader()
 * @param {AllowedHosts} allowedHosts - From buildAllowedHosts()
 * @returns {boolean}
 */
function isAllowedHostname(hostname, allowedHosts) {
  return allowedHosts.hostnames.has(hostname) || (allowedHosts.anyIpAddress && isIpAddress(hostname));
}

/**
 * Describe what allowedHosts accepts, for log messages.
 * @param {AllowedHosts} allowedHosts
 * @returns {string}
 */
function describeAllowedHosts(allowedHosts) {
  const names = [...allowedHosts.hostnames].join(', ');
  return allowedHosts.anyIpAddress ? `${names} or any IP address` : names;
}

/**
 * Extract the canonical hostname from a Host header value, ignoring any port.
 * @param {string|undefined} hostHeader
 * @returns {string|null} Canonical hostname, or null if missing or malformed
 */
function parseHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string') return null;
  const match = HOST_HEADER_RE.exec(hostHeader);
  if (!match) return null;
  if (match[2] !== undefined && Number(match[2]) > 65535) return null;
  return canonicalHostname(match[1]);
}

/**
 * Whether a request may be served: its target is origin-form (starts with '/')
 * and its Host header names an allowed host, on any port.
 * @param {string|undefined} hostHeader - The request's Host header
 * @param {string|undefined} requestUrl - The request target (`req.url`)
 * @param {AllowedHosts} allowedHosts - From buildAllowedHosts()
 * @returns {boolean}
 */
function isAllowedRequest(hostHeader, requestUrl, allowedHosts) {
  if (typeof requestUrl !== 'string' || !requestUrl.startsWith('/')) return false;
  const hostname = parseHostHeader(hostHeader);
  return hostname !== null && isAllowedHostname(hostname, allowedHosts);
}

/**
 * Whether a WebSocket handshake's Origin header is acceptable. Browsers always
 * send Origin on a WebSocket handshake, and WebSockets are not covered by the
 * same-origin policy, so a page on any site could otherwise connect to
 * ws://localhost:<port>/ws and read its events. A browser handshake is
 * accepted only from the server's own origin: an Origin whose host and port
 * match the Host header (pages on other loopback ports are refused too), with
 * scheme `http:`, or `https:` when the first X-Forwarded-Proto value is
 * `https` (a page served through a local HTTPS reverse proxy that keeps Host).
 * Any other X-Forwarded-Proto value, or none, means `http:`. A browser page
 * cannot set X-Forwarded-Proto on a WebSocket handshake (the WebSocket API sets
 * no custom headers), so honouring it lets no other page in.
 * Non-browser clients send no Origin and are allowed. Check the Host header
 * with isAllowedRequest first.
 * @param {string|undefined} origin - The handshake's Origin header
 * @param {string|undefined} hostHeader - The handshake's Host header
 * @param {string|undefined} [forwardedProto] - The handshake's X-Forwarded-Proto header
 * @returns {boolean}
 */
function isAllowedOrigin(origin, hostHeader, forwardedProto) {
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || typeof hostHeader !== 'string' || !HOST_HEADER_RE.test(hostHeader)) return false;
  // Node joins repeated headers with ', '; the first value is what the outermost
  // proxy (or the client) sent. Only the scheme it picks changes, never the host.
  const proto = typeof forwardedProto === 'string' ? forwardedProto.split(',')[0].trim().toLowerCase() : '';
  const scheme = proto === 'https' ? 'https:' : 'http:';
  let originUrl;
  let hostUrl;
  try {
    originUrl = new URL(origin);
    hostUrl = new URL(`${scheme}//${hostHeader}/`);
  } catch {
    return false; // includes the opaque origin "null"
  }
  // `host` is hostname[:port], canonicalized, with the scheme's default port dropped
  return originUrl.protocol === scheme && originUrl.host === hostUrl.host;
}

/**
 * Express middleware that rejects, with 403, any request `isAllowedRequest`
 * refuses. Mount it before every other middleware and route.
 * @param {AllowedHosts} allowedHosts - From buildAllowedHosts()
 * @returns {import('express').RequestHandler}
 */
function hostAllowlistMiddleware(allowedHosts) {
  return (req, res, next) => {
    if (isAllowedRequest(req.headers.host, req.url, allowedHosts)) {
      next();
      return;
    }
    logger.warn(`Rejected request with Host ${JSON.stringify(req.headers.host ?? null)}: pair-review only answers requests addressed to ${describeAllowedHosts(allowedHosts)}`);
    res.status(403).type('text/plain').send('Forbidden: Host header not allowed');
  };
}

module.exports = {
  LOOPBACK_HOSTNAMES,
  buildAllowedHosts,
  parseHostHeader,
  isAllowedRequest,
  isAllowedOrigin,
  hostAllowlistMiddleware
};
