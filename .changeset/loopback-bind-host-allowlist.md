---
"@in-the-loop-labs/pair-review": minor
---

The server now listens on `127.0.0.1` by default instead of every network interface, so other machines can no longer connect to it. Set the new `host` config key, or the `PAIR_REVIEW_HOST` environment variable, to listen on another address (for example `0.0.0.0` to listen on every interface); it shows read-only on the settings page and applies on the next start. The server also rejects, with `403`, any HTTP request or WebSocket connection whose `Host` header names anything but `localhost`, `127.0.0.1`, `[::1]` or the configured `host`, so a web page cannot reach it through DNS rebinding, and it rejects WebSocket connections from browser pages on other sites (their `Origin` header). If you reach pair-review by a LAN name or address, set `host` to that name or address. Neither change adds authentication: any program on the same machine can still call the API.
