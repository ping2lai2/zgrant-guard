#!/usr/bin/env node
// Records the realistic (non-demo) ZGrant Guard flow as separate 1920x1080 mp4 scenes with
// highlighted buttons, a visible cursor and a persona badge ("who is acting").
//
// Part 1 (before the real payment):  node docs/video/recorder/record.mjs part1 --base http://127.0.0.1:5178
// Part 2 (after paying in Zingo):    node docs/video/recorder/record.mjs part2 --base http://127.0.0.1:5178 --txid <64-hex>
//
// Needs: grant server + web dev server running, Google Chrome, ffmpeg. Output: docs/video/footage/.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchChrome, SceneRecorder, sleep } from './cdp.mjs';

const args = process.argv.slice(2);
const part = args[0];
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const BASE = opt('base', 'http://127.0.0.1:5178');
const ROOT = resolve(new URL('../../../', import.meta.url).pathname);
const OUT = resolve(opt('out', join(ROOT, 'docs/video/footage')));
const DL = join(OUT, 'downloads');
mkdirSync(DL, { recursive: true });
const STATE = join(OUT, 'state.json');
const MANIFEST = join(OUT, 'manifest.json');

// Realistic grant. Recipient = the team's own testnet recipient wallet.
const GRANT = {
  id: opt('grant', 'zcg-2027-wallet-audit'),
  members: [
    { id: 'boris', name: 'Boris Lee' },
    { id: 'dana', name: 'Dana Ortiz' },
    { id: 'aliya', name: 'Aliya Nurlanova' },
  ],
  recipient: 'utest13l6js8f0kg2hhr84jhvc03kwtf4t3ul58l53w6e2msprje2zf0g92v9l685m8rdzpwjcftkvfufn6kw97fs9hxxetd487kvmmqpk344n',
  amount: '0.01',
  memo: 'M1: Orchard wallet accessibility audit - final report',
};
const P = {
  coord: { name: 'Grant coordinator', role: 'foundation secretary' },
  boris: { name: 'Boris', role: 'committee member · own laptop' },
  dana: { name: 'Dana', role: 'committee member · own phone' },
  aliya: { name: 'Aliya', role: 'committee member · conflict of interest' },
  treasurer: { name: 'Treasurer', role: 'foundation wallet' },
  recipient: { name: 'Grantee', role: 'recipient' },
  auditor: { name: 'Auditor', role: 'anyone, offline' },
};

const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { scenes: {} };
const saveManifest = () => writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));

const ONLY = opt('only');
async function scene(name, fn, tabs) {
  if (ONLY && !name.startsWith(ONLY)) return;
  console.log(`● ${name}`);
  const rec = new SceneRecorder(OUT, name);
  const api = { show: (t) => rec.show(t), rec };
  await fn(api);
  await sleep(600);
  for (const t of tabs) await t.caption('').catch(() => {});
  manifest.scenes[name] = await rec.stop();
  rmSync(join(OUT, 'frames', name), { recursive: true, force: true });
  saveManifest();
  console.log(`  → ${name}.mp4 (${manifest.scenes[name].seconds}s)`);
}

