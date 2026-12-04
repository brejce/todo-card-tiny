// todo-card 后端（tjs HTTP 版）——接口契约与 Tauri axum 版逐条一致
// 双入口：tinyjs 启动 = 窗口模式；`tjs run src/main.js` = 无窗口常驻（widget 模式）
// 数据仍读写 ~/.config/todo-card/{config.json,todos.json}，格式不变

const HOME = tjs.homeDir;
// shortcut: TDC_CONFIG_DIR 仅用于测试隔离（fixture 目录），生产环境不设它
const DIR = tjs.env.TDC_CONFIG_DIR || `${HOME}/.config/todo-card`;
const CFG = `${DIR}/config.json`;
const TODOS = `${DIR}/todos.json`;

const DEFAULT_CONFIG = {
  title: '今日待办', subtitle: '', theme: 'dark', accent: '#7c5cff',
  opacity: 0.96, width: 400, alwaysOnTop: false, serverPort: 8765, refreshSec: 3,
  mode: 'window', pinned: null, position: null, agent: null, display: null,
};

const dec = new TextDecoder();
const jstr = o => JSON.stringify(o, null, 2);
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nowMin = () => { const d = new Date(); return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const id8 = () => Array.from(crypto.getRandomValues(new Uint8Array(4))).map(b => b.toString(16).padStart(2, '0')).join('');
const normalizeMode = v => /^(widget|小部件|desktop|dms)$/i.test(String(v ?? '').trim()) ? 'widget' : 'window';

let cfg = { ...DEFAULT_CONFIG };
let todos = [];
const agentLog = [];

async function readJSON(path, fallback) {
  try { return JSON.parse(dec.decode(await tjs.readFile(path))); } catch { return fallback; }
}
let lastMode = null;   // mode 一变化就立刻开/关窗口（见下方 syncWindowMode）
async function saveConfig() {
  await tjs.writeFile(CFG, jstr(cfg));
  if (lastMode !== cfg.mode) { lastMode = cfg.mode; syncWindowMode(); }
}
async function saveTodos() { await tjs.writeFile(TODOS, jstr(todos)); }

// —— 响应工具（含 CORS：file:// 前端跨源 fetch 需要）——
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const jres = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...CORS } });
const mres = text => new Response(text, { headers: { 'content-type': 'text/markdown; charset=utf-8', ...CORS } });

async function bodyJSON(req) {
  try { return JSON.parse(await req.text()); } catch { return null; }
}

// —— /api/agent/control 与 Rust 版 action 语义一致 ——
async function agentControl(req) {
  const body = await bodyJSON(req);
  if (!body || typeof body.action !== 'string') return jres({ error: 'action required' }, 400);
  const act = body.action;
  const payload = body.payload ?? null;
  let result = {};

  if (act === 'add_todo') {
    const text = String(payload?.text ?? '').trim();
    if (!text) return jres({ error: 'text required' }, 400);
    const todo = { id: id8(), text, done: false, priority: payload?.priority ?? 'medium', due: payload?.due ?? '', createdAt: today(), logs: [] };
    todos.unshift(todo); await saveTodos();
    result = { todo };
  } else if (act === 'toggle_todo') {
    const t = todos.find(x => x.id === payload?.id);
    if (!t) return jres({ error: 'not found' }, 404);
    t.done = !t.done; await saveTodos();
    result = { todo: t };
  } else if (act === 'delete_todo') {
    const id = payload?.id ?? '';
    todos = todos.filter(t => t.id !== id); await saveTodos();
    result = { deleted: id };
  } else if (act === 'replace_todos') {
    const arr = Array.isArray(payload?.todos) ? payload.todos : [];
    const next = [];
    for (const v of arr) {
      const text = typeof v?.text === 'string' ? v.text : '';
      if (!text.trim()) continue;
      next.push({ id: id8(), text: text.trim(), done: !!v?.done, priority: v?.priority ?? 'medium', due: v?.due ?? '', createdAt: today(), logs: [] });
    }
    todos = next; await saveTodos();
    result = { count: todos.length };
  } else if (act === 'clear_done') {
    todos = todos.filter(t => !t.done); await saveTodos();
    result = { remaining: todos.length };
  } else if (act === 'update_config') {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const S = ['title', 'subtitle', 'theme', 'accent', 'mode'];
      const N = ['opacity', 'width', 'serverPort', 'refreshSec'];
      const B = ['alwaysOnTop'];
      for (const [k, v] of Object.entries(payload)) {
        if (S.includes(k) && typeof v === 'string') cfg[k] = k === 'mode' ? normalizeMode(v) : v;
        else if (N.includes(k) && typeof v === 'number') cfg[k] = v;
        else if (B.includes(k) && typeof v === 'boolean') cfg[k] = v;
      }
      await saveConfig();
    }
    result = { config: cfg };
  } else if (act === 'notify') {
    const msg = body.message ?? (typeof payload?.message === 'string' ? payload.message : '');
    result = { message: msg };
  } else {
    return jres({ error: `unknown action: ${act}` }, 400);
  }

  agentLog.push({ ts: Math.floor(Date.now() / 1000), action: act, payload });
  if (agentLog.length > 100) agentLog.shift();

  return jres({ ok: true, action: act, result });
}

