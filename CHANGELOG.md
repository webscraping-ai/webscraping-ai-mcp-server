# Changelog

All notable changes to `webscraping-ai-mcp` are documented in this file.

## [Unreleased]

### Added

- `headers` option on the page tools (question, fields, html, text, selected, selected_multiple): an object of strings sent to the target page, e.g. `{"Cookie": "session=some_id"}`, matching the hosted server.
- `proxy` accepts `auto`: tries datacenter, then residential, then stealth in one request and bills only the tier that worked (can't be combined with `custom_proxy`). `server.json` now lists `stealth` as a `WEBSCRAPING_AI_DEFAULT_PROXY_TYPE` choice. `server.json` doesn't offer `auto` as a default, because with a default of `auto` every call that passes `custom_proxy` without `proxy` fails.

### Changed

- `timeout` is limited to 1–25000 ms (the API caps larger values at 25000; the description used to say 30000) and `js_timeout` to 1–20000 ms, as on the hosted server. Out-of-range values are rejected before any request is made. `WEBSCRAPING_AI_DEFAULT_TIMEOUT`/`WEBSCRAPING_AI_DEFAULT_JS_TIMEOUT` values above those limits are lowered to 25000/20000, and non-numeric or non-positive values fall back to 15000/2000.
- `webscraping_ai_data`'s `country` no longer claims a fixed `us` default: Indeed country sites (e.g. `uk.indeed.com`) use that site's country, and some dedicated parsers ignore it.
- README: `/data` lists the retryable, uncharged 500 `timeout`/`ai_unavailable` errors and its example shows type `book` and currency `£`; examples use `"timeout": 25000`; `hk`/`tr` added to the country list; the `webscraping_ai_text` and `webscraping_ai_selected` example responses show what the tools' default formats return (`text_format: json` and `{"html": ...}`).
- Tool descriptions match the hosted server: `webscraping_ai_text` says tables come through as plain text, `webscraping_ai_selected_multiple` links to https://webscraping.ai/docs#selected-multiple, and `js_script` notes that only `webscraping_ai_html` runs it.
- README: `webscraping_ai_text` is described as Markdown (not "visible text"); the `selected`/`selected_multiple` examples use `title`/`p` on example.com and show inner HTML and an array of arrays; the error section no longer claims automatic retries or rate-limit backoff and shows the real error format. The stale, unshipped `openapi.yml` copy is removed.
- README: setup leads with the hosted server (`https://mcp.webscraping.ai/mcp`, OAuth, no API key) and keeps the `npx` stdio route. The Cursor config uses `mcpServers` (the old `servers`/`"type": "command"` block didn't load), VS Code uses `.mcp.json` with `mcpServers` (noting the older `.vscode/mcp.json` `servers` form), and Claude Code commands are added. Stdio examples turn on `WEBSCRAPING_AI_ENABLE_CONTENT_SANDBOXING`. A new "What you can ask" section maps typical requests to tools, including retrying a blocked request with `next_step`. The broken Claude SDK snippet is replaced with a working MCP client example, and the `/data` example no longer names a real site.
- Dev smoke script: `webscraping_ai_data` on a site without a dedicated parser also accepts a 500 `ai_unavailable`.
- **Breaking:** requires Node.js 22 or newer (`engines.node` was `>=18.0.0`; Node 18 and 20 are end-of-life). CI tests on Node 22, 24 and 26, and the Docker image is based on `node:24-alpine` instead of `node:18-alpine`.
- Dev smoke script: `selected`/`selected_multiple` use `title` and `p` on example.com, which no longer has an `<h1>`.
- `webscraping_ai_question`'s `question` is limited to 10,000 characters, and `webscraping_ai_fields`' `fields` to 50 fields with keys up to 100 characters and instructions up to 1,000, as on the API and the hosted server. Larger input is rejected before any request is made (the API rejects it too and doesn't charge). The JSON Schema carries `maxLength`, `maxProperties` and `propertyNames`, and the `question` and `fields` descriptions match the hosted server.
- Every `url` description says a URL that points to a private or internal address is refused with a 400 and not charged. The README says so too.
- README: the `webscraping_ai_selected_multiple` example and note show one array per selector, in request order (the API returns that shape since 2026-12-06; it used to put every match in one array). `total_results` is no longer listed among the optional SERP fields (the API no longer returns it). The `WEBSCRAPING_AI_DEFAULT_PROXY_TYPE` comment lists `auto`, with the `custom_proxy` caveat.
- `webscraping_ai_serp` and README: `page`/`pages` no longer state numeric limits (the README's 1–100 and 1–5, and the tool's "up to 5", are out of date); the current limits are in the API docs (https://webscraping.ai/docs#serp). The schema doesn't cap them either; the API checks them. This text deliberately differs from the hosted server's, which states the current limit.
- The `proxy` description says when `auto` moves up a tier: a tier is refused, a datacenter attempt times out with time left for the next tier, or an HTML page request comes back empty. Same text as the hosted server.

## 1.4.0 — 2026-10-26

### Changed

- `webscraping_ai_data` works on any public web page: the API learns the structure of sites without a dedicated parser. The first request for a new kind of page learns its structure and can take up to about 45 seconds; when learning takes longer, or another request is already learning that site, the tool returns an error result with `status_code` 503 and `body.error_code` `structure_processing` (not charged): retry after `body.retry_after` seconds, which can return data. A 422 `structure_unavailable` means the page has no structured data.
- Tool and README docs no longer list particular sites or describe proxies in terms of bot protection.

## 1.3.2 — 2026-10-25

### Changed

- `webscraping_ai_question` and `webscraping_ai_fields` descriptions no longer state a credit amount for the LLM step ("billed on top of the scrape's normal cost"); prices live on https://webscraping.ai/docs. The hosted server at https://mcp.webscraping.ai/mcp uses the same text.
- CHANGELOG: earlier entries no longer quote credit prices.

## 1.3.1 — 2026-10-24

### Security

- Require `@modelcontextprotocol/sdk` ^1.32.2 (was ^1.30.1) and `zod` ^4.6.7 (was ^3.25.76): every zod 3.x release is affected by the unbounded-array memory exhaustion advisory, fixed only in 4.6.6. The lockfile also picks up patched `follow-redirects`, `fast-uri`, `body-parser`, `hono` and `ip-address`. The stdio server never loads the SDK's HTTP transport or OAuth code, so most of these were unreachable here.

### Changed

- Tool input schemas are now generated from zod 4: the top-level `additionalProperties: false` is gone, record params gain `propertyNames: {type: string}`, and integer params gain a safe-integer `maximum`. Unknown arguments are still stripped, as before.

## 1.3.0 — 2026-10-24

### Added

- `webscraping_ai_serp` location and multi-page params: `pages` (integer ≥ 1; the API allows 1–5) fetches consecutive results pages in one call as one de-duplicated list, with `position` counting through it and a `page` field on each result; `location` (a canonical or looser location name, or an id from `webscraping_ai_serp_locations`, sent as-is), `uule`, `lat`, `lon` and `radius` (integer ≥ 1, meters). Every search runs from one fixed location (`location`, `lat`+`lon` or `uule`, otherwise the capital of the `gl` country), so repeats and later pages are consistent; `gl` now defaults to the location's country. Exclusivity and ranges are checked by the API, whose 400 is not charged. Billed per results page returned (see https://webscraping.ai/docs#serp).
- `lat`/`lon` are sent as plain decimals with at most 7 fractional digits (`1e-7` → `0.0000001`, `48` → `48`): the API rejects exponent notation, which `String(1e-7)` would produce.
- `webscraping_ai_serp` now takes `disable_content_sandboxing`, like `webscraping_ai_data` and the remote server's serp tool.
- `webscraping_ai_serp_locations` tool for the new `GET /serp/locations`: look up location names (`q`, `limit` integer ≥ 1, up to 10) and get `id`, `name`, `canonical_name`, `country_code`, `target_type`, `reach` and `gps` (`[longitude, latitude]`) to pass as `location`. Free. Our own catalog data, so never sandboxed; no scraping defaults are sent.
- `bin/smoke.js`: one serp call with `location: "Austin, TX", pages: 2` (asserts `search_parameters.location_used` contains "Austin" and non-empty `organic_results`) and one `serp_locations` call for "austin" (asserts the first `canonical_name` contains "Austin").

## 1.2.2 — 2026-09-26

### Changed

- Every tool now declares a `title` and MCP annotations (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint` true except `webscraping_ai_account`), and every description links its API docs section. Tools that had no description (question, fields, html, text, selected, selected_multiple, account) now carry the same descriptions as the remote server. Registered via `registerTool` instead of the deprecated `server.tool`.
- Docs: stop stating credit prices (they're set server-side and change); link to https://webscraping.ai/docs pricing instead.

## 1.2.1 — 2026-09-26

### Security

- Dependency updates for open Dependabot alerts: `@modelcontextprotocol/sdk` 1.7 → 1.30.1 (ReDoS, DNS-rebinding default, request body size limits; pulls patched `express`/`body-parser`/`qs`/`path-to-regexp`) and `axios` 1.8 → 1.20 (prototype-pollution gadgets, proxy/redirect credential leaks, DoS; pulls patched `form-data`/`follow-redirects`). Dev dependencies refreshed (`js-yaml`, `brace-expansion`, `@babel/core`, `browserslist`, …). No tool or behavior changes.
- `zod` is now a declared dependency (`^3.25.76`). It was imported but only available as the SDK's transitive dependency; SDK 1.30 accepts zod 3 or 4 as a peer, and zod 4 would break the existing schemas.

## 1.2.0 — 2026-09-25
### Added

- `webscraping_ai_data` tool for the new `/data` endpoint: structured JSON (`request_parameters` with `provider`/`type`, `parse_status`, `data`) for a page on a supported site, from its normal URL. Params `url` (required, non-blank), `country`, `transcript`, `transcript_language`, `params` (extra string/number/boolean query params sent as-is, for future site-specific params; keys `url`/`api_key`/`key`, a named parameter, a `from_*` marker, or anything outside `[A-Za-z0-9_-]{1,64}` are rejected before any request, with the same messages as the remote server) and `disable_content_sandboxing`. The URL is never checked against a site list client-side: sites are added on the server. An unsupported URL or page type returns a 400 that is not charged. Its message lists what is supported. The scraping options (`js`, `proxy`, `timeout`...) don't apply and the scraping defaults aren't sent. Priced per site (see https://webscraping.ai/docs#data). With content sandboxing on, the pretty-printed JSON is sandboxed with `Source: <url>`.
- API errors now redact the API key (and any `api_key=...`) from the error text, in case an upstream error body echoes the request URL.
- `bin/smoke.js`: one `/data` call on a YouTube video (asserts `parse_status` `ok`, provider `youtube`, non-empty `data.title`) and one on `https://example.com/` that must come back as the server's 400 with a message containing `Unsupported URL`.

## 1.1.0 — 2026-09-25

### Added

- `webscraping_ai_serp` tool for the new `/serp` endpoint: Google search results as parsed JSON (`organic_results`, `related_searches`, `search_information`, `pagination`). Params `q` (required), `engine`, `gl`, `hl`, `page`; the scraping options (`js`, `proxy`, `timeout`...) don't apply. Priced per search (see https://webscraping.ai/docs#serp); failed searches are not charged. With `WEBSCRAPING_AI_ENABLE_CONTENT_SANDBOXING=true` the result is sandboxed like the other content tools, with `Source: https://www.google.com/search?q=<query>` (RFC 3986 encoding, matching the remote server byte for byte).

### Fixed

- `webscraping_ai_selected_multiple` always returned `[[]]`: axios sent `selectors[]=h1&selectors[]=p`, which the API silently ignores. Arrays are now sent as repeated keys (`selectors=h1&selectors=p`).
- `webscraping_ai_serp` rejects a whitespace-only `q` with an error result `{"message":"q must be a non-empty search query"}` (same message as the remote server) before calling the API; the schema stays `minLength: 1` and `q` is sent untrimmed.
- `webscraping_ai_serp` no longer throws outside the error shape when `q` contains a lone surrogate ("URI malformed" while building the sandbox source URL); it now returns an `isError` result.
- `bin/smoke.js`: the serp case fails unless `organic_results` is non-empty and `search_parameters.q` equals the query; FAIL lines redact the API key.
- README: success response examples no longer show `"isError": false` (the server omits `isError` on success).
- Tests: new `src/stdio.test.js` spawns the real server over stdio against a local HTTP stub and asserts the exact `/serp` query string, `q` validation, and `selectors=h1&selectors=p` for `selected_multiple`. `ContentSanitizer`/`googleSearchUrl` moved to side-effect-free `src/lib.js` (still re-exported from `src/index.js`) so unit tests no longer start a server.

## 1.0.7 — 2026-07-23

### Added

- Official MCP Registry support: `mcpName` (`io.github.webscraping-ai/webscraping-ai`) in `package.json` and a `server.json` manifest for `mcp-publisher`. Publishing to the official registry makes registry aggregators (PulseMCP etc.) sync correct metadata.

### Changed

- README: "Available Tools" section renamed to "Tools" (recognized by mcp.so's tool-list parser).

## 1.0.6 — 2026-07-17

### Changed

- Documentation: expanded README — API docs, signup/dashboard links, badges, and links to the other official clients; package metadata homepage now points to https://webscraping.ai where it previously pointed at GitHub.

## 1.0.5 — 2026-06-21

### Fixed

- A custom API endpoint is now honored: the server reads `WEBSCRAPING_AI_API_URL`, and Smithery's `webscrapingAiApiUrl` config is forwarded to it (previously the production URL was hardcoded).
- Added `hk` (Hong Kong) and `tr` (Turkey) to the `country` enum to match the canonical API.
- The release workflow now verifies the hardcoded server version in `src/index.js` matches the release tag, preventing a stale protocol version.

## 1.0.4 and earlier

Earlier releases predate this changelog.
