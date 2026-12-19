---
"@in-the-loop-labs/pair-review": patch
---

Add a per-repository `api_headers` setting for alternate Git hosts: an object of extra HTTP headers that pair-review sends on every API request to the repo's `api_host`. A configured header replaces any value pair-review would send under the same name; `Authorization` cannot be set. Entries with an invalid header name or a value that is not printable ASCII are dropped with a warning when the config loads. A dual-host repo's github.com requests do not get these headers.