// —— REST 路由 ——
async function handle(req) {
  const url = new URL(req.url);
  const p = url.pathname, m = req.method;
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  // viewer 实例没有服务器，退出请求只能由常驻后端转交（DMS 按钮再点一次 = 关窗）
  if (p === '/api/viewer/quit') {
    if (m === 'POST') { viewerQuitAt = Date.now(); return jres({ ok: true }); }
    // 5 秒内有效：既避免「关的时候 viewer 刚好已退」留下陈年标志，也不会连累下一次开窗
    const q = viewerQuitAt && Date.now() - viewerQuitAt < 5000;
    viewerQuitAt = 0;
    return jres({ quit: !!q });
  }

  if (p === '/api/todos') {
    if (m === 'GET') return jres({ todos, total: todos.length });
    if (m === 'POST') {
      const b = await bodyJSON(req);
      if (!b) return jres({ error: 'bad json' }, 400);
      const text = String(b.text ?? '').trim();
      if (!text) return jres({ error: 'text required' }, 400);
      const todo = { id: id8(), text, done: !!b.done, priority: b.priority ?? 'medium', due: b.due ?? '', createdAt: today(), logs: [] };
      todos.unshift(todo); await saveTodos();
      return jres({ ok: true, todo });
    }
    if (m === 'DELETE') {
      todos = url.searchParams.get('done_only') === 'true' ? todos.filter(t => !t.done) : [];
      await saveTodos();
      return jres({ ok: true, todos });
    }
  }

  let mt;
  if ((mt = p.match(/^\/api\/todos\/([^/]+)\/logs\/([^/]+)$/)) && m === 'DELETE') {
    const t = todos.find(x => x.id === mt[1]);
    if (!t) return jres({ error: 'todo not found' }, 404);
    const before = t.logs.length;
    t.logs = t.logs.filter(l => l.id !== mt[2]);
    if (t.logs.length === before) return jres({ error: 'log not found' }, 404);
    await saveTodos();
    return jres({ ok: true });
  }
  if ((mt = p.match(/^\/api\/todos\/([^/]+)\/logs$/)) && m === 'POST') {
    const b = await bodyJSON(req);
    if (!b) return jres({ error: 'bad json' }, 400);
    const content = String(b.content ?? '').trim();
    if (!content) return jres({ error: 'content required' }, 400);
    const t = todos.find(x => x.id === mt[1]);
    if (!t) return jres({ error: 'todo not found' }, 404);
    const log = { id: id8(), time: b.time ?? nowMin(), content };
    t.logs.push(log); await saveTodos();
    return jres({ ok: true, log, todo: t });
  }
  if ((mt = p.match(/^\/api\/todos\/([^/]+)$/))) {
    const t = todos.find(x => x.id === mt[1]);
    if (m === 'PATCH') {
      if (!t) return jres({ error: 'not found' }, 404);
      const b = await bodyJSON(req);
      if (!b) return jres({ error: 'bad json' }, 400);
      if (typeof b.text === 'string') t.text = b.text;
      if (typeof b.done === 'boolean') t.done = b.done;
      if (typeof b.priority === 'string') t.priority = b.priority;
      if (typeof b.due === 'string') t.due = b.due;
      await saveTodos();
      return jres({ ok: true, todo: t });
    }
    if (m === 'DELETE') {
      if (!t) return jres({ error: 'not found' }, 404);
      todos = todos.filter(x => x.id !== mt[1]);
      await saveTodos();
      return jres({ ok: true });
    }
  }

  if (p === '/api/config') {
    if (m === 'GET') return jres(cfg);
    if (m === 'PUT') {
      const b = await bodyJSON(req);
      if (!b) return jres({ error: 'bad json' }, 400);
      const S = ['title', 'subtitle', 'theme', 'accent', 'mode', 'position'];
      const N = ['opacity', 'width', 'serverPort', 'refreshSec'];
      const B = ['alwaysOnTop', 'pinned'];
      for (const [k, v] of Object.entries(b)) {
        if (S.includes(k) && typeof v === 'string') cfg[k] = k === 'mode' ? normalizeMode(v) : v;
        else if (N.includes(k) && typeof v === 'number') cfg[k] = v;
        else if (B.includes(k) && typeof v === 'boolean') cfg[k] = v;
        else if ((k === 'agent' || k === 'display') && v !== null && typeof v === 'object') cfg[k] = v;
      }
      await saveConfig();
      return jres({ ok: true, config: cfg });
    }
  }

  if (p === '/api/agent/control' || p === '/api/control') {
    if (m === 'POST') return agentControl(req);
  }
  if (p === '/api/agent/status' && m === 'GET') {
    return jres({ config: cfg, recent: agentLog.slice(-10).reverse(), todos_count: todos.length });
  }
  // 窗口显隐（托盘坏掉的兜底，也方便 Agent/脚本在 hidden 状态下叫出卡片）
  if (p === '/api/window' && m === 'POST') {
    if (!APP) return jres({ error: 'window api not ready' }, 503);
    const b = await bodyJSON(req);
    const act = String(b?.action ?? 'toggle');
    const w = APP.window('main');
    try {
      const s = await w.getState();
      const visible = !!s?.visible;
      if (act === 'show' || (act === 'toggle' && !visible)) w.show();
      else if (act === 'hide' || (act === 'toggle' && visible)) w.hide();
      const after = await w.getState().catch(() => null);
      return jres({ ok: true, visible: !!after?.visible });
    } catch (e) { return jres({ error: String(e?.message ?? e) }, 500); }
  }
  if (p === '/api/health' && m === 'GET') return jres({ ok: true, todos: todos.length });
  if ((p === '/skill' || p === '/SKILL.md') && m === 'GET') {
    for (const c of [`${HOME}/Project/todo-card-tiny/SKILL.md`, `${HOME}/.hermes/skills/todo-card/SKILL.md`]) {
      try { return mres(dec.decode(await tjs.readFile(c))); } catch {}
    }
    return jres({ error: 'skill not found' }, 404);
  }
  return jres({ error: 'not found' }, 404);
}

