const { ok } = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const temporary = mkdtempSync(join(tmpdir(), 'enqueuer-package-'));
const consumer = join(temporary, 'consumer');
const npmCache = process.env.ENQUEUER_NPM_CACHE || join(temporary, 'npm-cache');
const npm = process.env.npm_execpath;
const env = { ...process.env };
delete env.NODE_PATH;

function node(args, cwd, stdio = 'inherit') {
  return execFileSync(process.execPath, args, { cwd, env, encoding: 'utf8', stdio });
}

try {
  ok(npm, 'Use npm run smoke:package so its npm executable path is available');
  const packOutput = node(
    [npm, 'pack', '--json', '--ignore-scripts', '--cache', npmCache, '--pack-destination', temporary],
    root,
    ['ignore', 'pipe', 'inherit']
  );
  const [{ filename }] = JSON.parse(packOutput);

  mkdirSync(consumer);
  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify({
      private: true,
      scripts: { 'smoke:cli': 'enqueuer --help && nqr --help && nqr --protocols-description http' }
    })
  );
  node(
    [npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', npmCache, join(temporary, filename)],
    consumer
  );

  node(
    ['-e', 'require("node:assert/strict").equal(typeof require("enqueuer").EnqueuerRunner, "function")'],
    consumer
  );
  writeFileSync(
    join(consumer, 'consumer.ts'),
    [
      "import { EnqueuerRunner, type InputTaskModel } from 'enqueuer';",
      'const taskName: InputTaskModel["name"] = "package smoke check";',
      'const runner: EnqueuerRunner = new EnqueuerRunner();',
      'void [taskName, runner];'
    ].join('\n')
  );
  node(
    [require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--module', 'node16', 'consumer.ts'],
    consumer
  );

  for (const alias of ['enqueuer', 'nqr']) {
    const shim = process.platform === 'win32' ? `${alias}.cmd` : alias;
    ok(existsSync(join(consumer, 'node_modules', '.bin', shim)), `Missing installed CLI alias: ${alias}`);
  }
  node([npm, 'run', 'smoke:cli'], consumer);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
