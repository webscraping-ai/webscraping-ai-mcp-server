#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import axios from 'axios';
import dotenv from 'dotenv';
import PQueue from 'p-queue';
import { ContentSanitizer, googleSearchUrl, formatCoordinate } from './lib.js';

dotenv.config();

// Environment variables
const WEBSCRAPING_AI_API_KEY = process.env.WEBSCRAPING_AI_API_KEY || '';
const WEBSCRAPING_AI_API_URL = process.env.WEBSCRAPING_AI_API_URL || 'https://api.webscraping.ai';
const CONCURRENCY_LIMIT = Number(process.env.WEBSCRAPING_AI_CONCURRENCY_LIMIT || 5);
const DEFAULT_PROXY_TYPE = process.env.WEBSCRAPING_AI_DEFAULT_PROXY_TYPE || 'residential';
const DEFAULT_JS_RENDERING = process.env.WEBSCRAPING_AI_DEFAULT_JS_RENDERING !== 'false';
// Kept within the schema bounds below (the API caps larger values anyway), so the
// advertised default is always a value the schema accepts back. A non-numeric or
// non-positive value falls back to the built-in default.
function envMs(value, fallback, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}
const DEFAULT_TIMEOUT = envMs(process.env.WEBSCRAPING_AI_DEFAULT_TIMEOUT || 15000, 15000, 25000);
const DEFAULT_JS_TIMEOUT = envMs(process.env.WEBSCRAPING_AI_DEFAULT_JS_TIMEOUT || 2000, 2000, 20000);

// Validate required environment variables
if (!WEBSCRAPING_AI_API_KEY) {
  console.error('WEBSCRAPING_AI_API_KEY environment variable is required');
  process.exit(1);
}

class WebScrapingAIClient {
  constructor(options = {}) {
    const apiKey = options.apiKey || WEBSCRAPING_AI_API_KEY;
    const baseUrl = options.baseUrl || WEBSCRAPING_AI_API_URL;
    const timeout = options.timeout || 60000;
    const concurrency = options.concurrency || CONCURRENCY_LIMIT;

    if (!apiKey) {
      throw new Error('WebScraping.AI API key is required');
    }

    this.client = axios.create({
      baseURL: baseUrl,
      timeout: timeout,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      // Arrays go out as repeated keys (selectors=h1&selectors=p), the form the
      // API docs show, instead of axios's default selectors[]=....
      paramsSerializer: { indexes: null },
    });

    this.queue = new PQueue({ concurrency });
    this.apiKey = apiKey;
  }

