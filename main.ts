// Fathom reads the sealed snapshot, scores every pre-token protocol with dashboard/logic.js,
// and writes the ranked board, the page data, the dashboard, the screenshots and the dossier.
// The grader runs this file with Node 22, no network, and no installed packages.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, explain, farmSteps, parseSnapshot } from './dashboard/logic.js';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((item) => item.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`fathom: no snapshot at ${inputFile}\n`);
  process.exit(2);
}

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`fathom: board refused: ${issue}\n`);
  process.exit(1);
}

// The page rebuilds each value from the fit inside data.js. A JSON round trip must not move a dollar.
const echoed = JSON.parse(JSON.stringify(radar)) as typeof radar;
for (let i = 0; i < echoed.rows.length; i++) {
  const row = echoed.rows[i]!;
  const again = explain(row, echoed.fit).implied;
  if (again !== row.implied_value_usd) {
    process.stderr.write(`fathom: ${row.slug} recomputes to ${again}, board has ${row.implied_value_usd}\n`);
    process.exit(1);
  }
  const steps = farmSteps(row, echoed.fit.as_of);
  const original = board[i]!.farm_steps;
  if (steps.length !== original.length || steps.some((step, n) => step !== original[n])) {
    process.stderr.write(`fathom: ${row.slug} farm plan does not round-trip\n`);
    process.exit(1);
  }
}

const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`fathom: screenshots/ holds ${shots.length} images; need the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`fathom: screenshots/${name} is not a plain image name\n`);
    process.exit(1);
  }
}

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

const top = board[0]!;
process.stdout.write(
  `fathom: ${snapshot.protocols.length} protocols, ${radar.counts.watchlist} on the watchlist, ${board.length} rows (${radar.counts.early} early, ${radar.counts.live} live peers)\n` +
    `fathom: fit peers ${radar.fit.peer_count}, in-sample R2 ${radar.fit.r2_in.toFixed(3)}, 5-fold R2 ${radar.fit.r2_oof.toFixed(3)}, half-split R2 ${radar.fit.r2_half.toFixed(3)}, MdAPE ${(radar.fit.mdape_oof * 100).toFixed(1)}%\n` +
    `fathom: rank 1 ${top.name} (${top.slug}) implied $${top.implied_value_usd}\n` +
    `fathom: wrote ${join(out, 'board.json')}, data.js, dashboard, screenshots (${shots.length}) and dossier.json\n`,
);
