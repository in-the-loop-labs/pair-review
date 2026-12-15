// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
const { WebSocketServer } = require('ws');
const logger = require('../utils/logger');
const { buildAllowedHosts, isAllowedRequest, isAllowedOrigin } = require('../utils/host-allowlist');

const HEARTBEAT_INTERVAL = 30000;

let wss = null;
let heartbeatTimer = null;

/**
 * Attach a WebSocket server to an existing HTTP server.
 * Operates in noServer mode, handling upgrade requests on the /ws path only.
 * @param {import('http').Server} httpServer
 * @param {Object} [db] - Database instance (unused, kept for signature compatibility)
 * @param {Object} [poolLifecycle] - WorktreePoolLifecycle instance for pool session management
 * @param {Object} [options]
 * @param {import('../utils/host-allowlist').AllowedHosts} [options.allowedHosts] -
 *   Hosts to accept (from buildAllowedHosts); defaults to the loopback names only
 */
function attachWebSocket(httpServer, db, poolLifecycle, options = {}) {
  wss = new WebSocketServer({ noServer: true });
  const allowedHosts = options.allowedHosts || buildAllowedHosts();

  httpServer.on('upgrade', (request, socket, head) => {
    // http.Server removes its own socket error listener before emitting
    // 'upgrade', so until handleUpgrade adds one, a peer reset (EPIPE,
    // ECONNRESET) on this socket would be an uncaught exception.
    const onSocketError = (err) => logger.debug(`WS: upgrade socket error: ${err.message}`);
    socket.on('error', onSocketError);

    // DNS-rebinding and cross-site guard: the same Host check as the HTTP
    // middleware, plus a same-origin check on Origin, since browsers let any page
    // open a WebSocket to localhost.
    if (!isAllowedRequest(request.headers.host, request.url, allowedHosts)
        || !isAllowedOrigin(request.headers.origin, request.headers.host, request.headers['x-forwarded-proto'])) {
      logger.warn(`WS: rejected upgrade with Host ${JSON.stringify(request.headers.host ?? null)} and Origin ${JSON.stringify(request.headers.origin ?? null)}`);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }

    // Compare the raw path: `new URL()` would read a `//host/...` target as
    // scheme-relative (throwing on `//:80`, or turning `//x/ws` into `/ws`).
    const pathname = request.url.split('?')[0];
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }

    socket.removeListener('error', onSocketError);
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  let nextWsId = 1;

  wss.on('connection', (ws) => {
    ws._topics = new Set();
    ws._wsId = nextWsId++;
    ws._poolSessions = [];
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        logger.warn('WS: received non-JSON message');
        return;
      }

      const { action, topic } = msg;
      if (!topic) return;

      if (action === 'subscribe') {
        ws._topics.add(topic);

        // Track pool worktree usage for review topics
        if (topic.startsWith('review:') && poolLifecycle) {
          const reviewId = parseInt(topic.substring(7), 10);
          if (!isNaN(reviewId)) {
            const sessionKey = `ws-${ws._wsId}-${topic}`;
            poolLifecycle.startSession(reviewId, sessionKey).then(result => {
              if (result) {
                // Race guard: socket may have closed or unsubscribed
                // while the async lookup was in flight. Since startSession
                // already registered the session internally, we must undo it.
                if (ws.readyState !== ws.OPEN || !ws._topics.has(topic)) {
                  poolLifecycle.endSession(result.worktreeId, sessionKey);
                  return;
                }
                ws._poolSessions.push({ worktreeId: result.worktreeId, sessionKey });
              }
            }).catch(err => {
              logger.debug(`WS: pool session start failed: ${err.message}`);
            });
          }
        }
      } else if (action === 'unsubscribe') {
        ws._topics.delete(topic);

        // Untrack pool worktree usage for review topics
        if (topic.startsWith('review:') && ws._poolSessions.length > 0) {
          const expectedKey = `ws-${ws._wsId}-${topic}`;
          ws._poolSessions = ws._poolSessions.filter(s => {
            if (s.sessionKey === expectedKey) {
              poolLifecycle?.endSession(s.worktreeId, s.sessionKey);
              return false;
            }
            return true;
          });
        }
      }
    });

    ws.on('close', () => {
      // Clean up all pool worktree sessions
      for (const { worktreeId, sessionKey } of ws._poolSessions) {
        poolLifecycle?.endSession(worktreeId, sessionKey);
      }
      ws._poolSessions = [];
      ws._topics.clear();
    });

    ws.on('error', (err) => {
      logger.warn(`WS: client error: ${err.message}`);
      // Clean up all pool worktree sessions
      for (const { worktreeId, sessionKey } of ws._poolSessions) {
        poolLifecycle?.endSession(worktreeId, sessionKey);
      }
      ws._poolSessions = [];
      ws._topics.clear();
    });
  });

  // Heartbeat: ping every HEARTBEAT_INTERVAL, terminate dead connections
  heartbeatTimer = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!ws.isAlive) {
        logger.debug('WS: terminating unresponsive client');
        ws.terminate();
        return;
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, HEARTBEAT_INTERVAL);

  logger.info('WebSocket server attached on /ws');
}

/**
 * Broadcast a payload to all clients subscribed to the given topic.
 * @param {string} topic
 * @param {object} payload
 */
function broadcast(topic, payload) {
  if (!wss) return;

  const message = JSON.stringify({ ...payload, topic });

  wss.clients.forEach((ws) => {
    if (ws.readyState === ws.OPEN && ws._topics && ws._topics.has(topic)) {
      try {
        ws.send(message);
      } catch (err) {
        logger.debug(`WS: failed to send to client: ${err.message}`);
      }
    }
  });
}

/**
 * Close all connections and shut down the WebSocket server.
 */
function closeAll() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  if (!wss) return;

  wss.clients.forEach((ws) => {
    ws.terminate();
  });

  wss.close();
  wss = null;
}

module.exports = { attachWebSocket, broadcast, closeAll, get _wss() { return wss; } };
