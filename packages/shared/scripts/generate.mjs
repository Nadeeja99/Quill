// Regenerates src/generated.ts from the FastAPI OpenAPI schema.
// Run with `pnpm gen:types` from the repo root after changing apps/api schemas.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const apiDir = resolve(packageDir, '../../apps/api');

const schema = execFileSync('uv', ['run', '--quiet', 'python', '-m', 'quill_api.export_openapi'], {
  cwd: apiDir,
  encoding: 'utf8',
});
writeFileSync(resolve(packageDir, 'openapi.json'), schema);

execFileSync('pnpm', ['exec', 'openapi-typescript', 'openapi.json', '-o', 'src/generated.ts'], {
  cwd: packageDir,
  stdio: 'inherit',
});
