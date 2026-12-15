---
"@in-the-loop-labs/pair-review": patch
---

The WebSocket `Origin` check now accepts pair-review's own page when it is served through a local HTTPS reverse proxy: an `https://` `Origin` with the same host and port as the `Host` header is accepted when the proxy sends `X-Forwarded-Proto: https`. Without that header the check still accepts only an `http://` `Origin`, and the `Host` check is unchanged.
