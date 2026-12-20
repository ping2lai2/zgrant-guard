// Minimal Chrome DevTools Protocol client + per-tab helpers for the video recorder.
// No dependencies: Node 22 global WebSocket + system Google Chrome.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CHROME = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ port = 9333, userDataDir, downloadDir }) {
  const proc = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
    '--window-size=1280,720', '--lang=en-US', 'about:blank',
  ], { stdio: 'ignore' });
  let info;
  for (let i = 0; i < 50 && !info; i++) {
    await sleep(200);
    info = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => undefined);
  }
  if (!info) throw new Error('Chrome did not start');
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const browser = new Browser(ws, proc);
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });
  return browser;
}

class Browser {
  constructor(ws, proc) {
    this.ws = ws; this.proc = proc; this.id = 0; this.pending = new Map(); this.listeners = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)) : resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) { this.listeners.push(fn); }
  async newTab(persona) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const tab = new Tab(this, targetId, sessionId, persona);
    await tab.init();
    return tab;
  }
  close() { try { this.proc.kill(); } catch {} }
}

// Overlay helpers injected into every page: persona badge, fake cursor, highlight ring, caption.
const OVERLAY = `
(() => {
  if (window.__zgg) return;
  const css = \`
  #zgg-cursor{position:fixed;z-index:2147483647;width:22px;height:22px;margin:-4px 0 0 -4px;pointer-events:none;
    transition:left .55s cubic-bezier(.4,0,.2,1),top .55s cubic-bezier(.4,0,.2,1);left:640px;top:600px}
  #zgg-cursor svg{filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
  #zgg-ring{position:fixed;z-index:2147483646;pointer-events:none;border:4px solid #F4B728;border-radius:12px;
    box-shadow:0 0 0 6px rgba(244,183,40,.25),0 0 28px rgba(244,183,40,.55);opacity:0;transition:opacity .25s}
  #zgg-ripple{position:fixed;z-index:2147483646;pointer-events:none;width:16px;height:16px;border-radius:50%;
    background:rgba(244,183,40,.7);transform:translate(-50%,-50%) scale(0);opacity:0}
  #zgg-ripple.go{animation:zggr .5s ease-out}
  @keyframes zggr{0%{transform:translate(-50%,-50%) scale(.4);opacity:.9}100%{transform:translate(-50%,-50%) scale(4);opacity:0}}
  #zgg-badge{position:fixed;z-index:2147483645;left:16px;bottom:16px;pointer-events:none;font:600 15px/1.2 system-ui,-apple-system,sans-serif;
    color:#111;background:#F4B728;padding:8px 14px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.45)}
  #zgg-badge small{font-weight:500;opacity:.75;margin-left:6px}
  #zgg-caption{position:fixed;z-index:2147483645;left:50%;bottom:16px;transform:translateX(-50%);max-width:70%;pointer-events:none;
    font:500 17px/1.35 system-ui,-apple-system,sans-serif;color:#fff;background:rgba(10,10,14,.86);padding:10px 18px;border-radius:10px;
    border:1px solid rgba(244,183,40,.5);opacity:0;transition:opacity .3s;text-align:center}\`;
  const s = document.createElement('style'); s.textContent = css;
  const mk = (id, html='') => { const d = document.createElement('div'); d.id = id; d.innerHTML = html; return d; };
  const cursor = mk('zgg-cursor', '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9-7 2-3 7z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>');
  const ring = mk('zgg-ring'), ripple = mk('zgg-ripple'), badge = mk('zgg-badge'), caption = mk('zgg-caption');
  const mount = () => { if (!document.body) return setTimeout(mount, 30);
    document.head.appendChild(s); document.body.append(ring, ripple, cursor, badge, caption);
    if (window.__zggBadge) window.__zgg.badge(...window.__zggBadge); };
  mount();
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const norm = (t) => (t || '').replace(/\\s+/g, ' ').trim();
  window.__zgg = {
    badge(name, role) { window.__zggBadge = [name, role]; badge.innerHTML = name + (role ? '<small>' + role + '</small>' : ''); badge.style.display = name ? '' : 'none'; },
    caption(text) { caption.textContent = text || ''; caption.style.opacity = text ? '1' : '0'; },
    find(q) {
      let list = [];
      if (q.selector) list = [...document.querySelectorAll(q.selector)];
      else if (q.placeholder) list = [...document.querySelectorAll('input,textarea')].filter((e) => (e.placeholder || '').startsWith(q.placeholder));
      else if (q.label) {
        for (const l of document.querySelectorAll('label')) {
          if (!norm(l.textContent).startsWith(q.label)) continue;
          const el = l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input,textarea,select');
          if (el) list.push(el);
        }
      } else if (q.text) {
        const cands = [...document.querySelectorAll('button,a,[role=button],[role=tab],[role=menuitem],[role=option]')];
        list = cands.filter((e) => q.exact ? norm(e.textContent) === q.text : norm(e.textContent).startsWith(q.text));
      }
      list = list.filter(visible);
      const el = list[q.nth ?? 0];
      if (!el) return null;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      window.__zggLast = el;
      return { x: r.left, y: r.top, w: r.width, h: r.height, disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' };
    },
    ring(r) { if (!r) { ring.style.opacity = '0'; window.__zggRingEl = null; return; }
      window.__zggRingEl = window.__zggLast;
      const place = () => { const el = window.__zggRingEl; if (!el) return;
        const b = el.getBoundingClientRect();
        Object.assign(ring.style, { left: (b.left - 7) + 'px', top: (b.top - 7) + 'px', width: (b.width + 6) + 'px', height: (b.height + 6) + 'px' });
        requestAnimationFrame(place); };
      ring.style.opacity = '1'; place(); },
    rect() { const el = window.__zggLast; if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; },
    cursor(x, y) { cursor.style.left = x + 'px'; cursor.style.top = y + 'px'; },
    ripple(x, y) { ripple.style.left = x + 'px'; ripple.style.top = y + 'px'; ripple.classList.remove('go'); void ripple.offsetWidth; ripple.classList.add('go'); },
    setValue(v) { const el = window.__zggLast; const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); },
    text() { return document.body ? document.body.innerText : ''; },
  };
})();`;