// —— 启动：127.0.0.1 + ::1 双栈（Rust 版同款），端口被占则报错退出 ——
async function start() {
  await tjs.makeDir(DIR, { recursive: true });
  cfg = { ...DEFAULT_CONFIG, ...(await readJSON(CFG, null) || {}) };
  let saved = await readJSON(TODOS, null) || [];
  if (!Array.isArray(saved) && Array.isArray(saved.todos)) saved = saved.todos;
  todos = saved;
  lastMode = cfg.mode;

  const port = cfg.serverPort || 8765;
  // 客户端(curl --max-time)中途断开时 handler 内部可能抛错——不兜底会带崩整个事件循环
  const safe = req => handle(req).catch(e => {
    console.error('handler error:', e?.message ?? e);
    return jres({ error: 'internal' }, 500);
  });
  try {
    tjs.serve({ port, listenIp: '127.0.0.1', fetch: safe });
  } catch {
    // 端口被占：若已有健康的 todo-card 后端，本进程退化为纯窗口查看器；否则退出
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      const j = await r.json();
      if (!j.ok) throw new Error('not todo-card');
      viewer = true;
      console.log(`端口 ${port} 已有 todo-card 后端在跑，本进程只当窗口客户端`);
    } catch {
      console.error(`端口 ${port} 绑定失败（被其他程序占用）：退出`);
      tjs.exit(1);
    }
  }
  try { tjs.serve({ port, listenIp: '::1', fetch: safe }); } catch {}
  console.log(`todo-card tjs 后端 → http://127.0.0.1:${port} (数据: ${DIR})`);
}
// 纯窗口实例（端口已被常驻后端占用时）：不建托盘、启动即显示、关掉就退出
let viewer = false;
let viewerQuitAt = 0;   // 常驻后端收到 POST /api/viewer/quit 的时间戳（5 秒内有效）

