// Runs the test suites one after another (they share the local test database) and prints a summary.
// node run.mjs           quick set, Chrome engine (about 15 minutes)
// node run.mjs --full    everything, Chrome and Safari engines (about an hour)
// node run.mjs client staff   just those suites (Chrome engine; add --webkit for the Safari engine)
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const QUICK = [['rules'], ['fn'], ['client'], ['staff'], ['calm'], ['newver'], ['eventfix'], ['multi'], ['del'], ['recheck'], ['qa']];
const FULL = [...QUICK, ['admin'], ['signal'], ['load'], ['update'],
  ['client', 'webkit'], ['staff', 'webkit'], ['signal', 'webkit'], ['multi', 'webkit'], ['del', 'webkit']];
const named = args.filter(a => !a.startsWith('--'));
const list = named.length ? named.map(n => [n, args.includes('--webkit') ? 'webkit' : 'chromium']) : args.includes('--full') ? FULL : QUICK;
const results = [];
for (const [suite, engine = 'chromium'] of list) {
  const file = suite === 'fn' ? 'fn.cjs' : suite + '.mjs';
  const once = () => {
    const t0 = Date.now();
    const r = spawnSync('node', [file], { cwd: HERE, env: { ...process.env, ENGINE: engine, PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS: '1' }, encoding: 'utf8', timeout: 25 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/== (\d+)\/(\d+) passed/);
    const fails = out.split('\n').filter(l => /^\s+FAIL /.test(l));
    return { pass: m ? +m[1] : 0, total: m ? +m[2] : 0, fails, secs: Math.round((Date.now() - t0) / 1000), out };
  };
  let r = once(), retried = false;
  // Some checks are timing-sensitive on a busy machine: a failing suite gets one more run before it counts.
  if (!r.total || r.pass < r.total) { retried = true; r = once(); }
  const ok = r.total > 0 && r.pass === r.total;
  results.push({ suite, engine, ...r, ok, retried });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${suite} [${engine}]  ${r.pass}/${r.total}  ${r.secs}s${retried && ok ? '  (passed on second run)' : ''}`);
  if (!ok) { console.log(r.fails.join('\n') || r.out.split('\n').slice(-25).join('\n')); }
}
const bad = results.filter(r => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} suites passed`);
process.exit(bad.length ? 1 : 0);
