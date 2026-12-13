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

const TEST_PAGE = fileURLToPath(new URL('./fixtures/test-page.html', import.meta.url));

export interface StubApi {
  /** Origin of the stub, e.g. http://127.0.0.1:53123 */
  url: string;
  /** The `text` of every /v1/check request received, in order. */
  checkedTexts: string[];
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
      if (request.method === 'POST' && url.pathname === '/v1/check') {
        const body = JSON.parse(await readBody(request)) as { text: string };
        checkedTexts.push(body.text);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ suggestions: findTypos(body.text) }));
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
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