// —— 启动（保存 promise：决定是否开窗要等配置读完）——
const boot = start();

// tinyjs launcher 需要的导出。tinyjs.json 里 activation=accessory：启动时窗口建好但不显示，
// 页面 JS 要等窗口第一次显示才执行，所以托盘只能在这里（后端）声明。
export const api = { ping: () => ({ ok: true }) };

let APP = null;
const TRAY_MENU = [
  { id: 'toggle', label: '显示/隐藏窗口' },
  { separator: true },
  { id: 'quit', label: '退出' },
];

// 托盘图标：打包后 cwd 不确定，按候选路径找第一个存在的 png
async function trayIcon() {
  for (const p of [`${tjs.cwd}/icon.png`, `${tjs.cwd}/dist/icon.png`,
                   `${HOME}/Project/todo-card-tiny/dist/icon.png`, `${HOME}/Project/todo-card-tiny/icon.png`]) {
    try { await tjs.readFile(p); return p; } catch {}
  }
  return '';
}

async function toggleWindow() {
  if (!APP) return;
  const w = APP.window('main');
  try { const s = await w.getState(); console.log('[tray] state:', JSON.stringify(s)); if (s?.visible) w.hide(); else w.show(); }
  catch (e) { console.log('[tray] toggle error:', e?.message ?? e); try { w.show(); } catch {} }
}

// config.mode 切换时同步窗口（页面还没加载时也能生效）
async function syncWindowMode() {
  if (!APP) return;
  const w = APP.window('main');
  try {
    const s = await w.getState();
    if (cfg.mode === 'window') { if (!s?.visible) w.show(); }
    else if (s?.visible) w.hide();
  } catch {}
}

export async function init(app) {
  APP = app;
  if (!viewer) {
    console.log('[tray] init, tray available:', typeof app.tray?.set === 'function');
    try {
      app.tray.set({ title: 'Todo Card', tooltip: 'Todo Card 待办卡片', icon: await trayIcon(), menu: TRAY_MENU, primaryAction: true });
      console.log('[tray] registered, icon =', await trayIcon());
    } catch (e) { console.error('托盘初始化失败:', e?.message ?? e); }
  }
  await boot.catch(() => {});
  if (viewer || cfg.mode === 'window') { try { app.show(); } catch {} }

  // viewer 实例没有常驻理由：窗口一藏起来（点 ✕）就退出，把 GTK/WebKit 的内存还回去
  if (viewer) {
    const w = app.window('main');
    const base = `http://127.0.0.1:${cfg.serverPort || 8765}`;
    const timer = setInterval(async () => {
      try {
        // 1) 窗口被藏起来/关掉 → 退出
        const st = await w.getState();
        if (!st?.visible) { clearInterval(timer); console.log('[win] viewer 已隐藏 → 退出'); app.quit(); return; }
        // 2) 常驻后端转交的「关闭」请求（DMS 按钮再点一次）
        const r = await fetch(base + '/api/viewer/quit');
        const j = await r.json();
        if (j?.quit) { clearInterval(timer); console.log('[win] 收到关闭请求 → 退出'); app.quit(); }
      } catch {}
    }, 700);
  }
}

// 窗口被真正销毁时也退出（双保险）
export function onWindowClosed(id, app) {
  console.log('[win] closed:', id);
  if (viewer) app.quit();
}

export async function onTray(id, app) {
  console.log('[tray] click id =', id);
  APP = app;
  if (id === 'quit') { app.quit(); return; }
  await toggleWindow();   // 'toggle'，或 Linux 裸点图标合成的 null
}