async function part1(browser) {
  const coord = await browser.newTab(P.coord);
  const boris = await browser.newTab(P.boris);
  const dana = await browser.newTab(P.dana);
  const aliya = await browser.newTab(P.aliya);
  const treasurer = await browser.newTab(P.treasurer);
  const all = [coord, boris, dana, aliya, treasurer];
  let invites = {};

  await scene('S3_create_grant', async ({ show }) => {
    await coord.goto(`${BASE}/`);
    await show(coord);
    await coord.caption('The foundation creates a grant: no keys, no accounts');
    await sleep(1200);
    await coord.point({ text: 'Create a grant', exact: true });
    await coord.waitText('Committee members');
    await coord.type({ placeholder: 'e.g. zcg-2026-01' }, GRANT.id);
    for (const [i, m] of GRANT.members.entries()) {
      await coord.type({ placeholder: `member-${i + 1}` }, m.id, { perChar: 40 });
      await coord.type({ placeholder: 'e.g. Alice', nth: i }, m.name, { perChar: 30 });
    }
    await coord.caption('Aliya declares a conflict of interest on milestone m1');
    await coord.point({ text: '+ Add recusal' });
    await coord.type({ label: 'Recused member ID' }, 'aliya', { perChar: 60 });
    await coord.caption('The first payout: shielded testnet address, amount, public memo');
    await coord.type({ placeholder: 'utest1' }, GRANT.recipient, { perChar: 25, chunk: 12 });
    await coord.type({ placeholder: 'e.g. 0.01' }, GRANT.amount, { perChar: 80 });
    await coord.type({ placeholder: 'Human-readable' }, GRANT.memo, { perChar: 18, chunk: 2 });
    await coord.caption('');
    await coord.point({ text: 'Create grant & get invite links' });
    await coord.waitText('Invite your committee');
    await coord.caption('Each member gets a personal invite link (sent via Telegram, email…)');
    await sleep(2500);
    const text = await coord.pageText();
    for (const m of GRANT.members) {
      const re = new RegExp(`(https?://\\S+/#/g/${GRANT.id}/invite/${m.id}/[\\w-]+)`);
      invites[m.id] = text.match(re)?.[1];
      if (!invites[m.id]) throw new Error(`invite link for ${m.id} not found`);
    }
    await coord.point({ text: 'Copy', nth: 0, }, { click: false, hold: 1500 });
  }, all);

  await scene('S4_member_keys', async ({ show }) => {
    await boris.goto(invites.boris);
    await show(boris);
    await boris.caption('Boris opens his invite and creates his own key in the browser');
    await sleep(1500);
    await boris.point({ text: 'Create my key', exact: true });
    await boris.waitText('Done');
    await boris.caption('Only the public key goes to the server. The secret key never leaves his device');
    await sleep(2800);
    await show(coord);
    await coord.caption('The coordinator sees keys arrive live (Dana and Aliya do the same on their devices)');
    await coord.waitText('Key set', 15000).catch(() => {});
    for (const [tab, id] of [[dana, 'dana'], [aliya, 'aliya']]) {
      await tab.goto(invites[id]);
      await tab.point({ text: 'Create my key', exact: true }, { hold: 100, after: 100 });
      await tab.waitText('Done');
    }
    await coord.waitText('3 of 3 keys registered', 20000);
    await sleep(1800);
    await coord.caption('All keys registered: fix the rules and open voting');
    await coord.point({ text: 'Fix rules & start voting', enabled: true }, { hold: 1200 });
    await coord.waitText('voting started', 15000).catch(() => {});
    await sleep(2200);
  }, all);

  await scene('S5_committee_vote', async ({ show }) => {
    await show(boris);
    await boris.caption('Boris sees only his own job: check, then sign');
    await boris.point({ text: 'Open grant page' });
    await boris.waitText('Endorse rules as boris');
    await sleep(1200);
    await boris.point({ text: 'Endorse rules as boris' });
    await sleep(1000);

    await dana.point({ text: 'Open grant page' }, { hold: 50, after: 50 });
    await dana.waitText('Endorse rules as dana');
    await show(dana);
    await dana.caption('Dana, on her own device: endorse the rules, then approve the payout');
    await sleep(1000);
    await dana.point({ text: 'Endorse rules as dana' });
    await dana.waitText('Approve this decision as dana');
    await dana.point({ text: 'Approve this decision as dana' });
    await sleep(1200);

    await show(boris);
    await boris.caption('Boris’s page updated by itself. He approves too');
    await boris.waitText('Approve this decision as boris', 15000);
    await sleep(900);
    await boris.point({ text: 'Approve this decision as boris' });
    await boris.waitText('2 of 2', 15000).catch(() => {});
    await boris.caption('Quorum reached: 2 of 2');
    await boris.scroll(-2000);
    await sleep(2200);

    await aliya.point({ text: 'Open grant page' }, { hold: 50, after: 50 });
    await aliya.waitText('Approve this decision as aliya', 15000);
    await show(aliya);
    await aliya.caption('Aliya signs too, but she is recused: recorded, not counted');
    await sleep(900);
    await aliya.point({ text: 'Approve this decision as aliya' });
    await aliya.waitText('recused', 10000).catch(() => {});
    await sleep(2800);
  }, all);

  await scene('S7a_payment_request', async ({ show }) => {
    await treasurer.goto(`${BASE}/#/g/${GRANT.id}`);
    await show(treasurer);
    await treasurer.caption('The treasurer opens the shared grant link');
    await sleep(1000);
    await treasurer.point({ text: 'Treasurer' });
    await treasurer.waitText('Open payment request');
    await treasurer.caption('Who approved, who was excluded: before any money moves');
    await sleep(2500);
    await treasurer.point({ text: 'Open payment request', exact: true });
    await treasurer.waitText('zcash:', 10000).catch(() => {});
    await treasurer.caption('A checked ZIP-321 payment request: QR or one-click open in the wallet');
    await treasurer.point({ text: 'Open in Zcash wallet' }, { click: false, hold: 2500 });
    await sleep(1500);
  }, all);

  const uri = await treasurer.eval(`(() => { const a = [...document.querySelectorAll('a[href^="zcash:"]')][0]; if (a) return a.href;
    const m = document.body.innerText.match(/zcash:[^\\s)]+\\?[^\\s]+/); return m ? m[0] : null; })()`);
  writeFileSync(STATE, JSON.stringify({ grantId: GRANT.id, invites, uri }, null, 2));
  if (uri) writeFileSync(join(OUT, 'payment-uri.txt'), uri + '\n');
  console.log(`\nPayment URI saved to ${join(OUT, 'payment-uri.txt')}\nPay it in Zingo, then run part2 --txid <txid>.`);
}

