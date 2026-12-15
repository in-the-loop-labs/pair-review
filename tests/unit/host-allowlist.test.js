// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
const http = require('http');
const net = require('net');
const WebSocket = require('ws');
const express = require('express');

const {
  buildAllowedHosts,
  parseHostHeader,
  isAllowedRequest,
  isAllowedOrigin,
  hostAllowlistMiddleware
} = require('../../src/utils/host-allowlist');
const { listenOnLoopback, closeServer } = require('../utils/loopback-server');

/**
 * Send one raw HTTP/1.1 request over a fresh socket so the test controls the
 * request line and the Host header byte for byte (http.request normalizes
 * neither in the ways we need, e.g. absolute-form targets).
 */
function rawRequest(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(requestText));
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

function statusOf(responseText) {
  return Number(responseText.split('\r\n', 1)[0].split(' ')[1]);
}

describe('host allowlist', () => {
  describe('buildAllowedHosts', () => {
    it('always includes the loopback names', () => {
      const allowed = buildAllowedHosts();
      expect([...allowed.hostnames].sort()).toEqual(['127.0.0.1', '[::1]', 'localhost']);
      expect(allowed.anyIpAddress).toBe(false);
    });

    it('adds the configured bind host in canonical form', () => {
      expect(buildAllowedHosts('MyBox.Local').hostnames.has('mybox.local')).toBe(true);
      expect(buildAllowedHosts('192.168.1.5').hostnames.has('192.168.1.5')).toBe(true);
      // A bare IPv6 bind address is bracketed and compressed, as a browser sends it
      expect(buildAllowedHosts('fe80:0:0:0:0:0:0:1').hostnames.has('[fe80::1]')).toBe(true);
      expect(buildAllowedHosts('[fe80::1]').hostnames.has('[fe80::1]')).toBe(true);
      expect(buildAllowedHosts('192.168.1.5').anyIpAddress).toBe(false);
    });

    it('accepts any IP address for a wildcard bind host', () => {
      for (const wildcard of ['0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0']) {
        const allowed = buildAllowedHosts(wildcard);
        expect(allowed.anyIpAddress, wildcard).toBe(true);
        expect(allowed.hostnames.size, wildcard).toBe(3);
      }
    });

    it('ignores an unparseable bind host', () => {
      const allowed = buildAllowedHosts('bad host');
      expect(allowed.hostnames.size).toBe(3);
      expect(allowed.anyIpAddress).toBe(false);
    });
  });

  describe('parseHostHeader', () => {
    it('strips any port and lowercases', () => {
      expect(parseHostHeader('localhost:7247')).toBe('localhost');
      expect(parseHostHeader('LOCALHOST:7247')).toBe('localhost');
      expect(parseHostHeader('127.0.0.1')).toBe('127.0.0.1');
      expect(parseHostHeader('[::1]:7247')).toBe('[::1]');
      expect(parseHostHeader('[0:0:0:0:0:0:0:1]:80')).toBe('[::1]');
    });

    it('rejects missing and malformed values', () => {
      expect(parseHostHeader(undefined)).toBeNull();
      expect(parseHostHeader('')).toBeNull();
      expect(parseHostHeader('::1')).toBeNull(); // IPv6 must be bracketed
      expect(parseHostHeader('evil.example@localhost')).toBeNull();
      expect(parseHostHeader('localhost/evil')).toBeNull();
      expect(parseHostHeader('localhost:7247:1')).toBeNull();
      expect(parseHostHeader('localhost:99999')).toBeNull();
      expect(parseHostHeader('local host')).toBeNull();
    });
  });

  describe('isAllowedRequest', () => {
    const allowed = buildAllowedHosts('127.0.0.1');

    it('accepts loopback names on any port', () => {
      expect(isAllowedRequest('localhost:7247', '/', allowed)).toBe(true);
      expect(isAllowedRequest('localhost:9000', '/api/config', allowed)).toBe(true);
      expect(isAllowedRequest('127.0.0.1:7247', '/', allowed)).toBe(true);
      expect(isAllowedRequest('[::1]:7247', '/', allowed)).toBe(true);
      expect(isAllowedRequest('LocalHost', '/', allowed)).toBe(true);
    });

    it('rejects other hosts, including look-alikes', () => {
      expect(isAllowedRequest('attacker.example:7247', '/', allowed)).toBe(false);
      expect(isAllowedRequest('localhost.attacker.example', '/', allowed)).toBe(false);
      expect(isAllowedRequest('localhost.', '/', allowed)).toBe(false);
      expect(isAllowedRequest('127.0.0.2', '/', allowed)).toBe(false);
      expect(isAllowedRequest('0.0.0.0', '/', allowed)).toBe(false);
      expect(isAllowedRequest(undefined, '/', allowed)).toBe(false);
    });

    it('accepts the configured bind host', () => {
      expect(isAllowedRequest('mybox.local:7247', '/', buildAllowedHosts('mybox.local'))).toBe(true);
      expect(isAllowedRequest('mybox.local:7247', '/', allowed)).toBe(false);
    });

    it('with a wildcard bind, accepts IP-address Hosts but no other hostnames', () => {
      const wildcard = buildAllowedHosts('0.0.0.0');
      expect(isAllowedRequest('192.168.1.5:7247', '/', wildcard)).toBe(true);
      expect(isAllowedRequest('10.0.0.2', '/', wildcard)).toBe(true);
      expect(isAllowedRequest('[fe80::1]:7247', '/', wildcard)).toBe(true);
      expect(isAllowedRequest('localhost:7247', '/', wildcard)).toBe(true);
      expect(isAllowedRequest('attacker.example:7247', '/', wildcard)).toBe(false);
      expect(isAllowedRequest('mybox.local:7247', '/', wildcard)).toBe(false);
      expect(isAllowedRequest('192.168.1.5.nip.io:7247', '/', wildcard)).toBe(false);
      // Without a wildcard bind, a LAN IP is refused
      expect(isAllowedRequest('192.168.1.5:7247', '/', allowed)).toBe(false);
    });

    it('rejects non-origin-form request targets', () => {
      expect(isAllowedRequest('localhost', 'http://attacker.example/', allowed)).toBe(false);
      expect(isAllowedRequest('localhost', '*', allowed)).toBe(false);
      expect(isAllowedRequest('localhost', undefined, allowed)).toBe(false);
    });
  });

  describe('isAllowedOrigin', () => {
    it('allows a missing Origin (non-browser clients)', () => {
      expect(isAllowedOrigin(undefined, 'localhost:7247')).toBe(true);
    });

    it('allows the server\'s own origin', () => {
      expect(isAllowedOrigin('http://localhost:7247', 'localhost:7247')).toBe(true);
      expect(isAllowedOrigin('http://localhost:7247', 'LOCALHOST:7247')).toBe(true);
      expect(isAllowedOrigin('http://127.0.0.1:7247', '127.0.0.1:7247')).toBe(true);
      expect(isAllowedOrigin('http://[::1]:7247', '[::1]:7247')).toBe(true);
      expect(isAllowedOrigin('http://localhost', 'localhost:80')).toBe(true);
    });

    it('rejects other loopback ports, other loopback names and https', () => {
      expect(isAllowedOrigin('http://localhost:3000', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('http://127.0.0.1:7247', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('https://localhost:7247', 'localhost:7247')).toBe(false);
    });

    it('rejects other sites, opaque and non-http origins', () => {
      expect(isAllowedOrigin('https://attacker.example', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('http://localhost.attacker.example:7247', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('null', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('file://', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('chrome-extension://abc', 'localhost:7247')).toBe(false);
      expect(isAllowedOrigin('', 'localhost:7247')).toBe(false);
    });

    it('with X-Forwarded-Proto https, expects an https Origin on the same host and port', () => {
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', 'https')).toBe(true);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev:443', 'https')).toBe(true);
      expect(isAllowedOrigin('https://review.example.dev:8443', 'review.example.dev:8443', 'https')).toBe(true);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', 'HTTPS')).toBe(true);
      // Repeated headers arrive joined; the first value is the client-facing hop
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', 'https, http')).toBe(true);
      // Same-origin still means same host and port
      expect(isAllowedOrigin('https://attacker.example', 'review.example.dev', 'https')).toBe(false);
      expect(isAllowedOrigin('https://review.example.dev:8443', 'review.example.dev', 'https')).toBe(false);
      // No http Origin once the proxy says the page is https
      expect(isAllowedOrigin('http://review.example.dev', 'review.example.dev', 'https')).toBe(false);
    });

    it('expects an http Origin for any other X-Forwarded-Proto value', () => {
      expect(isAllowedOrigin('http://localhost:7247', 'localhost:7247', 'http')).toBe(true);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', 'http')).toBe(false);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', 'http, https')).toBe(false);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', 'wss')).toBe(false);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev', '')).toBe(false);
      expect(isAllowedOrigin('https://review.example.dev', 'review.example.dev')).toBe(false);
    });

    it('rejects any Origin when the Host header is missing or malformed', () => {
      expect(isAllowedOrigin('http://localhost:7247', undefined)).toBe(false);
      expect(isAllowedOrigin('http://localhost:7247', 'evil@localhost:7247')).toBe(false);
    });
  });

  describe('hostAllowlistMiddleware on a live server', () => {
    let server;
    let port;

    beforeEach(async () => {
      const app = express();
      app.use(hostAllowlistMiddleware(buildAllowedHosts('127.0.0.1')));
      app.get('/api/secret', (_req, res) => res.json({ secret: 'token' }));
      server = await listenOnLoopback(app);
      port = server.address().port;
    });

    afterEach(async () => {
      await closeServer(server);
    });

    const get = (target, hostLine) => rawRequest(
      port,
      `GET ${target} HTTP/1.1\r\n${hostLine}Connection: close\r\n\r\n`
    );

    it('serves requests addressed to a loopback name', async () => {
      for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `LOCALHOST:${port}`]) {
        const res = await get('/api/secret', `Host: ${host}\r\n`);
        expect(statusOf(res), host).toBe(200);
        expect(res).toContain('"secret":"token"');
      }
    });

    it('rejects a DNS-rebound Host with 403 before any route runs', async () => {
      const res = await get('/api/secret', `Host: attacker.example:${port}\r\n`);
      expect(statusOf(res)).toBe(403);
      expect(res).not.toContain('token');
    });

    it('ignores X-Forwarded-Host', async () => {
      const rejected = await get('/api/secret', `Host: attacker.example\r\nX-Forwarded-Host: localhost\r\n`);
      expect(statusOf(rejected)).toBe(403);
      const allowed = await get('/api/secret', `Host: localhost\r\nX-Forwarded-Host: attacker.example\r\n`);
      expect(statusOf(allowed)).toBe(200);
    });

    it('rejects an absolute-form request target even with a loopback Host', async () => {
      const res = await get('http://attacker.example/api/secret', 'Host: localhost\r\n');
      expect(statusOf(res)).toBe(403);
      expect(res).not.toContain('token');
    });

    it('rejects an HTTP/1.0 request with no Host', async () => {
      const res = await rawRequest(port, 'GET /api/secret HTTP/1.0\r\n\r\n');
      expect(statusOf(res)).toBe(403);
    });
  });
});