class Tab {
  constructor(browser, targetId, sessionId, persona) {
    Object.assign(this, { browser, targetId, sessionId, persona, cursor: { x: 640, y: 600 } });
    this.recorder = null;
    browser.on((msg) => {
      if (msg.sessionId !== this.sessionId) return;
      if (msg.method === 'Page.screencastFrame') {
        this.send('Page.screencastFrameAck', { sessionId: msg.params.sessionId }).catch(() => {});
        this.recorder?.frame(msg.params.data);
      }
    });
  }
  send(m, p) { return this.browser.send(m, p, this.sessionId); }
  async init() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: OVERLAY });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }
  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor(() => this.eval('document.readyState === "complete" && !!window.__zgg'), 15000);
    await this.eval(`window.__zgg.badge(${JSON.stringify(this.persona.name)}, ${JSON.stringify(this.persona.role)})`);
    await this.eval(`window.__zgg.cursor(${this.cursor.x}, ${this.cursor.y})`);
    await sleep(700);
  }
  async waitFor(fn, timeout = 15000) {
    const t0 = Date.now();
    for (;;) {
      try { if (await fn()) return; } catch {}
      if (Date.now() - t0 > timeout) throw new Error('timeout waiting');
      await sleep(150);
    }
  }
  async waitText(text, timeout = 15000) {
    await this.waitFor(async () => (await this.eval('window.__zgg.text()')).includes(text), timeout);
  }
  pageText() { return this.eval('window.__zgg.text()'); }
  caption(text) { return this.eval(`window.__zgg.caption(${JSON.stringify(text ?? '')})`); }
  async locate(q, timeout = 15000) {
    let r = null;
    await this.waitFor(async () => (r = await this.eval(`window.__zgg.find(${JSON.stringify(q)})`)) && !(q.enabled && r.disabled), timeout)
      .catch(() => { throw new Error(`element not found: ${JSON.stringify(q)}`); });
    return r;
  }
  /** Highlight an element (ring + cursor glide), optionally click it. Returns its rect (CSS px). */
  async point(q, { click = true, hold = 900, after = 700 } = {}) {
    const r = await this.locate({ ...q, enabled: click });
    let cx = r.x + Math.min(r.w / 2, 60 + r.w / 4), cy = r.y + r.h / 2;
    await this.eval(`window.__zgg.ring(${JSON.stringify(r)}); window.__zgg.cursor(${cx}, ${cy})`);
    this.cursor = { x: cx, y: cy };
    this.recorder?.mark(q, r);
    await sleep(hold);
    if (click) {
      const fresh = await this.eval('window.__zgg.rect()');
      if (fresh) {
        const nx = fresh.x + Math.min(fresh.w / 2, 60 + fresh.w / 4), ny = fresh.y + fresh.h / 2;
        if (Math.abs(nx - cx) > 2 || Math.abs(ny - cy) > 2) { await this.eval(`window.__zgg.cursor(${nx}, ${ny})`); await sleep(350); }
        cx = nx; cy = ny; this.cursor = { x: cx, y: cy };
      }
      await this.eval(`window.__zgg.ripple(${cx}, ${cy})`);
      const doClick = async () => {
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
        await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
      };
      await (this.recorder ? this.recorder.withInput(doClick) : doClick());
    }
    await sleep(after);
    await this.eval('window.__zgg.ring(null)');
    return r;
  }
  /** Click a field, clear it and type text visibly. */
  async type(q, text, { perChar = 28, chunk = 1 } = {}) {
    await this.point(q, { hold: 500, after: 150 });
    await this.eval(`window.__zgg.find(${JSON.stringify(q)}); window.__zgg.setValue('')`);
    for (let i = 0; i < text.length; i += chunk) {
      const ins = () => this.send('Input.insertText', { text: text.slice(i, i + chunk) });
      await (this.recorder ? this.recorder.withInput(ins) : ins());
      await sleep(perChar);
    }
    await sleep(350);
  }
  async scroll(dy) {
    await this.eval(`window.scrollBy({top:${dy},behavior:'smooth'})`);
    await sleep(700);
  }
}

