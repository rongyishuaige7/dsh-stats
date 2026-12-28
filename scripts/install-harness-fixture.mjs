import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// npm's prerelease peer ranges can select the next RC and mix incompatible
// Harness modules. Pin the complete upstream module closure to one release.
const [version, directory] = process.argv.slice(2);
assert(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version || ''), 'provide an exact Harness version');
assert(directory, 'provide an isolated fixture directory');
const root = resolve(directory);
assert(!existsSync(join(root, 'package.json')) && !existsSync(join(root, 'node_modules')), 'fixture directory already contains an installation');
const dependencies = {}, exact = {};
const scoped = names => names.map(name => '@deepseek-ai/' + name);
// 0.2.3 split dsh-session: the session store (ctx.sessions) and the persisted
// session data service (ctx.sessionData) are separate packages. Older releases
// do not publish them, so they are probed rather than required.
const optional = new Set(scoped(['dsh-session-store', 'dsh-session-data-persisted']));
let pending = [...scoped(['dsh-session-projection', 'dsh-session-projection-cache', 'dsh-session-persistence-jsonl',
  'dsh-token-meter', 'dsh-session-stats', 'dsh-storage-json', 'dsh-typert-protocol', 'dsh-typert-loader']), ...optional];
const skipped = new Set();
// The registry answers 502 or drops a connection now and then; one bad answer
// must not fail the job. A missing version (404) is an answer, not a fault.
async function fetchManifest(name, attempts = 4) {
  const url = 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/' + version;
  for (let attempt = 1; ; attempt++) {
    let fault;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (response.status !== 429 && response.status < 500) return response;
      fault = 'HTTP ' + response.status;
      if (attempt === attempts) return response;
    } catch (error) {
      if (attempt === attempts) throw error;
      fault = error.cause?.code || error.name;
    }
    console.warn(`${name}@${version}: ${fault}, trying again (${attempt}/${attempts - 1})`);
    await delay(1000 * 2 ** (attempt - 1));
  }
}
while (pending.length) {
  const batch = [...new Set(pending)].filter(name => !dependencies[name] && !skipped.has(name));
  pending = [];
  for (let i = 0; i < batch.length; i += 8) {
    const manifests = await Promise.all(batch.slice(i, i + 8).map(async name => {
      const response = await fetchManifest(name);
      if (response.status === 404 && optional.has(name)) {
        skipped.add(name);
        return null;
      }
      assert(response.ok, `${name}@${version}: registry HTTP ${response.status}`);
      const manifest = await response.json();
      assert.equal(manifest.version, version);
      dependencies[name] = version;
      return manifest;
    }));
    for (const manifest of manifests.filter(Boolean)) {
      const specs = { ...manifest.dependencies, ...manifest.peerDependencies };
      pending.push(...Object.keys(specs).filter(name => name.startsWith('@deepseek-ai/dsh-') && !dependencies[name]));
      // Releases may pin their Cordis runtime exactly (0.1.5-rc.3: cordis 4.0.2,
      // cordis-plugin-loader 1.0.3); unpinned, npm selects newer conflicting peers.
      for (const [name, spec] of Object.entries(specs)) {
        if (!name.startsWith('@deepseek-ai/') || name.startsWith('@deepseek-ai/dsh-') || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec)) continue;
        assert(!exact[name] || exact[name] === spec, `${name}: conflicting exact pins ${exact[name]} and ${spec}`);
        exact[name] = spec;
      }
    }
  }
}
mkdirSync(root, { recursive: true });
writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'dsh-stats-harness-fixture', private: true, dependencies: { ...dependencies, ...exact } }, null, 2) + '\n');
// Do not run arbitrary install scripts from the fixture closure. Only the known
// native addon that older releases load (fs-ext, 0.1.x file locking) is built.
const npm = (args, label) => {
  const result = spawnSync('npm', args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, label);
};
npm(['install', '--no-fund', '--no-audit', '--ignore-scripts'], 'fixture npm installation failed');
const native = ['fs-ext'].filter(name => existsSync(join(root, 'node_modules', name, 'package.json')));
if (native.length) npm(['rebuild', ...native], 'fixture native addon build failed');
console.log(`Installed ${Object.keys(dependencies).length} pinned Harness modules at ${root}`);