  async request(endpoint, params) {
    try {
      return await this.queue.add(async () => {
        const response = await this.client.get(endpoint, { 
          params: {
            ...params,
            api_key: this.apiKey,
            from_mcp_server: true
          }
        });
        return response.data;
      });
    } catch (error) {
      const errorResponse = {
        message: 'API Error',
        status_code: error.response?.status,
        status_message: error.response?.statusText,
        body: error.response?.data
      };
      // The api_key rides in the query string; never let an error body or
      // message that echoes the request URL carry it back to the model.
      const text = JSON.stringify(errorResponse)
        .split(this.apiKey).join('[REDACTED]')
        .replace(/api_key=[^&\s"'\\]*/g, 'api_key=[REDACTED]');
      throw new Error(text);
    }
  }

  async question(url, question, options = {}) {
    return this.request('/ai/question', {
      url,
      question,
      ...options
    });
  }

  async fields(url, fields, options = {}) {
    return this.request('/ai/fields', {
      url,
      fields: JSON.stringify(fields),
      ...options
    });
  }

  async html(url, options = {}) {
    return this.request('/html', {
      url,
      ...options
    });
  }

  async text(url, options = {}) {
    return this.request('/text', {
      url,
      ...options
    });
  }

  async selected(url, selector, options = {}) {
    return this.request('/selected', {
      url,
      selector,
      ...options
    });
  }

  async selectedMultiple(url, selectors, options = {}) {
    return this.request('/selected-multiple', {
      url,
      selectors,
      ...options
    });
  }

  async serp(q, options = {}) {
    return this.request('/serp', {
      q,
      ...options
    });
  }

  async serpLocations(options = {}) {
    return this.request('/serp/locations', options);
  }

  // Only the tool's own params: /data ignores the scraping options.
  async data(url, options = {}) {
    return this.request('/data', {
      url,
      ...options
    });
  }

  async account() {
    return this.request('/account', {});
  }
}

// Re-exported for backwards compatibility; importing this module starts the server.
export { ContentSanitizer, googleSearchUrl };

// Create WebScrapingAI client
const client = new WebScrapingAIClient();

// Create content sanitizer
const sanitizer = new ContentSanitizer({
  enableContentSandboxing: process.env.WEBSCRAPING_AI_ENABLE_CONTENT_SANDBOXING === 'true'
});

// Helper function to process and format response
function createSanitizedResponse(content, url, isError = false) {
  if (isError) {
    return {
      content: [{ type: 'text', text: content }],
      isError: true
    };
  }

  // Process the content (apply sandboxing if enabled)
  const result = sanitizer.sanitize(content, { url });

  // Create response
  return {
    content: [{ type: 'text', text: result.content }]
  };
}

// Kept identical to the remote server's webscraping_ai_data tool (McpTools in the
// Rails app). Sites are examples only: the list grows server-side.
const DATA_TOOL_DESCRIPTION =
  'Get structured JSON for any public web page from its normal URL. Returns {request_parameters: {url, provider, type}, ' +
  'parse_status, data}: provider is the site and type the kind of page, parse_status is ok, parse_failed or not_found, ' +
  'and data holds snake_case fields whose names stay the same for every page of that kind on that site (null for values ' +
  "the page doesn't expose; data itself can be null when parsing fails). Some sites have dedicated parsers; for others, the " +
  'first request for a new kind of page also learns its structure and can take up to about 45 seconds. When learning ' +
  'takes longer, it returns an error result with status_code 503 and body.error_code "structure_processing" (not ' +
  'charged): retry after body.retry_after seconds. A 422 ' +
  '"structure_unavailable" means no structured data was found (not charged); use webscraping_ai_fields to name the values ' +
  "you want instead. On those sites, redirects to another site aren't followed: they return a 500 with " +
  'body.error_code "target_redirect" naming the target (not charged). Priced per request (see https://webscraping.ai/docs#data), including parse_failed and not_found ' +
  'results; failed fetches are not charged.';
const DATA_BLANK_URL_MESSAGE = 'url must be a non-empty URL';
const DATA_RESERVED_PARAMS_MESSAGE = 'params must not contain url or api_key';
const DATA_RESERVED_PARAM_KEYS = new Set(['url', 'api_key', 'key']);
const DATA_NAMED_PARAMS = new Set(['country', 'transcript', 'transcript_language', 'params', 'disable_content_sandboxing']);
const DATA_PARAM_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// Same checks, order and messages as the remote server. Returns an error
// message, or null when every key is acceptable.
function dataParamsProblem(extra) {
  for (const key of Object.keys(extra)) {
    if (DATA_RESERVED_PARAM_KEYS.has(key)) return DATA_RESERVED_PARAMS_MESSAGE;
  }
  for (const key of Object.keys(extra)) {
    if (DATA_NAMED_PARAMS.has(key) || key.startsWith('from_')) {
      return `params must not repeat a named parameter: ${key}`;
    }
  }
  for (const key of Object.keys(extra)) {
    if (!DATA_PARAM_KEY_PATTERN.test(key)) return `params key is not allowed: ${key}`;
  }
  return null;
}

// Create MCP server
const server = new McpServer({
  name: 'WebScraping.AI MCP Server',
  version: '1.4.0'
});

// Tool metadata + annotations (MCP directory review criteria ask for them).
// No tool changes data on our side or the target's (spent credits are billing,
// not a destructive side effect); all but account and serp_locations reach the open web. Titles,
// descriptions and annotations match the remote server (app/services/mcp_tools.rb).
function toolConfig(title, description, inputSchema, openWorldHint = true) {
  return {
    title,
    description,
    inputSchema,
    annotations: { title, readOnlyHint: true, destructiveHint: false, openWorldHint }
  };
}

// Common options schema for all tools
const commonOptionsSchema = {
  headers: z.record(z.string(), z.string()).optional().describe('HTTP headers to pass to the target page, e.g. {"Cookie": "session=some_id"}.'),
  timeout: z.number().min(1).max(25000).optional().default(DEFAULT_TIMEOUT).describe(`Maximum web page retrieval time in ms (${DEFAULT_TIMEOUT} by default, maximum is 25000).`),
  js: z.boolean().optional().default(DEFAULT_JS_RENDERING).describe(`Execute on-page JavaScript using a headless browser (${DEFAULT_JS_RENDERING} by default).`),
  js_timeout: z.number().min(1).max(20000).optional().default(DEFAULT_JS_TIMEOUT).describe(`Maximum JavaScript rendering time in ms (${DEFAULT_JS_TIMEOUT} by default, maximum is 20000).`),
  wait_for: z.string().optional().describe('CSS selector to wait for before returning the page content.'),
  proxy: z.enum(['datacenter', 'residential', 'stealth', 'auto']).optional().default(DEFAULT_PROXY_TYPE).describe(`Type of proxy: datacenter, residential, stealth or auto (${DEFAULT_PROXY_TYPE} by default). Residential and stealth requests cost more than datacenter — see the pricing page. auto tries datacenter, then residential, then stealth in one request, moving up when a tier is refused, a datacenter attempt times out with time left for the next tier, or an HTML page request comes back empty, and bills only the tier that worked.`),
  country: z.enum(['us', 'gb', 'de', 'it', 'fr', 'ca', 'es', 'ru', 'jp', 'kr', 'in', 'hk', 'tr']).optional().describe('Country of the proxy to use (US by default).'),
  custom_proxy: z.string().optional().describe('Your own proxy URL in "http://user:password@host:port" format.'),
  device: z.enum(['desktop', 'mobile', 'tablet']).optional().describe('Type of device emulation.'),
  error_on_404: z.boolean().optional().describe('Return error on 404 HTTP status on the target page (false by default).'),
  error_on_redirect: z.boolean().optional().describe('Return error on redirect on the target page (false by default).'),
  js_script: z.string().optional().describe('Custom JavaScript code to execute on the target page. Only webscraping_ai_html runs it; the other tools ignore it.')
};

const urlSchema = z.string().describe(
  'URL of the target page. A URL that points to a private or internal address (loopback, private networks, ' +
    'cloud metadata, internal hostnames) is refused with a 400 and not charged.'
);

// The API's /ai/* input caps. Checked here too, so an oversized call fails
// before any request is made.
const MAX_QUESTION_LENGTH = 10000;
const MAX_FIELDS = 50;
const MAX_FIELD_NAME_LENGTH = 100;
const MAX_FIELD_INSTRUCTION_LENGTH = 1000;

// A string of at most `max` characters, counted in code points like the API and
// JSON Schema's maxLength (zod's .max() counts UTF-16 units, so an emoji would
// count twice).
const cappedString = (max) =>
  z
    .string()
    .refine((s) => [...s].length <= max, { message: `At most ${max} characters` })
    .meta({ maxLength: max });

// Define and register tools
server.registerTool(
  'webscraping_ai_question',
  toolConfig(
    'Ask a Question About a Page',
    "Scrape a web page and have an LLM answer a question about it, using only the page's own content. Returns the answer as plain text. " +
      'If the page lacks the information or the question can\'t be answered from it, the tool returns an error result whose ' +
      'body.error starts with "Invalid page or question", and the credits are refunded. The LLM step is billed on top of the scrape\'s normal cost. ' +
      'Suited to a single fact or short answer; use webscraping_ai_fields for several named values at once, ' +
      'or webscraping_ai_text to read or reason over the whole page yourself. API docs: https://webscraping.ai/docs#ai-question',
    {
      url: urlSchema,
      question: cappedString(MAX_QUESTION_LENGTH).describe(
        'Question or instructions to ask the LLM model about the target page (at most 10,000 characters).'
      ),
      ...commonOptionsSchema
    }
  ),
  async ({ url, question, ...options }) => {
    try {
      const result = await client.question(url, question, options);
      return createSanitizedResponse(result, url);
    } catch (error) {
      return createSanitizedResponse(error.message, url, true);
    }
  }
);

server.registerTool(
  'webscraping_ai_fields',
  toolConfig(
    'Extract Fields from a Page',
    "Scrape a web page and have an LLM extract named values from it, using only the page's own content. " +
      'Returns JSON of the form {"result": {<field>: <value>}} with exactly the requested keys; each value is a string, ' +
      "or null when the page doesn't contain it. Values are never nested objects or arrays, so request a list as a single " +
      "delimited string. The LLM step is billed on top of the scrape's normal cost. API docs: https://webscraping.ai/docs#ai-fields",
    {
      url: urlSchema,
      fields: z
        .record(cappedString(MAX_FIELD_NAME_LENGTH), cappedString(MAX_FIELD_INSTRUCTION_LENGTH))
        .refine((fields) => Object.keys(fields).length <= MAX_FIELDS, {
          message: `At most ${MAX_FIELDS} fields`
        })
        .meta({ maxProperties: MAX_FIELDS })
        .describe(
          'Object mapping each output key to a plain-language instruction describing what to extract for it ' +
            '(at most 50 fields; keys up to 100 characters, instructions up to 1,000).'
        ),
      ...commonOptionsSchema
    }
  ),
  async ({ url, fields, ...options }) => {
    try {
      const result = await client.fields(url, fields, options);
      return createSanitizedResponse(JSON.stringify(result, null, 2), url);
    } catch (error) {
      return createSanitizedResponse(error.message, url, true);
    }
  }
);

server.registerTool(
  'webscraping_ai_html',
  toolConfig(
    'Get Page HTML',
    'Get the full rendered HTML of a web page (with JavaScript execution by default). API docs: https://webscraping.ai/docs#html',
    {
      url: urlSchema,
      return_script_result: z.boolean().optional().describe('Return result of the custom JavaScript code execution.'),
      format: z.enum(['json', 'text']).optional().describe('Response format (json or text).'),
      ...commonOptionsSchema
    }
  ),
  async ({ url, return_script_result, format, ...options }) => {
    try {
      const result = await client.html(url, { ...options, return_script_result });
      const content = format === 'json' ? JSON.stringify({ html: result }) : result;
      return createSanitizedResponse(content, url);
    } catch (error) {
      const errorObj = JSON.parse(error.message);
      return createSanitizedResponse(JSON.stringify(errorObj), url, true);
    }
  }
);

server.registerTool(
  'webscraping_ai_text',
  toolConfig(
    'Get Page Text',
    "Get a web page's main content as Markdown, with boilerplate stripped and structure (headings, lists, links) kept; tables come through as plain text. " +
      'Best for reading a page or passing it to an LLM. API docs: https://webscraping.ai/docs#text',
    {
      url: urlSchema,
      text_format: z.enum(['plain', 'xml', 'json']).optional().default('json').describe('Format of the text response.'),
      return_links: z.boolean().optional().describe('Return links from the page body text.'),
      ...commonOptionsSchema
    }
  ),
  async ({ url, text_format, return_links, ...options }) => {
    try {
      const result = await client.text(url, {
        ...options,
        text_format,
        return_links
      });

      const content = typeof result === 'object' ? JSON.stringify(result) : result;

      return createSanitizedResponse(content, url);
    } catch (error) {
      const errorObj = JSON.parse(error.message);
      return createSanitizedResponse(JSON.stringify(errorObj), url, true);
    }
  }
);

server.registerTool(
  'webscraping_ai_selected',
  toolConfig(
    'Get Selected Element HTML',
    'Get the HTML of the first page element matching a CSS selector. API docs: https://webscraping.ai/docs#selected',
    {
      url: urlSchema,
      selector: z.string().describe('CSS selector to extract content for.'),
      format: z.enum(['json', 'text']).optional().default('json').describe('Response format (json or text).'),
      ...commonOptionsSchema
    }
  ),
  async ({ url, selector, format, ...options }) => {
    try {
      const result = await client.selected(url, selector, options);
      const content = format === 'json' ? JSON.stringify({ html: result }) : result;
      return createSanitizedResponse(content, url);
    } catch (error) {
      const errorObj = JSON.parse(error.message);
      return createSanitizedResponse(JSON.stringify(errorObj), url, true);
    }
  }
);

server.registerTool(
  'webscraping_ai_selected_multiple',
  toolConfig(
    'Get Multiple Selected Elements HTML',
    'Get the HTML of all page elements matching a list of CSS selectors. API docs: https://webscraping.ai/docs#selected-multiple',
    {
      url: urlSchema,
      selectors: z.array(z.string()).describe('Array of CSS selectors to extract content for.'),
      ...commonOptionsSchema
    }
  ),
  async ({ url, selectors, ...options }) => {
    try {
      const result = await client.selectedMultiple(url, selectors, options);
      return createSanitizedResponse(JSON.stringify(result, null, 2), url);
    } catch (error) {
      return createSanitizedResponse(error.message, url, true);
    }
  }
);

// No commonOptionsSchema: /serp ignores the scraping options (js, proxy, timeout...).
// page and pages have maximum 3 in the schema, like the hosted server (Google
// requires sign-in beyond page 3). Location exclusivity and the other ranges
// (radius 1-1000, lat/lon) are checked by the server, whose 400 is not charged.
server.registerTool(
  'webscraping_ai_serp',
  toolConfig(
    'Search Google',
    'Search Google and get parsed results as JSON: organic_results (position, title, link, domain, displayed_link, ' +
      'snippet, date), related_searches, search_information (including spelling corrections) and pagination. ' +
      '10 results per page; position restarts at 1 on every page. Every search runs from one fixed location ' +
      '(location, lat and lon, or uule; otherwise the capital of the gl country), so repeats and later pages stay ' +
      'consistent. Only results pages 1 to 3 are available (Google requires sign-in beyond page 3); pages ' +
      'fetches up to 3 consecutive pages in one call as one de-duplicated list. Priced per ' +
      'results page returned (see https://webscraping.ai/docs#serp); failed searches are not charged. Use it to ' +
      'find pages, then read them with webscraping_ai_text or the other tools.',
    {
      q: z.string().min(1).describe('Search query.'),
      engine: z.enum(['google']).optional().describe('Search engine to query (google by default).'),
      gl: z.string().optional().describe(
        'Two-letter country code for the search, e.g. us, gb, de. Defaults to the country of location, lat/lon or ' +
          'uule, otherwise us.'
      ),
      hl: z.string().optional().describe('Two-letter language code for the results, e.g. en, de, fr (en by default).'),
      page: z.number().int().min(1).max(3).optional().describe(
        'Results page number, 10 results per page, from 1 to 3 (1 by default); Google requires sign-in beyond page 3.'
      ),
      pages: z.number().int().min(1).max(3).optional().describe(
        'Number of consecutive results pages to fetch in one call, starting at page, from 1 to 3 (1 by default); ' +
          'a run that would go past page 3 stops there. Duplicates across pages are removed, position counts ' +
          'through the combined list and each result gets a page field.'
      ),
      location: z.string().optional().describe(
        'Where the search runs from: a location name such as Austin,Texas,United States or Austin, TX, or an id ' +
          'from webscraping_ai_serp_locations. Large cities also match local names, e.g. Москва. An unknown name ' +
          'returns an error and is not charged. Cannot be combined with uule, lat or lon.'
      ),
      uule: z.string().optional().describe(
        'Google-encoded location (w+CAIQICI… or a+…). Cannot be combined with location, lat or lon.'
      ),
      lat: z.number().finite().optional().describe(
        'Latitude of the search origin in decimal degrees, from -90 to 90. Requires lon; cannot be combined with ' +
          'location or uule.'
      ),
      lon: z.number().finite().optional().describe(
        'Longitude of the search origin in decimal degrees, from -180 to 180. Requires lat; cannot be combined ' +
          'with location or uule.'
      ),
      radius: z.number().int().min(1).optional().describe('Radius in meters around location or lat/lon, from 1 to 1000.'),
      disable_content_sandboxing: z.boolean().optional().describe(
        'Return the raw result without the external-content security boundaries that guard against prompt ' +
          'injection (false by default).'
      )
    }
  ),
  async ({ q, lat, lon, disable_content_sandboxing, ...options }) => {
    // minLength: 1 in the schema (kept identical to the remote server) still lets
    // whitespace through; reject it here with the same message the remote server uses.
    // q itself is sent untrimmed.
    if (q.trim() === '') {
      return createSanitizedResponse(JSON.stringify({ message: 'q must be a non-empty search query' }), null, true);
    }
    if (lat !== undefined) options.lat = formatCoordinate(lat);
    if (lon !== undefined) options.lon = formatCoordinate(lon);
    let source;
    try {
      // Inside the try: a lone surrogate makes encodeURIComponent throw "URI malformed".
      source = googleSearchUrl(q);
      const result = await client.serp(q, options);
      const text = JSON.stringify(result, null, 2);
      // Strict comparison: only a literal true drops the security boundaries.
      if (disable_content_sandboxing === true) return { content: [{ type: 'text', text }] };
      return createSanitizedResponse(text, source);
    } catch (error) {
      return createSanitizedResponse(error.message, source, true);
    }
  }
);

// Our own location catalog, not third-party content: no sandbox banners, no
// disable_content_sandboxing and closed-world, like the account tool. Free on the server.
server.registerTool(
  'webscraping_ai_serp_locations',
  toolConfig(
    'Look Up Search Locations',
    'Look up names for the location parameter of webscraping_ai_serp. Returns up to 10 matching locations as ' +
      'JSON, most populous first, each with id, name, canonical_name (pass it as location), country_code, ' +
      'target_type (e.g. City, State, Country), reach (approximate population) and gps ([longitude, latitude]). ' +
      'Matches English names, e.g. petersburg. Free. API docs: https://webscraping.ai/docs#serp-locations',
    {
      q: z.string().optional().describe(
        'Part of a location name, e.g. austin. Without it, the most populous locations are returned.'
      ),
      limit: z.number().int().min(1).optional().describe(
        'Maximum number of locations to return, from 1 to 10 (10 by default).'
      )
    },
    false
  ),
  async (options) => {
    try {
      const result = await client.serpLocations(options);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: error.message }], isError: true };
    }
  }
);

