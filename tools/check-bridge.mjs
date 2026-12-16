#!/usr/bin/env node
// Call Helper ⇄ Demo Training: do both sides still fit together?
//
//   node tools/check-bridge.mjs [path/to/demo_builder]
//
// Run it after changing either extension's connection code, shared/bridge.js,
// a manifest, or the checklist rule. No dependencies, no browser: it reads
// both folders and runs the pure parts of the connection. Exit code 1 if
// anything doesn't fit. Demo Training's folder defaults to ../demo_builder.
// SPDX-License-Identifier: MIT

import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const CH = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DT = resolve(process.argv[2] || join(CH, '..', 'demo_builder'));
const read = (root, f) => readFileSync(join(root, f), 'utf8');

let failed = 0;
function check(ok, label, detail) {
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n    ${detail}` : ''}`);
  if (!ok) failed++;
}

if (!existsSync(join(DT, 'manifest.json'))) {
  console.error(`Demo Training not found at ${DT}. Pass its folder: node tools/check-bridge.mjs /path/to/demo_builder`);
  process.exit(2);
}

// ---------- the shared file ----------
const bridgeCh = read(CH, 'shared/bridge.js');
const bridgeDt = read(DT, 'shared/bridge.js');
check(bridgeCh === bridgeDt, 'shared/bridge.js is the same in both extensions',
  'Copy the one you changed over the other.');

const ctx = { console, URLSearchParams };
vm.createContext(ctx);
vm.runInContext(`${bridgeCh}\nthis.BRIDGE = BRIDGE;`, ctx);
const { BRIDGE } = ctx;

// ---------- IDs ----------
// Chrome's ID for an unpacked extension: SHA-256 of its folder path, first
// 32 hex digits, written with the letters a–p.
const unpackedId = (dir) => createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
check(BRIDGE.demoTrainingIds[0] === unpackedId(DT), `Demo Training's unpacked ID is ${unpackedId(DT)}`,
  `bridge.js says ${BRIDGE.demoTrainingIds[0]}. Moved the folder? Update demoTrainingIds.`);
check(BRIDGE.callHelperIds[0] === unpackedId(CH), `Call Helper's unpacked ID is ${unpackedId(CH)}`,
  `bridge.js says ${BRIDGE.callHelperIds[0]}. Moved the folder? Update callHelperIds.`);

// ---------- manifests and loading order ----------
const chManifest = JSON.parse(read(CH, 'manifest.json'));
const war = (chManifest.web_accessible_resources || []).find((w) => (w.resources || []).includes(BRIDGE.embedPath.split('?')[0]));
check(!!war, `Call Helper's manifest lets ${BRIDGE.embedPath.split('?')[0]} be shown elsewhere`);
check(!!war && JSON.stringify([...(war.extension_ids || [])].sort()) === JSON.stringify([...BRIDGE.demoTrainingIds].sort()),
  "…and only to Demo Training's IDs", `manifest: ${JSON.stringify(war && war.extension_ids)}, bridge.js: ${JSON.stringify(BRIDGE.demoTrainingIds)}`);

const dtBg = read(DT, 'background.js');
const chBg = read(CH, 'background.js');
const chPanel = read(CH, 'sidepanel/panel.html');
check(/importScripts\([^)]*'shared\/bridge\.js'/.test(dtBg), "Demo Training's background loads shared/bridge.js");
check(/importScripts\([^)]*'shared\/bridge\.js'[^)]*'shared\/demotraining\.js'/.test(chBg), "Call Helper's background loads bridge.js before demotraining.js");
check(chPanel.indexOf('shared/bridge.js') > -1 && chPanel.indexOf('shared/bridge.js') < chPanel.indexOf('shared/demotraining.js'),
  "Call Helper's panel loads bridge.js before demotraining.js");

// ---------- messages ----------
const handles = (src, type) => new RegExp(`case '${type}'`).test(src);
BRIDGE.messages.toDemoTraining.forEach((t) => check(handles(dtBg, t), `Demo Training answers ${t}`));
BRIDGE.messages.toCallHelper.forEach((t) => check(handles(chBg, t), `Call Helper answers ${t}`));