describe('WebSocket upgrade host and origin checks', () => {
  let wsServer;
  let httpServer;
  let port;

  beforeEach(async () => {
    delete require.cache[require.resolve('../../src/ws/server')];
    wsServer = require('../../src/ws/server');
    httpServer = http.createServer();
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    port = httpServer.address().port;
  });

  afterEach(async () => {
    wsServer.closeAll();
    await new Promise((resolve) => httpServer.close(resolve));
  });

  /** Resolve with 'open' or the HTTP status of a refused handshake. */
  function connect(options = {}) {
    return new Promise((resolve, reject) => {
      const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, options);
      client.on('open', () => {
        client.close();
        resolve('open');
      });
      client.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode);
        client.terminate();
      });
      client.on('error', reject);
    });
  }

  it('accepts loopback hosts with no Origin or the server\'s own Origin', async () => {
    wsServer.attachWebSocket(httpServer);
    expect(await connect()).toBe('open');
    expect(await connect({ headers: { Host: `localhost:${port}` } })).toBe('open');
    expect(await connect({ headers: { Host: `[::1]:${port}` }, origin: `http://[::1]:${port}` })).toBe('open');
    expect(await connect({ origin: `http://127.0.0.1:${port}` })).toBe('open');
  });

  it('rejects a DNS-rebound Host with 403', async () => {
    wsServer.attachWebSocket(httpServer);
    expect(await connect({ headers: { Host: `attacker.example:${port}` } })).toBe(403);
  });

  it('rejects a cross-site Origin with 403 even with a loopback Host', async () => {
    wsServer.attachWebSocket(httpServer);
    expect(await connect({ origin: 'https://attacker.example' })).toBe(403);
    expect(await connect({ origin: 'null' })).toBe(403);
    // A page on another loopback port (a dev server, another local tool)
    expect(await connect({ origin: `http://127.0.0.1:${port + 1}` })).toBe(403);
  });

  it('accepts the configured bind host when passed allowedHosts', async () => {
    wsServer.attachWebSocket(httpServer, null, null, { allowedHosts: buildAllowedHosts('mybox.local') });
    expect(await connect({ headers: { Host: `mybox.local:${port}` }, origin: `http://mybox.local:${port}` })).toBe('open');
  });

  it('behind an HTTPS reverse proxy, accepts its https Origin only with X-Forwarded-Proto https', async () => {
    wsServer.attachWebSocket(httpServer, null, null, { allowedHosts: buildAllowedHosts('review.example.dev') });
    const host = { Host: 'review.example.dev' };
    expect(await connect({ headers: { ...host, 'X-Forwarded-Proto': 'https' }, origin: 'https://review.example.dev' })).toBe('open');
    expect(await connect({ headers: host, origin: 'https://review.example.dev' })).toBe(403);
    expect(await connect({ headers: { ...host, 'X-Forwarded-Proto': 'https' }, origin: 'http://review.example.dev' })).toBe(403);
    expect(await connect({ headers: { ...host, 'X-Forwarded-Proto': 'https' }, origin: 'https://attacker.example' })).toBe(403);
    // X-Forwarded-Proto never widens the Host check
    expect(await connect({ headers: { Host: 'attacker.example', 'X-Forwarded-Proto': 'https' }, origin: 'https://attacker.example' })).toBe(403);
  });

  it('defaults to loopback-only when no allowedHosts are passed', async () => {
    wsServer.attachWebSocket(httpServer);
    expect(await connect({ headers: { Host: `mybox.local:${port}` } })).toBe(403);
  });

  it('accepts a LAN IP Host and same-origin Origin with a wildcard bind host', async () => {
    wsServer.attachWebSocket(httpServer, null, null, { allowedHosts: buildAllowedHosts('0.0.0.0') });
    expect(await connect({ headers: { Host: `192.168.1.5:${port}` }, origin: `http://192.168.1.5:${port}` })).toBe('open');
    expect(await connect({ headers: { Host: `attacker.example:${port}` } })).toBe(403);
  });

  /** Send a raw upgrade request for `target`; resolve with the response text ('' if the socket was destroyed). */
  function rawUpgrade(target) {
    return rawRequest(
      port,
      `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'
    );
  }

  it('refuses scheme-relative-looking paths without throwing', async () => {
    wsServer.attachWebSocket(httpServer);
    // `new URL('//:80', base)` throws; `new URL('//anything/ws', base).pathname` is '/ws'
    expect(await rawUpgrade('//:80')).toBe('');
    expect(await rawUpgrade('//anything/ws')).toBe('');
    // The server is still up and still upgrades the real path
    expect(await connect()).toBe('open');
  });

  it('keeps an error listener on a refused upgrade socket', async () => {
    wsServer.attachWebSocket(httpServer);
    // Runs after the production handler: emit what a peer reset would. With no
    // 'error' listener on the socket, emit() throws (an uncaught exception).
    const emitted = new Promise((resolve) => {
      httpServer.on('upgrade', (_req, socket) => {
        try {
          socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
          resolve(null);
        } catch (err) {
          resolve(err);
        }
      });
    });
    await rawUpgrade('/not-ws');
    expect(await emitted).toBeNull();
  });
});