async function part2(browser, txid) {
  const state = JSON.parse(readFileSync(STATE, 'utf8'));
  const treasurer = await browser.newTab(P.treasurer);
  const recipient = await browser.newTab(P.recipient);
  const auditor = await browser.newTab(P.auditor);
  const all = [treasurer, recipient, auditor];
  const grantUrl = `${BASE}/#/g/${state.grantId}`;

  await scene('S7b_record_txid', async ({ show }) => {
    await treasurer.goto(grantUrl);
    await show(treasurer);
    await treasurer.point({ text: 'Treasurer' }, { hold: 500 });
    await treasurer.caption('After sending from the wallet: record the txid and close the milestone');
    if (txid === 'demo') await treasurer.point({ label: 'demo txid' });
    await treasurer.type({ placeholder: '64-character' }, txid === 'demo' ? 'demo-no-payment' : txid, { perChar: 20, chunk: 4 });
    await treasurer.point({ text: 'Mark as sent' });
    await treasurer.point({ text: 'Close milestone', exact: true });
    await treasurer.waitText('closed', 10000).catch(() => {});
    await sleep(2500);
  }, all);

  // Memo as the recipient's wallet shows it = the memo param of the ZIP-321 URI.
  let memo = '';
  try {
    const m = new URL(state.uri.replace(/^zcash:/, 'zcash://x/')).searchParams.get('memo');
    memo = Buffer.from(m.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch { memo = ''; }

  await scene('S8_recipient_memo', async ({ show }) => {
    await recipient.goto(grantUrl);
    await show(recipient);
    await recipient.caption('The grantee pastes the memo from their wallet');
    await recipient.point({ text: 'Recipient & auditor' });
    await recipient.type({ label: 'Paste the memo' }, memo, { perChar: 10, chunk: 10000 });
    await recipient.waitText('Memo matches', 10000).catch(() => {});
    await recipient.caption('Proof of which decision authorized this payment');
    await sleep(3500);
  }, all);

  await scene('S9_export_verify', async ({ show }) => {
    await auditor.goto(grantUrl);
    await show(auditor);
    await auditor.caption('Anyone can export the grant file and re-check it offline');
    await sleep(800);
    const before = new Set(readdirSync(DL));
    await auditor.point({ text: 'Export bundle.json' });
    await sleep(2000);
    const bundlePath = join(OUT, 'grant.json');
    const g = await (await fetch(`${BASE}/api/grants/${state.grantId}`)).json();
    writeFileSync(bundlePath, JSON.stringify(g.bundle, null, 2));
    const tamperedPath = join(OUT, 'bundle.tampered.json');
    const b = JSON.parse(readFileSync(bundlePath, 'utf8'));
    b.decisions[0].amountZat = String(BigInt(b.decisions[0].amountZat) * 100n); // 0.01 → 1 TAZ
    writeFileSync(tamperedPath, JSON.stringify(b, null, 2));
    const run = (p) => { try { return { out: execFileSync('node', ['cli/zgg.ts', 'verify', p], { cwd: ROOT, encoding: 'utf8' }), code: 0 }; }
      catch (e) { return { out: String(e.stdout ?? '') + String(e.stderr ?? ''), code: e.status }; } };
    const ok = run(bundlePath), bad = run(tamperedPath);
    writeFileSync(join(OUT, 'verify-output.txt'), `$ zgg verify grant.json\n${ok.out}exit ${ok.code}\n$ zgg verify grant.tampered.json\n${bad.out}exit ${bad.code}\n`);
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const lines = [
      ['cmd', 'node cli/zgg.ts verify grant.json; echo "exit $?"'], ['out', ok.out.trim()], ['code', `exit ${ok.code}`],
      ['cmd', '# someone edits the approved amount: 0.01 → 1 TAZ'], ['cmd', 'node cli/zgg.ts verify grant.tampered.json; echo "exit $?"'],
      ['out', bad.out.trim().split('\n').slice(0, 5).join('\n') + '\n  …'], ['code', `exit ${bad.code}`],
    ];
    const html = `<!doctype html><meta charset=utf-8><style>body{margin:0;background:#0d1117;color:#e6edf3;font:19px/1.4 ui-monospace,Menlo,monospace;padding:32px 48px}
      .bar{color:#8b949e;font-size:16px;margin-bottom:24px}.cmd::before{content:'$ ';color:#F4B728}.cmd{color:#fff}.out{color:#a5d6ff;white-space:pre-wrap}
      .code{font-weight:700;margin-bottom:18px}.ok{color:#3fb950}.bad{color:#f85149}.l{opacity:0}</style>
      <div class=bar>auditor@laptop · ~/zgrant-guard · offline</div>
      ${lines.map(([k, v]) => `<div class="l ${k} ${k === 'code' ? (v.endsWith(' 0') ? 'ok' : 'bad') : ''}">${esc(v)}</div>`).join('')}
      <script>let i=0;const ls=[...document.querySelectorAll('.l')];(function n(){if(i<ls.length){ls[i].style.opacity=1;const d=ls[i].classList.contains('cmd')?1300:900;i++;setTimeout(n,d)}})()</script>`;
    writeFileSync(join(OUT, 'terminal.html'), html);
    await auditor.eval(`document.open(); document.write(${JSON.stringify(html)}); document.close();`);
    await auditor.eval(`(() => { const b = document.createElement('div'); b.textContent = 'Auditor · terminal, offline';
      b.style.cssText = 'position:fixed;left:16px;bottom:16px;font:600 15px system-ui;color:#111;background:#F4B728;padding:8px 14px;border-radius:999px';
      document.body.appendChild(b); const ls=[...document.querySelectorAll('.l')]; let i=0; (function n(){ if(i<ls.length){ ls[i].style.opacity=1; const d=ls[i].classList.contains('cmd')?1300:900; i++; setTimeout(n,d);} })(); })()`);
    await sleep(9500);
  }, all);
}

const browser = await launchChrome({ userDataDir: `/tmp/zgg-rec-chrome-${Date.now()}`, downloadDir: DL });
try {
  if (part === 'part1') await part1(browser);
  else if (part === 'part2') {
    const txid = opt('txid');
    if (!txid) throw new Error('part2 needs --txid <64-hex> (or --txid demo)');
    await part2(browser, txid);
  } else throw new Error('usage: record.mjs part1|part2 [--base URL] [--txid HEX]');
} catch (e) {
  console.error('RECORDING FAILED:', e);
  process.exitCode = 1;
} finally {
  browser.close();
  try { rmSync(join(OUT, 'frames'), { recursive: true, force: true }); } catch {}
}