/** Records the screencast of whichever tab is "on camera" into numbered JPEG frames + an mp4. */
export class SceneRecorder {
  constructor(outDir, name) {
    this.dir = join(outDir, 'frames', name); mkdirSync(this.dir, { recursive: true });
    this.outDir = outDir; this.name = name; this.frames = []; this.marks = []; this.t0 = Date.now(); this.tab = null; this.last = null;
  }
  frame(data) {
    const i = this.frames.length;
    const file = join(this.dir, `f${String(i).padStart(5, '0')}.jpg`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    this.frames.push({ file, t: Date.now() });
  }
  mark(q, r) {
    this.marks.push({
      t: +((Date.now() - this.t0) / 1000).toFixed(2), persona: this.tab?.persona.name,
      target: q.text ?? q.label ?? q.placeholder ?? q.selector,
      box1920: { x: Math.round(r.x * 1.5), y: Math.round(r.y * 1.5), w: Math.round(r.w * 1.5), h: Math.round(r.h * 1.5) },
    });
  }
  async show(tab) {
    if (this.tab === tab) return;
    this.tab = tab; tab.recorder = this;
    await tab.browser.send('Target.activateTarget', { targetId: tab.targetId }).catch(() => {});
    await tab.send('Page.bringToFront').catch(() => {});
    if (!this.loop) this.loop = this.capture();
    await sleep(150);
  }
  // Poll full-viewport screenshots (always the emulated 1920x1080), ~12-20 fps.
  async capture() {
    this.running = true;
    while (this.running) {
      if (this.paused) { await sleep(10); continue; }
      const tab = this.tab;
      this.inflight = tab.send('Page.captureScreenshot', { format: 'jpeg', quality: 88, optimizeForSpeed: true });
      try {
        const r = await this.inflight;
        if (this.running && tab === this.tab) this.frame(r.data);
      } catch { await sleep(30); }
      this.inflight = null;
    }
  }
  /** Run input while no screenshot is in flight (captureScreenshot swallows input events). */
  async withInput(fn) {
    this.paused = true;
    try { if (this.inflight) await this.inflight.catch(() => {}); await sleep(15); return await fn(); }
    finally { this.paused = false; }
  }
  async stop() {
    this.running = false; await this.loop; if (this.tab) this.tab.recorder = null;
    const end = Date.now();
    const lines = ['ffconcat version 1.0'];
    this.frames.forEach((f, i) => {
      const next = this.frames[i + 1]?.t ?? end;
      lines.push(`file '${f.file}'`, `duration ${Math.max(0.001, (next - f.t) / 1000).toFixed(3)}`);
    });
    if (this.frames.length) lines.push(`file '${this.frames.at(-1).file}'`);
    const list = join(this.dir, 'list.ffconcat');
    writeFileSync(list, lines.join('\n') + '\n');
    const out = join(this.outDir, `${this.name}.mp4`);
    await new Promise((res, rej) => {
      const p = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
        '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p',
        '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', out], { stdio: 'inherit' });
      p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exit ${c}`))));
    });
    return { file: `${this.name}.mp4`, seconds: +((end - this.t0) / 1000).toFixed(1), highlights: this.marks };
  }
}
