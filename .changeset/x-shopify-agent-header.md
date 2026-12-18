---
"@in-the-loop-labs/pair-review": patch
---

Send `X-Shopify-Agent: pair-review` on every GitHub and alt-host API request, so a host that reads it (Shopify's Delta) can label the comments and reviews pair-review posts as posted with pair-review. The value is always `pair-review`; pair-review does not forward `SHOPIFY_AGENT`. github.com ignores the header.
