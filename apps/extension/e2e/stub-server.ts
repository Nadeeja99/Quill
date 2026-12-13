// A stand-in for the Quill API, plus a static server for the test page. It flags a
// fixed list of typos, with UTF-16 offsets (plain JavaScript string indices).
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

const TYPOS: Record<string, string> = {
  teh: 'the',
  wrng: 'wrong',
  recieve: 'receive',
};

// The stub "rewrites" by swapping a few fixed words, whatever tone is asked for.
const REWRITES: [RegExp, string][] = [
  [/\bhey\b/g, 'Hello'],
  [/\bwanna\b/g, 'want to'],
  [/\bworld\b/g, 'everyone'],
  [/\bSecond\b/g, 'Another'],
];

function rewrite(text: string): string {
  return REWRITES.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );
}

function detectTones(text: string) {
  if ((text.match(/\w+/g) ?? []).length < 3) return [];
  return /sorry/i.test(text)
    ? [{ label: 'unsure', score: 0.9 }]
    : [
        { label: 'friendly', score: 0.8 },
        { label: 'confident', score: 0.4 },
      ];
}

const TEST_PAGE = fileURLToPath(new URL('./fixtures/test-page.html', import.meta.url));

export interface StubApi {
  /** Origin of the stub, e.g. http://127.0.0.1:53123 */
  url: string;
  /** The `text` of every /v1/check request received, in order. */
  checkedTexts: string[];
  /** Every /v1/rewrite request received, in order. */
  rewriteRequests: { text: string; tone: string }[];
  /** The `text` of every /v1/tone/detect request received, in order. */
  toneTexts: string[];
  /** The X-Client-Id header of every /v1/* request received, in order (null when absent). */
  clientIds: (string | null)[];
  close(): Promise<void>;
}

function findTypos(text: string) {
  const suggestions = [];
  for (const [typo, fix] of Object.entries(TYPOS)) {
    for (const match of text.matchAll(new RegExp(`\\b${typo}\\b`, 'g'))) {
      suggestions.push({
        id: `${typo}-${match.index}`,
        start: match.index,
        end: match.index + typo.length,
        original: typo,
        replacement: fix,
        type: 'spelling',
        explanation: `Possible spelling mistake: “${typo}”.`,
        confidence: 0.9,
        source: 'rules',
      });
    }
  }
  return suggestions.sort((a, b) => a.start - b.start);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startStubApi(): Promise<StubApi> {
  const checkedTexts: string[] = [];
  const rewriteRequests: { text: string; tone: string }[] = [];
  const toneTexts: string[] = [];
  const clientIds: (string | null)[] = [];

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://stub');
      if (request.method === 'GET' && url.pathname === '/test-page.html') {
        const headers: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8' };
        // ?csp=strict serves the page the way Gmail-like sites do: no inline styles or
        // scripts allowed, no connections to other origins.
        if (url.searchParams.get('csp') === 'strict') {
          headers['Content-Security-Policy'] =
            "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'";
        }
        response.writeHead(200, headers);
        response.end(await readFile(TEST_PAGE));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            status: 'ok',
            version: 'stub',
            languagetool: true,
            redis: true,
            llm_configured: true,
          }),
        );
        return;
      }
      if (url.pathname.startsWith('/v1/')) {
        const header = request.headers['x-client-id'];
        clientIds.push(typeof header === 'string' ? header : null);
      }
      if (request.method === 'POST' && url.pathname === '/v1/check') {
        const body = JSON.parse(await readBody(request)) as { text: string };
        checkedTexts.push(body.text);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ suggestions: findTypos(body.text) }));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1/tone/detect') {
        const body = JSON.parse(await readBody(request)) as { text: string };
        toneTexts.push(body.text);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ tones: detectTones(body.text) }));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1/rewrite') {
        const body = JSON.parse(await readBody(request)) as { text: string; tone: string };
        rewriteRequests.push(body);
        // A text that mentions "budget" stands for a rewrite the API discards.
        if (body.text.includes('budget')) {
          response.writeHead(502, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ detail: 'rewrite discarded' }));
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ rewritten: rewrite(body.text), notes: null }));
        return;
      }
      response.writeHead(404).end();
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    checkedTexts,
    rewriteRequests,
    toneTexts,
    clientIds,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        // The browser keeps connections open between requests; without this, close()
        // waits for them.
        server.closeAllConnections();
      }),
  };
}