// No commonOptionsSchema: /data picks js and proxy itself (js on where the site
// needs it, proxy=auto). The URL is never checked client-side: some sites have
// dedicated parsers, and the server learns the structure of any other page.
server.registerTool(
  'webscraping_ai_data',
  toolConfig(
    'Get Structured Site Data',
    DATA_TOOL_DESCRIPTION,
    {
      url: z.string().min(1).describe(
        'Normal URL of any public web page, e.g. https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html. ' +
          'Sent as-is; the site and page type are detected from it. ' +
          'A URL that points to a private or internal address is refused with a 400 and not charged.'
      ),
      country: z.string().optional().describe(
        'Two-letter country code of the proxy used to fetch the page, e.g. us, gb, de. Without it, Indeed country sites ' +
          "(e.g. uk.indeed.com) use that site's country and everything else uses us. Some dedicated parsers use a " +
          "fixed route and ignore it; their results always follow the URL's site."
      ),
      transcript: z.boolean().optional().describe(
        "Video pages on sites with a dedicated parser only. Also fetch the video's transcript into data.transcript (null when no matching captions " +
          'are available; false by default). If the transcript fetch fails, the whole request fails with a 500 and is ' +
          'not charged.'
      ),
      transcript_language: z.string().optional().describe(
        'With transcript: true. Caption language to pick, e.g. en, de. Without it, English is ' +
          'preferred, then the first available track; if the video has no captions in that language, data.transcript ' +
          'is null.'
      ),
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe(
        'Extra site-specific query parameters sent to the API as-is, as an object of string, number or boolean ' +
          'values, for parameters added after this tool was released. Must not contain url, api_key or the ' +
          'parameters above.'
      ),
      disable_content_sandboxing: z.boolean().optional().describe(
        'Return the raw result without the external-content security boundaries that guard against prompt ' +
          'injection (false by default).'
      )
    }
  ),
  async ({ url, params, disable_content_sandboxing, ...options }) => {
    // min(1) in the schema (kept identical to the remote server) still lets
    // whitespace through; reject it here with the same message the remote server uses.
    // url itself is sent untrimmed and otherwise unvalidated.
    if (url.trim() === '') {
      return createSanitizedResponse(JSON.stringify({ message: DATA_BLANK_URL_MESSAGE }), null, true);
    }
    const extra = params ?? {};
    const problem = dataParamsProblem(extra);
    if (problem) {
      return createSanitizedResponse(JSON.stringify({ message: problem }), url, true);
    }
    try {
      const result = await client.data(url, { ...extra, ...options });
      const text = JSON.stringify(result, null, 2);
      // Strict comparison: only a literal true drops the security boundaries.
      if (disable_content_sandboxing === true) return { content: [{ type: 'text', text }] };
      return createSanitizedResponse(text, url);
    } catch (error) {
      return createSanitizedResponse(error.message, url, true);
    }
  }
);

server.registerTool(
  'webscraping_ai_account',
  toolConfig(
    'Get Account Status',
    'Get your WebScraping.AI account status: email, remaining API credits, and concurrency. API docs: https://webscraping.ai/docs#account',
    {},
    false
  ),
  async () => {
    try {
      const result = await client.account();
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: error.message }],
        isError: true
      };
    }
  }
);

const transport = new StdioServerTransport();
server.connect(transport).then(() => {
}).catch(err => {
  console.error('Failed to connect to transport:', err);
  process.exit(1);
});