const chSrc = read(CH, 'shared/demotraining.js') + chBg;
const sentToDt = [...chSrc.matchAll(/chDt\(\{\s*type:\s*'(\w+)'/g)].map((m) => m[1]);
const sentToCh = [...dtBg.matchAll(/sendMessage\(id,\s*\{\s*type:\s*'(\w+)'/g)].map((m) => m[1]);
[...new Set(sentToDt)].forEach((t) => check(BRIDGE.messages.toDemoTraining.includes(t), `Call Helper only sends listed messages: ${t}`));
[...new Set(sentToCh)].forEach((t) => check(BRIDGE.messages.toCallHelper.includes(t), `Demo Training only sends listed messages: ${t}`));

// ---------- actions ----------
const block = (dtBg.match(/const BRIDGE_ACTIONS = \{([\s\S]*?)\n\};/) || [])[1] || '';
const dtActions = [...block.matchAll(/^ {2}(?:async\s+)?(\w+)\s*\(/gm)].map((m) => m[1]);
BRIDGE.actions.forEach((a) => check(dtActions.includes(a), `Demo Training does the action ${a}`));
const used = [...chSrc.matchAll(/chDtAction\('(\w+)'/g)].map((m) => m[1]);
[...new Set(used)].forEach((a) => check(BRIDGE.actions.includes(a), `Call Helper only asks for listed actions: ${a}`));

// ---------- the checklist rule ----------
const rule = BRIDGE_CHECK_LINE_SOURCE();
function BRIDGE_CHECK_LINE_SOURCE() { return vm.runInContext('BRIDGE_CHECK_LINE.source', ctx); }
[['sidepanel/sidepanel.js', /const CHECK_LINE = \/(.*)\/;/], ['content/player.js', /const CHECK_LINE = \/(.*)\/;/]].forEach(([f, re]) => {
  const m = read(DT, f).match(re);
  check(!!m && m[1] === rule, `Demo Training's ${f} reads checklist lines the same way`, m ? `${m[1]}\n    vs ${rule}` : 'CHECK_LINE not found');
});

// ---------- a tour, end to end ----------
const tour = {
  id: 't1', name: 'Acme demo', createdAt: 1, aiContext: { goal: 'Show reporting' },
  steps: [
    { id: 's1', title: 'Reporting', body: 'Why it matters', selector: '#report', rect: { x: 1 },
      notes: 'Say hello\n[ ] Ask about their current tool\n- [x] Show the export' },
    { id: 's2', title: 'Pricing', body: '', selector: '.price', notes: 'No boxes here' },
  ],
};
const state = vm.runInContext(`bridgeState(${JSON.stringify({
  version: 'test', tours: { t1: tour }, playback: { tourId: 't1', stepIndex: 0, round: 0 }, ticks: { s1: [true] },
})})`, ctx);
const sent = JSON.stringify(state);
check(!/selector|"rect"/.test(sent), 'The snapshot never carries page selectors');
check(JSON.stringify(state.playing && state.playing.checks) === JSON.stringify({ s1: [true, true] }),
  'Ticks in the snapshot: ticked by hand, or [x] as written', JSON.stringify(state.playing && state.playing.checks));

// Call Helper reading that tour.
const chCtx = { console, URLSearchParams, chrome: {}, setTimeout, Date };
vm.createContext(chCtx);
vm.runInContext(`${bridgeCh}\n${read(CH, 'shared/text.js')}\n${read(CH, 'shared/demotraining.js')}\nthis.pb = chPlaybookFromTour(${JSON.stringify(state.playing.tour)});
this.back = this.pb.mustCover.map((i) => bridgeParseCheckId(i.id)).filter(Boolean);`, chCtx);
const back = JSON.parse(JSON.stringify(chCtx.back));
check(back.length === 2 && back.every((b) => state.playing.checks[b.stepId] && b.n < state.playing.checks[b.stepId].length),
  "Call Helper's must-cover items line up with Demo Training's checklist boxes", JSON.stringify(back));

console.log(failed ? `\n${failed} problem${failed === 1 ? '' : 's'}.` : '\nBoth sides fit.');
process.exit(failed ? 1 : 0);
