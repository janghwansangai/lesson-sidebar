// 수업 사이드바 — Electron 시작점 (맥·윈도우)
// 사이드바 창(교사 화면 왼쪽)과 수업 준비 창을 띄우고, 수업 진행 로직(Session)·수업 편집(LessonDoc)과 잇는다.
import { app, BrowserWindow, ipcMain, screen, dialog, shell, net, globalShortcut, desktopCapturer, systemPreferences, session as eSession } from 'electron';
import { copyFile } from 'node:fs/promises';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, createReadStream, statfsSync, openSync, writeSync, closeSync, renameSync, copyFileSync, unlinkSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Helper } from './core/helper.js';
import { SHORTCUTS, accelerator, keyLabel } from './core/shortcuts.js';
import { findOrphans } from './core/orphans.js';
import { execFile } from 'node:child_process';
import { loadLesson } from './core/lesson.js';
import { startFileServer } from './core/fileserver.js';
import { Session, TILE_LAYOUTS } from './core/session.js';
import { LessonDoc } from './core/editor.js';
import { listLessons, suggestRoots, localRoots, writeProblem, writeProblemText, searchStarts, findLibraries, LIB_NAME, shortPath, libraryProblem, moveLesson, hiddenLessons, setHidden, inLibrary } from './core/library.js';
import { writeLock, clearLock, otherLock, deviceName } from './core/lock.js';
import { exportBundle, inspectBundle, importBundle, findExisting, fmtBytes } from './core/bundle.js';
import { precheck, checkLink, cloudOf } from './core/precheck.js';
import { Chapters, clock } from './core/chapters.js';
import { duplicateLesson, guideHtml, findConflicts, resolveConflict } from './core/reuse.js';
import { Timing, liveView, memoFor, lanAddress } from './core/live.js';
import { LiveServer } from './core/liveserver.js';
import { checkUpdate, isReleaseUrl, asciiUserAgent, REPO as GH_REPO } from './core/update.js';
import { download, currentMacApp, stageMacUpdate, startMacSwap, startWinInstaller, leftovers, workDirOf, winUpdateDir } from './core/selfupdate.js';
import qrcode from 'qrcode-generator';
import { safeName } from './core/types.js';
import { clampPick, nextDisplay, placeOn, offScreen } from './core/pinplace.js';
import * as L from './core/launcher.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO = path.resolve(APP_DIR, '..');
const SIDEBAR_W = 280;
// 자동 숨김으로 접히면 교사 화면 왼쪽 가운데에 반투명 노란 막대(손잡이)만 남긴다.
// 화면 높이 전체 띠는 다른 프로그램을 가려서 막대만큼으로 줄이고 반투명하게 했다 (선생님 의견, 2026-11-21, 맥·윈도우 모두).
// 반투명 정도는 style.css의 .strip (55%)
const BAR_W = 6, BAR_H = 84;
const EDGE_W = 10;       // 교사 화면 왼쪽 끝 이 폭 안에 마우스를 대면 (높이 어디든) 펼친다
const HOT_MARGIN = 48;   // 막대 높이 위아래 여유: 이 높이에서 왼쪽 모니터로 넘어가도 펼친다
// 펼친 사이드바 배경 투명도 (설정에서 고름). 글씨·단추는 그대로 진하고 배경만 비친다. 70%보다 옅으면 뒤 창 글자와 겹쳐 읽기 어렵다
const OPACITY_STEPS = [100, 90, 80, 70];
const DEVICE = deviceName();

// 시험 모드(SIDEBAR_DEBUG — 이 PC 안 조작 주소)와 디버깅 주소(--remote-debugging-port 등)는 개발 실행과 CI 시험용 설치판에서만.
// 선생님이 쓰는 설치판에서 다른 프로그램이 이것으로 사이드바를 조작하거나 이 앱의 맥 권한(화면 기록 등)을 빌려 쓰지 못하게 (2026-11-22 보안 점검)
const TEST_BUILD = !app.isPackaged || existsSync(path.join(process.resourcesPath, 'test-mode'));

// 개발 중에는 설정·로그를 이 폴더 안에 둔다 (패키지로 만들면 운영체제 기본 위치)
// (SIDEBAR_USERDATA를 주면 그 폴더를 쓴다: 선생님이 쓰는 앱 설정을 건드리지 않고 시험할 때 — 시험용 설치판에서도)
if (!app.isPackaged || (TEST_BUILD && process.env.SIDEBAR_USERDATA)){
  const ud = process.env.SIDEBAR_USERDATA ? path.resolve(process.env.SIDEBAR_USERDATA) : path.join(APP_DIR, '.userdata');
  app.setPath('userData', ud);
  app.setPath('crashDumps', path.join(ud, 'crash'));
  app.setPath('logs', path.join(ud, 'logs'));
}
const DEBUG_ON = process.env.SIDEBAR_DEBUG === '1' && TEST_BUILD;
if (!TEST_BUILD && ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'inspect-port', 'js-flags'].some(k => app.commandLine.hasSwitch(k))){
  app.exit(0);
}

// 인터넷에 보내는 앱 이름(User-Agent)은 영문으로: 한글 앱 이름이 들어 있으면 GitHub 설치 파일 서버가 HTTP 400으로 거절해
// 업데이트를 받지 못했다 (core/update.js asciiUserAgent). 모든 창·세션의 기본값을 바꾼다
app.userAgentFallback = asciiUserAgent(app.userAgentFallback, app.getVersion());

// 설치판에서 앱을 두 번 눌러도 사이드바는 하나만 (두 번째는 기존 사이드바를 펼친다)
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();

const NO_TRUST = "손쉬운 사용 권한이 없어 자료 창을 찾거나 옮길 수 없습니다. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 '수업 사이드바'를 켜 주세요. 이미 켜져 있으면 −로 지운 뒤 사이드바를 다시 켜서 새로 허용해 주세요 (새로 설치하면 다시 해야 합니다)";

/**
 * 예시 수업 폴더. 설치판은 앱 안(바꾸면 안 되는 곳)에 들어 있으므로 설정 폴더로 한 번 복사해서 쓴다.
 * 설치판에서는 앱 묶음 파일(app.asar) 안에 있다. 맥 앱 폴더 안에 한글 이름 파일을 두면 Finder로 끌어 옮길 때 이름 모양(NFC→NFD)이
 * 바뀌어 서명이 깨지고 "손상된 앱"이 되었다 (0.3.9, docs/poc/mac.md 83) — app.asar는 파일 하나라 이름이 바뀌지 않는다.
 * asar 안은 하나씩 읽어 쓴다 (cpSync는 asar를 읽지 못할 수 있음). lesson.json을 맨 끝에 써서, 중간에 멈추면 다음에 다시 복사한다.
 */
function sampleLesson(){
  if (!app.isPackaged) return path.join(APP_DIR, 'sample-lesson');
  const dst = path.join(app.getPath('userData'), '체험용 수업');
  if (existsSync(path.join(dst, 'lesson.json'))) return dst;
  const copyDir = (src, to, top) => {
    mkdirSync(to, { recursive: true });
    const names = readdirSync(src).sort((a, b) => top ? (a === 'lesson.json') - (b === 'lesson.json') : 0);
    for (const n of names){
      const s = path.join(src, n), t = path.join(to, n);
      if (statSync(s).isDirectory()) copyDir(s, t, false);
      else writeFileSync(t, readFileSync(s));
    }
  };
  copyDir(path.join(app.getAppPath(), 'sample-lesson'), dst, true);
  return dst;
}

/**
 * 손쉬운 사용 권한을 5초마다 확인한다. 꺼져 있으면 사이드바 위쪽에 안내를 계속 보이고(상태 trusted:false),
 * 켜지면 다시 켤 필요 없이 바로 창 연결·비키기를 시작한다.
 * 맥은 임시 서명 앱을 새로 설치할 때마다 다른 앱으로 보아, 설정에는 켜져 보여도 권한이 풀려 있을 수 있다 (docs/poc/mac.md 33).
 */
let trustTimer = null;
function watchTrust(){
  clearInterval(trustTimer);
  if (IS_WIN) return;   // 윈도우는 창을 다루는 데 권한이 필요 없다 (도우미 'trusted'는 늘 true) — 5초마다 묻지 않는다
  trustTimer = setInterval(async () => {
    let ok = session.trusted;
    try { ok = (await helper.call('trusted')).trusted; } catch { /* 다음에 다시 */ }
    if (ok === session.trusted) return;
    session.trusted = ok;
    push();
    if (ok){
      helper.restartWatch();
      helper.restartServers();
      await session.relink();
      syncAsideWatch();
      session.say('손쉬운 사용 권한이 켜졌습니다. 이제 자료 창을 찾고 옮기고 닫을 수 있습니다');
    } else session.say(NO_TRUST);
  }, 5000);
}

const IS_WIN = process.platform === 'win32';

// ---------- 안전망 (연수 중에 멈추거나 오류 창이 뜨지 않게, 2026-11-22 점검) ----------
// 예상 못 한 오류는 화면에 창을 띄우지 않고 설정 폴더 logs/main.log에만 남기고 계속 동작한다 (1MB 넘으면 main.old.log로)
function logErr(what, err){
  try {
    const dir = path.join(app.getPath('userData'), 'logs'), f = path.join(dir, 'main.log');
    mkdirSync(dir, { recursive: true });
    try { if (statSync(f).size > 1 << 20) renameSync(f, path.join(dir, 'main.old.log')); } catch { /* 아직 없음 */ }
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err ?? '');
    appendFileSync(f, `[${new Date().toISOString()}] ${app.getVersion()} ${what}: ${detail}\n`);
  } catch { /* 기록도 못 하면 그냥 넘어간다 */ }
}
process.on('uncaughtException', e => logErr('uncaughtException', e));
process.on('unhandledRejection', e => logErr('unhandledRejection', e));
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') logErr('child-process-gone', `${d.type} ${d.reason} ${d.exitCode}`); });
/**
 * 창의 화면 프로세스가 죽으면(메모리 부족·그래픽 오류 등) fix를 부른다: 사이드바·준비 창은 다시 읽고,
 * 겹침 창·가림 창처럼 화면을 덮는 창은 걷어서 화면·마우스를 막지 않게 한다.
 */
function onGone(w, what, fix){
  w.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    logErr(`${what} 화면 멈춤`, `${d.reason} ${d.exitCode}`);
    try { fix(); } catch (e){ logErr(`${what} 되살리기`, e); }
  });
}

/** 창 관리 도우미. 윈도우는 winctl.js를 Electron에 들어 있는 Node로 실행한다 (koffi는 N-API라 그대로 동작). */
function makeHelper(){
  if (IS_WIN){
    const dir = app.isPackaged ? path.join(process.resourcesPath, 'win-helper') : path.join(REPO, 'poc', 'win-helper');
    const script = path.join(dir, 'winctl.js');
    return {
      // 켜 둔 채로 명령을 받는다 ('serve' — 명령마다 node+koffi를 띄우면 70ms, 켜 두면 1ms 미만, docs/poc/windows.md)
      helper: new Helper(process.execPath, { pre: [script], env: { ELECTRON_RUN_AS_NODE: '1' }, needs: [script, path.join(dir, 'node_modules', 'koffi')], serve: true }),
      where: script, fix: 'poc\\win-helper 폴더에서 npm install',
    };
  }
  const bin = app.isPackaged ? path.join(process.resourcesPath, 'winctl') : path.join(REPO, 'poc', 'mac-helper', '.build', 'release', 'winctl');
  // 맥 도우미는 켜 둔 채로 명령을 받는다 ('serve' — 명령마다 새로 켜면 0.3초 넘게 걸렸다)
  return { helper: new Helper(bin, { serve: true }), where: bin, fix: 'poc 폴더에서 npm run build:mac' };
}

let win = null, prepWin = null, session = null, helper = null, files = null;
let collapsed = false, outSince = 0, cursorTimer = null;
let doc = null, prepMsg = '', sessionMtime = 0;
// 사이드바 설정. aside: 고정해 둘 때 가려지는 창을 옆으로 비키기 (윈도우만 — 맥은 맥 Claude 확인 뒤)
let prefs = { opacity: 100, aside: false };
const ASIDE_OK = IS_WIN || process.platform === 'darwin';   // 맥도 2026-11-22부터 (docs/poc/mac.md, 기본은 꺼짐)
// 고정해 둔 동안 2초마다 살펴 새로 가려진 창도 비킨다 (선생님 요청, docs/poc/mac.md 31). 윈도우도 같은 기대라 켬 (docs/poc/windows.md "맥 기능 윈도우 확인")
const ASIDE_KEEP = ASIDE_OK;
let asideTimer = null;
function syncAsideWatch(){
  clearInterval(asideTimer); asideTimer = null;
  if (!ASIDE_KEEP || !prefs.aside || session.autoHide) return;
  asideTimer = setInterval(async () => {
    const n = await session.keepAside().catch(() => 0);
    if (n) session.say(`사이드바에 가려진 창 ${n}개를 오른쪽으로 옮겼습니다 · 고정을 풀거나 이 설정을 끄면 돌려놓습니다`);
  }, 2000);
}

// ---------- 설정 ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings(){ try { return JSON.parse(readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function saveSettings(patch){
  const s = { ...readSettings(), ...patch };
  mkdirSync(path.dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}
const mtimeOf = f => { try { return statSync(f).mtimeMs; } catch { return 0; } };

// ---------- 사이드바 창 ----------
function teacherArea(){ return screen.getPrimaryDisplay().workArea; }

function barRect(){
  const wa = teacherArea();
  return { x: wa.x, y: Math.round(wa.y + wa.height / 2 - BAR_H / 2), width: BAR_W, height: BAR_H };
}

// 접으면 창을 막대 크기로 줄인다. 윈도우는 창이 약 32픽셀보다 좁아지지 않아, 창을 투명하게 만들고(transparent) 막대만 그린다.
// (창 모양 setShape는 클릭만 막고 그리기는 막지 못해 회색 띠가 남았다 — docs/poc/windows.md 체험판 6)
// 접힌 동안은 창 전체가 클릭을 아래 창으로 넘긴다. 펼치기는 마우스 위치(watchCursor)로 판단하므로 클릭이 필요 없다.
function placeSidebar(){
  if (!win) return;
  const wa = teacherArea();
  win.setIgnoreMouseEvents(collapsed);
  win.setBounds(collapsed ? barRect() : { x: wa.x, y: wa.y, width: SIDEBAR_W, height: wa.height });
}

const SECURE = file => ({ preload: path.join(HERE, file), contextIsolation: true, sandbox: true, nodeIntegration: false });

function lockDown(w){
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', e => e.preventDefault());
}

function createSidebar(){
  const wa = teacherArea();
  win = new BrowserWindow({
    x: wa.x, y: wa.y, width: SIDEBAR_W, height: wa.height,
    frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, title: '수업 사이드바',
    // 접은 막대 주변이 비쳐 보이도록 투명 창. 펼쳤을 때는 화면(body)의 칠판색 배경이 창을 채운다
    transparent: true, backgroundColor: '#00000000',
    type: process.platform === 'darwin' ? 'panel' : undefined,
    // 윈도우: 보이지 않는 크기 조절 테두리(8픽셀)를 없애 창이 화면 왼쪽 끝(x=0)에 정확히 붙게 한다 (투명 창에도 필요)
    thickFrame: false,
    webPreferences: SECURE('preload.cjs'),
  });
  // PPT 전체 화면 슬라이드 쇼 위에서도 보이게 (기술 검증 항목 4)
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  lockDown(win);
  win.loadFile(path.join(HERE, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  onGone(win, '사이드바', () => setTimeout(() => { if (win && !win.isDestroyed()){ win.reload(); session?.say('사이드바 화면을 다시 불러왔습니다'); } }, 300));
  let hang = null;
  win.webContents.on('unresponsive', () => { clearTimeout(hang); hang = setTimeout(() => { logErr('사이드바 응답 없음', '8초'); win?.webContents.forcefullyCrashRenderer(); }, 8000); });
  win.webContents.on('responsive', () => { clearTimeout(hang); hang = null; });
  // 다시 불러온 화면은 미리보기 영상(윈도우)을 잃는다 → 처음부터 다시 연결 (안 하면 미리보기가 빈 그림으로 남았다, windows.md "최종 점검")
  win.webContents.on('did-finish-load', () => { previewStream = null; if (session) push(); });
}

const fullState = () => ({ ...session.snapshot(), collapsed, trusted: session.trusted !== false, tools: { pointer: tools.pointer, spot: tools.spot, pen: tools.pen, grab: grab?.mode ?? null, pins: pins.size }, cover: cover.mode, preview: previewOn && screenAccess() === 'granted', rec: rec ? { since: rec.startedAt, mic: !!rec.mic, sys: !!rec.sys, stopping: !!rec.stopping, where: rec.where } : null, prefs: { ...prefs, steps: OPACITY_STEPS, asideAvailable: ASIDE_OK, keys: SHORTCUTS.map(s => ({ key: keyLabel(s), label: s.label })) }, update: update && !update.dismissed ? { version: update.version, notes: update.notes, size: update.size, phase: update.phase ?? null, pct: update.pct ?? null } : null, version: app.getVersion(), presenter: !!presWin, remote: remote ? { url: remote.url, qr: remote.qr, showQr: remote.showQr, phones: liveSrv.clients('lan') } : null });
function push(){ noteChapter(); syncInk(); win?.webContents.send('state', fullState()); syncDivider(); syncPreview(); syncLive(); }

// ---------- 나란히 보기 조절 바 ----------
// 나란히 놓은 창의 경계에 가는 막대 창을 띄운다: 세로 경계(v) 하나 + 큰 화면+2·4분할이면 가로 경계(h) 하나.
// 끄는 동안에는 막대만 마우스를 따라가고, 놓을 때 창들을 한 번에 옮긴다.
// (PPT·엑셀은 한 번 옮기는 데 0.5초 넘게 걸려, 끄는 동안 계속 옮기면 창이 3초 넘게 늦게 따라왔다 — docs/poc/mac.md 36)
// 도우미 좌표: 맥은 Electron과 같은 포인트, 윈도우는 물리 픽셀 → DIP로 바꿔서 창을 놓는다.
const DIV_W = 16;
const divWins = { v: null, v2: null, h: null };
let divDrag = null;   // 끄는 중인 막대 'v' | 'h'
const toDipRect = r => IS_WIN ? screen.screenToDipRect(null, r) : r;
const toHelperPt = (x, y) => IS_WIN ? screen.dipToScreenPoint({ x, y }) : { x, y };
function ensureDivider(dir){
  if (divWins[dir]) return divWins[dir];
  const w = new BrowserWindow({
    width: DIV_W, height: DIV_W, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, focusable: false, hasShadow: false, skipTaskbar: true, show: false,
    alwaysOnTop: true, type: process.platform === 'darwin' ? 'panel' : undefined, thickFrame: false,
    webPreferences: SECURE('divider-preload.cjs'),
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  lockDown(w);
  onGone(w, '조절 바', () => { w.destroy(); setTimeout(syncDivider, 300); });   // 닫히면(closed) 다음에 새로 만든다
  w.loadFile(path.join(HERE, 'renderer', 'divider.html'), { query: { dir: dir === 'v2' ? 'v' : dir } });   // v2(3분할 두 번째)도 세로 막대
  w.on('closed', () => { divWins[dir] = null; });
  return (divWins[dir] = w);
}
function placeDivider(d){
  const r = toDipRect(d.dir !== 'h'
    ? { x: d.x - Math.round(DIV_W / 2), y: d.y, width: DIV_W, height: d.height }
    : { x: d.x, y: d.y - Math.round(DIV_W / 2), width: d.width, height: DIV_W });
  const w = ensureDivider(d.dir);
  const want = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  w.setBounds(want);
  // 윈도우는 창이 32픽셀보다 좁아지지 않는다 (docs/poc/windows.md 체험판 6). 넓어졌으면 경계에 가운데를 맞추고,
  // 누르는 자리는 가운데 DIV_W만 남긴다 (바깥은 그리지 않는 투명 부분이라 창 모양으로 잘라도 보이는 것은 같다)
  const got = w.getBounds();
  if (got.width > want.width || got.height > want.height){
    const dx = Math.round((got.width - want.width) / 2), dy = Math.round((got.height - want.height) / 2);
    w.setBounds({ x: want.x - dx, y: want.y - dy, width: got.width, height: got.height });
    if (IS_WIN) w.setShape([{ x: dx, y: dy, width: want.width, height: want.height }]);
  }
  if (!w.isVisible()) w.showInactive();
}
function syncDivider(){
  if (divDrag) return;   // 끄는 동안은 마우스를 따라간다
  const ds = session?.tileDividers() ?? [];
  for (const dir of ['v', 'v2', 'h']){
    const d = ds.find(x => x.dir === dir);
    if (d) placeDivider(d); else divWins[dir]?.hide();
  }
}
async function dragDivider(dir, x, y, final){
  const d = session.tileDividers().find(z => z.dir === dir); if (!d){ divDrag = null; return; }
  const p = toHelperPt(x, y), a = d.area;
  divDrag = dir;
  let ratio;
  if (dir !== 'h'){
    const hx = Math.min(a.x + a.width * 0.85, Math.max(a.x + a.width * 0.15, p.x));
    placeDivider({ ...d, x: hx }); ratio = (hx - a.x) / a.width;
  } else {
    const hy = Math.min(a.y + a.height * 0.85, Math.max(a.y + a.height * 0.15, p.y));
    placeDivider({ ...d, y: hy }); ratio = (hy - a.y) / a.height;
  }
  if (!final) return;
  try { await session.setTileRatio(ratio, dir); }
  finally { divDrag = null; syncDivider(); }
}
const divDir = e => ['v', 'v2', 'h'].find(k => divWins[k] && !divWins[k].isDestroyed() && e.sender === divWins[k].webContents) ?? null;
ipcMain.on('divider:move', (e, x, y) => { const dir = divDir(e); if (dir && Number.isFinite(x) && Number.isFinite(y)) dragDivider(dir, x, y, false).catch(() => {}); });
ipcMain.on('divider:end', (e, x, y) => { const dir = divDir(e); if (dir && Number.isFinite(x) && Number.isFinite(y)) dragDivider(dir, x, y, true).catch(() => { divDrag = null; }); });

// ---------- 발표 도구: 포인터 강조·스포트라이트 (docs/PLAN.md 7) ----------
// 화면마다 화면 전체를 덮는 투명 겹침 창 하나. 슬라이드 쇼·전체 화면 위에도 보이게 'screen-saver' 높이 (기술 검증 항목 4).
// 사이드바는 그보다 한 칸 위에 두어 도구를 켠 채로도 사이드바를 누를 수 있다.
// - 포인터: 겹침 창이 마우스를 통과시켜 클릭은 아래 프로그램으로 간다
// - 스포트라이트: 겹침 창이 마우스를 받아 휠로 크기를 바꾼다. Esc(이때만 등록)·두 번 누르기·사이드바 단추로 끈다
// - 판서 펜: 겹침 창이 마우스(·터치·펜)를 받아 그린다. 색·굵기·형광펜·지우개는 겹침 창 아래 도구 막대에서. 끄면(Esc·✕·사이드바) 지워진다
// - 클릭 물결: 포인터 강조를 켠 동안 도우미 'clicks'로 누른 자리를 받아 물결을 그린다 (클릭은 원래대로 아래 프로그램에)
const tools = { pointer: false, spot: false, pen: false, r: 150, ink: { color: '#e5484d', size: 4, mode: 'pen' } };
let inkFor = null;   // 판서를 그린 자료 — 사이드바에서 다른 자료로 넘어가면 판서를 지운다
const overlays = new Map();   // display.id → BrowserWindow
let toolTimer = null, lastCur = null, curIn = null;   // curIn: 커서가 있던 화면 (원을 치울 화면을 알려고)
function overlayFor(d){
  let w = overlays.get(d.id);
  if (!w || w.isDestroyed()){
    w = new BrowserWindow({
      ...d.bounds, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, focusable: false, hasShadow: false, skipTaskbar: true, show: false,
      alwaysOnTop: true, type: process.platform === 'darwin' ? 'panel' : undefined, thickFrame: false, enableLargerThanScreen: true,
      webPreferences: SECURE('overlay-preload.cjs'),
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    lockDown(w);
    onGone(w, '발표 도구', () => {
      overlays.delete(d.id); w.destroy();
      if (grab?.shots.has(d.id)) endGrab();
      tools.pointer = tools.spot = tools.pen = false; syncTools();
      session.say('발표 도구 화면에 문제가 생겨 껐습니다 · 다시 켜 주세요');
    });
    w.loadFile(path.join(HERE, 'renderer', 'overlay.html'));
    // 다 읽히면 상태를 보내고, 커서도 다시 보낸다 (읽히기 전에 보낸 위치는 버려져서, 마우스를 움직이기 전까지 원이 안 보였다)
    w.webContents.on('did-finish-load', () => {
      w.webContents.send('overlay:state', { ...tools, grab: grab?.shots.get(d.id)?.payload ?? null });
      lastCur = null; curIn = null;
    });
    overlays.set(d.id, w);
  }
  w.setBounds(d.bounds);
  return w;
}
// 도구를 다 끄고 1분이 지나면 겹침 창을 닫아 메모리를 돌려준다 (화면마다 화면 크기 투명 창이라 윈도우에서 약 260MB).
// 다시 켜면 새로 만든다 (0.3초쯤)
let overlayFree = null;
function freeOverlaysLater(){
  clearTimeout(overlayFree);
  overlayFree = setTimeout(() => {
    overlayFree = null;
    if (tools.pointer || tools.spot || tools.pen || grab) return;
    for (const w of overlays.values()) if (!w.isDestroyed()) w.destroy();
    overlays.clear();
  }, 60000);
}
function syncTools(){
  const on = tools.pointer || tools.spot || tools.pen;
  const grabsMouse = tools.spot || tools.pen;
  clearInterval(toolTimer); toolTimer = null;
  syncClicks();
  if (on || grab){ clearTimeout(overlayFree); overlayFree = null; }
  if (!on){
    for (const w of overlays.values()) if (!w.isDestroyed()){ w.webContents.send('overlay:state', tools); w.hide(); }   // 끈 것을 알려 판서도 지운다
    if (!grab) freeOverlaysLater();
    globalShortcut.unregister('Escape');
    push();
    return;
  }
  for (const d of screen.getAllDisplays()){
    const w = overlayFor(d);
    w.setIgnoreMouseEvents(!grabsMouse, { forward: true });   // 스포트라이트(휠)·판서 펜만 마우스를 받는다
    w.webContents.send('overlay:state', tools);
    if (!w.isVisible()) w.showInactive();
  }
  // 사이드바·조절 바는 겹침 창보다 위에
  win?.setAlwaysOnTop(true, 'screen-saver', 1);
  for (const dw of Object.values(divWins)) dw?.setAlwaysOnTop(true, 'screen-saver', 1);
  if (grabsMouse && !globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', () => setTool(tools.pen ? 'pen' : 'spot', false));
  if (!grabsMouse) globalShortcut.unregister('Escape');
  if (tools.pen && inkFor === null) inkFor = session.highlight ?? '';
  if (!tools.pen) inkFor = null;
  lastCur = null; curIn = null;
  // 겹침 창이 자기 화면의 마우스 움직임을 직접 받으므로, 여기는 화면을 옮겼는지·사이드바 위인지만 보면 된다 → 30번/초면 충분 (60번/초는 메인 CPU 1%)
  toolTimer = setInterval(sendCursor, 33);
  push();
}
// 겹침 창은 자기 화면 안의 마우스 움직임을 직접 받아 원을 옮긴다. 여기서는 어느 화면에 있는지와
// 마우스 움직임이 오지 않을 때(사이드바 위 등)의 위치만 알린다 — 커서가 있는 화면과 방금 떠난 화면에만 보낸다
function sendCursor(){
  const p = screen.getCursorScreenPoint();
  if (lastCur && lastCur.x === p.x && lastCur.y === p.y) return;
  lastCur = p;
  const d = screen.getDisplayNearestPoint(p), b = d.bounds;
  if (curIn !== d.id){   // 처음(null)이면 다른 화면 모두, 화면을 옮겼으면 떠난 화면의 원을 치운다
    for (const [id, o] of overlays) if (id !== d.id && (curIn == null || id === curIn) && !o.isDestroyed()) o.webContents.send('overlay:cursor', { in: false });
  }
  curIn = d.id;
  const w = overlays.get(d.id);
  if (w && !w.isDestroyed()) w.webContents.send('overlay:cursor', { x: p.x - b.x, y: p.y - b.y, in: true });
}
const ONE_OF = ['pointer', 'spot', 'pen'];   // 셋 중 하나만
function setTool(name, v){
  if (!ONE_OF.includes(name)) return;
  tools[name] = !!v;
  if (tools[name]) for (const o of ONE_OF) if (o !== name) tools[o] = false;
  syncTools();
  session.say(tools.spot ? '스포트라이트: 커서 주변만 밝게 · 휠로 크기 · Esc나 두 번 눌러 끕니다'
    : tools.pointer ? '포인터 강조: 커서 주변에 노란 원, 누르면 물결 · 클릭은 그대로 아래 프로그램에 갑니다'
    : tools.pen ? '판서 펜: 화면 위에 그립니다 · 아래 막대에서 색·형광펜·지우개 · Esc나 ✕로 끄면 지워집니다 (저장은 막대의 "저장")'
    : '발표 도구를 껐습니다');
}
// 클릭 물결: 포인터 강조를 켠 동안만 도우미가 클릭 자리를 알린다 (도우미가 'clicks'를 모르면 물결 없이 원만)
function syncClicks(){
  if (!helper) return;
  if (!tools.pointer) return helper.stopClicks();
  helper.startClicks(m => {
    const p = IS_WIN ? screen.screenToDipPoint({ x: m.x, y: m.y }) : { x: m.x, y: m.y };   // 윈도우 도우미는 물리 픽셀
    for (const d of screen.getAllDisplays()){
      const b = d.bounds;
      if (p.x < b.x || p.x >= b.x + b.width || p.y < b.y || p.y >= b.y + b.height) continue;
      const w = overlays.get(d.id);
      if (w && !w.isDestroyed()) w.webContents.send('overlay:click', { x: p.x - b.x, y: p.y - b.y, button: m.button === 'right' ? 'right' : 'left' });
    }
  });
}
// 사이드바에서 다른 자료로 넘어가면 판서를 지운다 (지난 자료 위에 그린 것이 새 자료에 남지 않게)
function syncInk(){
  if (!tools.pen) return;
  const now = session.highlight ?? '';
  if (inkFor === now) return;
  inkFor = now;
  for (const w of overlays.values()) if (!w.isDestroyed()) w.webContents.send('overlay:clear');
}
ipcMain.on('overlay:ink', (e, ink) => {
  if (!fromOverlay(e) || !ink || typeof ink !== 'object') return;
  const color = /^#[0-9a-f]{6}$/i.test(ink.color) ? ink.color : tools.ink.color;
  const size = [2, 4, 8].includes(Number(ink.size)) ? Number(ink.size) : tools.ink.size;
  const mode = ['pen', 'marker', 'eraser'].includes(ink.mode) ? ink.mode : tools.ink.mode;
  tools.ink = { color, size, mode };
  for (const w of overlays.values()) if (!w.isDestroyed()) w.webContents.send('overlay:state', { ink: tools.ink });
});
ipcMain.on('overlay:off', e => { if (fromOverlay(e)) setTool('pen', false); });
// 판서 저장: 겹침 창이 도구 막대를 감춘 뒤 부르면, 판서가 보이는 그대로 그 화면을 찍어 수업 폴더 _캡처/에 저장
ipcMain.on('overlay:save', async e => {
  if (!fromOverlay(e)) return;
  const id = [...overlays].find(([, w]) => !w.isDestroyed() && w.webContents === e.sender)?.[0];
  const d = screen.getAllDisplays().find(x => x.id === id);
  let name = null;
  if (d && screenAccess() === 'granted'){
    const img = await captureDisplay(d).catch(() => null);
    if (img && !img.isEmpty()) name = savePin(img, '판서');
  }
  if (!e.sender.isDestroyed()) e.sender.send('overlay:saved', !!name);
  if (screenAccess() !== 'granted') session.say(SCREEN_PERM, { act: 'screenSettings', label: '화면 기록 설정 열기' });
  else session.say(name ? `판서를 저장했습니다 · 수업 폴더 _캡처/${name}` : '판서를 저장하지 못했습니다');
});
// ---------- 확대·캡처 핀 (화면을 찍어서 쓰는 도구 — 맥은 "화면 기록" 권한 필요) ----------
// 커서가 있는 화면을 찍어 그 화면의 겹침 창에 멈춘 그림으로 보여 준다.
// - 확대: 커서 둘레를 2배(휠로 1.5~4배)로, 클릭·Esc로 끝
// - 캡처 핀: 끌어서 영역을 고르면 그 부분을 항상 위 작은 창(핀)으로 고정하고 수업 폴더 _캡처/에 저장
// - 모니터가 여럿이면 캡처 핀은 모든 화면을 멈춰 어느 화면에서든 고르고, 핀의 ⇄로 다른 화면에 보낸다
//   (전에는 학생 화면에서만 고를 수 있어 교사 화면에서 만든 핀을 학생 화면에 띄울 수 없었다 — 선생님 요청 2026-12-09)
let grab = null;   // { mode: 'zoom'|'pick', shots: Map(display.id → { display, image, payload }) }
const pins = new Set();
const screenAccess = () => process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
const SCREEN_PERM = "화면 기록 권한이 필요합니다. 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 기록에서 '수업 사이드바'를 켠 뒤, 사이드바를 끝내고 다시 켜 주세요";
/** @param only true면 그 화면을 못 찾을 때 다른 화면 그림으로 대신하지 않는다 (여러 화면을 함께 찍을 때) */
async function captureDisplay(d, only = false){
  const sf = d.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.bounds.width * sf), height: Math.round(d.bounds.height * sf) } });
  return (sources.find(x => String(x.display_id) === String(d.id)) ?? (only ? null : sources[0]))?.thumbnail ?? null;
}
/**
 * @param where 'student'이면 학생 화면(듀얼일 때 — 사이드바 단추), 아니면 마우스가 있는 화면(단축키). 확대에만 쓴다.
 * (전에는 늘 마우스가 있는 화면이라, 사이드바 단추를 누르면 마우스가 교사 화면에 있어 학생 화면을 확대할 수 없었다 — 선생님 요청 2026-11-22)
 */
async function startGrab(mode, where){
  if (grab) return endGrab();
  if (screenAccess() !== 'granted'){
    try { await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }); } catch { /* 맥이 권한을 묻게 한 번 불러 본다 */ }
    session.say(SCREEN_PERM, { act: 'screenSettings', label: '화면 기록 설정 열기' });
    return;
  }
  tools.pointer = false; tools.spot = false; tools.pen = false; syncTools();
  // 커서가 있는 화면을 찍는다. 단, 사이드바 단추를 눌렀으면(where 'student', 또는 커서가 사이드바 위) 학생 화면이 있으면 학생 화면을
  // 찍는다 (그대로 두면 확대·캡처가 늘 교사 화면에서만 됐다 — 맥·윈도우 선생님 확인)
  const cur = screen.getCursorScreenPoint(), sb = win && !win.isDestroyed() ? win.getBounds() : null;
  const onSidebar = !!sb && cur.x >= sb.x && cur.x < sb.x + sb.width && cur.y >= sb.y && cur.y < sb.y + sb.height;
  const here = screen.getDisplayNearestPoint(cur);
  const all = screen.getAllDisplays();
  const d = (onSidebar || where === 'student' ? studentElectronDisplay() : null) ?? here;
  const targets = mode === 'pick' && all.length > 1 ? all : [d];   // 캡처 핀은 모든 화면에서 고른다
  for (const w of overlays.values()) if (!w.isDestroyed()) w.hide();
  await new Promise(r => setTimeout(r, 120));   // 겹침 창이 사라진 뒤에 찍는다
  const shots = new Map();
  for (const t of targets){
    const image = await captureDisplay(t, targets.length > 1).catch(() => null);
    if (image && !image.isEmpty()) shots.set(t.id, { display: t, image, payload: { mode, src: image.toDataURL() } });
  }
  if (!shots.size) return session.say('화면을 찍지 못했습니다');
  grab = { mode, shots };
  for (const s of shots.values()){
    const w = overlayFor(s.display);   // 처음 만드는 겹침 창이면 다 읽힌 뒤(did-finish-load) 그림을 다시 보낸다
    w.setIgnoreMouseEvents(false);
    w.webContents.send('overlay:state', { pointer: false, spot: false, pen: false, grab: s.payload });
    w.showInactive();
  }
  win?.setAlwaysOnTop(true, 'screen-saver', 1);
  if (!globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', () => endGrab());
  push();
  if (shots.size > 1) return session.say('캡처 핀: 어느 화면에서든 끌어서 영역을 고르세요 · Esc로 취소');
  const there = d.id === here.id ? '' : session.dual && d.id === studentElectronDisplay()?.id ? '학생 화면' : '그 화면';   // 마우스가 다른 화면에 있으면
  session.say(mode === 'zoom'
    ? `확대: ${there ? `${there}으로 마우스를 옮기면 그 둘레가 커집니다` : '마우스로 옮기고'} · 휠로 배율(1.5~4배) · 클릭이나 Esc로 끝`
    : `캡처 핀: ${there ? `${there}에서 ` : ''}끌어서 영역을 고르세요 · Esc로 취소`);
}
function endGrab(){
  if (!grab) return;
  const ids = [...grab.shots.keys()];
  grab = null;
  for (const id of ids){
    const w = overlays.get(id);
    if (w && !w.isDestroyed()){ w.webContents.send('overlay:state', { grab: null }); w.hide(); }
  }
  globalShortcut.unregister('Escape');
  syncTools();
}
function savePin(img, prefix = ''){
  const root = session.lesson?.root ?? app.getPath('userData');
  const dir = path.join(root, '_캡처');
  const t = new Date(), p2 = n => String(n).padStart(2, '0');
  const name = `${prefix ? `${prefix}_` : ''}${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}_${p2(t.getHours())}${p2(t.getMinutes())}${p2(t.getSeconds())}.png`;
  try { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, name), img.toPNG()); return name; } catch { return null; }
}
function makePin(img, r){
  const pin = new BrowserWindow({
    x: Math.round(r.x), y: Math.round(r.y), width: Math.max(80, Math.round(r.width)), height: Math.max(60, Math.round(r.height)),
    frame: false, resizable: true, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, show: false,
    alwaysOnTop: true, hasShadow: true, backgroundColor: '#1b2f2a', type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: SECURE('pin-preload.cjs'),
  });
  pin.setAlwaysOnTop(true, 'screen-saver');
  pin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  pin.setAspectRatio(r.width / r.height);
  lockDown(pin);
  onGone(pin, '캡처 핀', () => pin.destroy());
  pin.loadFile(path.join(HERE, 'renderer', 'pin.html'));
  pin.webContents.on('did-finish-load', () => { pin.webContents.send('pin:image', img.toDataURL()); pin.webContents.send('pin:screens', screen.getAllDisplays().length); pin.showInactive(); });
  pin.on('closed', () => { pins.delete(pin); push(); });
  pins.add(pin);
  push();
}
/** 핀을 다음 화면으로: 교사 화면 ↔ 학생 화면 (학생 화면을 모르면 왼쪽부터 차례로) */
function movePin(pin){
  const b = pin.getBounds(), from = screen.getDisplayMatching(b);
  const teacher = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : null;
  const to = nextDisplay(screen.getAllDisplays(), from.id, { studentId: session.dual ? studentElectronDisplay()?.id : null, teacherId: teacher?.id });
  if (!to) return session.say('모니터가 하나뿐이라 옮길 화면이 없습니다');
  const r = placeOn(b, from.workArea, to.workArea);
  pin.setBounds(r);
  if (IS_WIN) pin.setBounds(r);   // 배율이 다른 화면으로 옮기면 윈도우는 한 번에 크기가 맞지 않을 때가 있어 한 번 더
}
/** 모니터를 빼거나 꽂았을 때: 핀마다 ⇄ 단추를 보이거나 숨기고, 뺀 화면에 있던 핀은 주 화면으로 */
function syncPins(){
  const all = screen.getAllDisplays(), main = screen.getPrimaryDisplay();
  for (const p of pins){
    if (p.isDestroyed()) continue;
    p.webContents.send('pin:screens', all.length);
    const b = p.getBounds();
    if (offScreen(b, all)) p.setBounds(placeOn(b, b, main.workArea));
  }
}
const pinOf = e => [...pins].find(p => !p.isDestroyed() && p.webContents === e.sender);
ipcMain.on('overlay:pick', (e, rect) => {
  if (!fromOverlay(e) || grab?.mode !== 'pick' || !rect) return;
  const id = [...overlays].find(([, w]) => !w.isDestroyed() && w.webContents === e.sender)?.[0];
  const shot = grab.shots.get(id);
  if (!shot) return;
  const { display: d, image } = shot;
  const multi = grab.shots.size > 1;
  const sf = image.getSize().width / d.bounds.width;
  const r = clampPick(rect, d.bounds);   // 화면 밖까지 끌었으면 이 화면 안으로 자른다
  endGrab();
  if (!r) return session.say('캡처를 취소했습니다');
  const img = image.crop({ x: Math.round(r.x * sf), y: Math.round(r.y * sf), width: Math.round(r.width * sf), height: Math.round(r.height * sf) });
  makePin(img, { x: d.bounds.x + r.x, y: d.bounds.y + r.y, width: r.width, height: r.height });
  const saved = savePin(img);
  session.say(`캡처를 화면에 고정했습니다 · ${multi ? '⇄로 다른 화면에 보내고, ' : ''}끌어서 옮기고 ✕로 닫습니다${saved ? ` · 수업 폴더 _캡처/${saved}에 저장` : ''}`);
});
ipcMain.on('overlay:end', e => { if (fromOverlay(e)) endGrab(); });
ipcMain.on('pin:close', e => pinOf(e)?.close());
ipcMain.on('pin:move', e => { const p = pinOf(e); if (p) movePin(p); });

// ---------- 학생 화면 관리: 미리보기·정지·가리기 (docs/PLAN.md 6.3) ----------
// 가림 창은 학생 화면 전체를 덮는다 (모니터 한 대면 그 화면 — 가리기만). 화면 찍기에서 빠지게(setContentProtection) 해서
// 미리보기·확대·캡처 핀에는 가림 창 뒤의 실제 화면이 보인다 ("정지 중에도 미리보기에는 실제 상태").
// 미리보기(맥)는 듀얼일 때 5초마다 작게 찍어 사이드바에 보낸다 (저장하지 않음). 윈도우는 영상으로 받는다 (syncPreviewStream). 자료를 띄우거나 배치·가리기를 바꾸면 0.7초 뒤 바로 한 번,
// 미리보기를 누르면 그 자리에서. (전에는 0.5초마다였는데, 한 번 찍는 데 두 화면 모두 0.7~1.2초씩 걸려 쉬지 않고 찍는 셈이라
// 컴퓨터 전체가 느려졌다 — 선생님 요청 2026-11-22, docs/poc/mac.md 55)
const PREVIEW_EVERY = 5000, PREVIEW_SOON = 700;
const cover = { mode: null };   // 'freeze' | 'blank' | null
let coverWin = null, previewOn = true, previewLive = false, previewT = null, previewBusy = false, previewKey = '';
function studentElectronDisplay(){
  const st = session?.student;
  if (!st) return null;
  return screen.getDisplayMatching(toDipRect({ x: st.x, y: st.y, width: st.width, height: st.height }));
}
function coverDisplay(){ return studentElectronDisplay() ?? screen.getPrimaryDisplay(); }
function ensureCover(d){
  if (!coverWin || coverWin.isDestroyed()){
    coverWin = new BrowserWindow({
      ...d.bounds, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, hasShadow: false, skipTaskbar: true, show: false, backgroundColor: '#000000', enableLargerThanScreen: true,
      alwaysOnTop: true, type: process.platform === 'darwin' ? 'panel' : undefined, thickFrame: false,
      webPreferences: SECURE('cover-preload.cjs'),
    });
    coverWin.setAlwaysOnTop(true, 'screen-saver');
    coverWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    coverWin.setContentProtection(true);   // 화면 찍기(미리보기·확대·핀·녹화)에서 빠진다
    lockDown(coverWin);
    const cw = coverWin;
    onGone(cw, '가림 화면', () => {
      cw.destroy(); if (coverWin === cw) coverWin = null;
      if (cover.mode){ cover.mode = null; cover.payload = null; syncRecCover(); session.say('정지·가리기 화면에 문제가 생겨 걷었습니다 · 다시 눌러 주세요'); push(); }
    });
    coverWin.loadFile(path.join(HERE, 'renderer', 'cover.html'));
    coverWin.webContents.on('did-finish-load', () => coverWin?.webContents.send('cover:state', cover.payload ?? null));
  }
  coverWin.setBounds(d.bounds);
  return coverWin;
}
async function setCover(mode){
  if (!mode || cover.mode === mode){
    cover.mode = null; cover.payload = null;
    coverWin?.hide();
    syncRecCover();
    session.say(session.dual ? '학생 화면을 다시 보여 줍니다' : '화면을 다시 보여 줍니다');
    return push();
  }
  if (mode === 'freeze'){
    if (!session.dual) return session.say('정지는 학생 화면(두 번째 모니터)이 있을 때 씁니다');
    if (screenAccess() !== 'granted') return session.say(SCREEN_PERM, { act: 'screenSettings', label: '화면 기록 설정 열기' });
    const d = coverDisplay();
    const img = await captureDisplay(d).catch(() => null);
    if (!img || img.isEmpty()) return session.say('학생 화면을 찍지 못했습니다');
    cover.payload = { mode, src: img.toJPEG(90).toString('base64') };
  } else cover.payload = { mode };
  cover.mode = mode;
  syncRecCover();
  const w = ensureCover(coverDisplay());
  w.webContents.send('cover:state', cover.payload);
  w.showInactive();
  // 사이드바·조절 바·발표 도구는 가림 창보다 위
  win?.setAlwaysOnTop(true, 'screen-saver', 1);
  for (const o of overlays.values()) if (!o.isDestroyed() && o.isVisible()) o.moveTop();
  session.say(mode === 'freeze' ? '학생 화면을 지금 장면으로 멈췄습니다 · 그동안 창을 정리해도 학생에게는 보이지 않습니다 · 다시 누르면 풀립니다'
    : session.dual ? "학생 화면을 가렸습니다 ('잠시 후 계속합니다') · 다시 누르면 보입니다" : "화면을 가렸습니다 ('잠시 후 계속합니다') · 사이드바의 '화면 가리기'를 다시 누르면 보입니다");
  push();
}
async function composeStudent(bg){
  const st = session.student;
  let wins = [];
  try { wins = (await helper.call('list')).windows; } catch { return bg; }
  wins = wins.filter(w => w.display === st.index && !w.minimized && w.pid !== process.pid).sort((a, b) => (b.z ?? 0) - (a.z ?? 0));   // 뒤에서 앞으로
  if (!wins.length) return { bg, w: st.width, h: st.height, wins: [] };
  const srcs = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 264, height: 264 } });   // 미리보기 폭(264)이면 충분
  const byWid = new Map(srcs.map(x => [Number(String(x.id).split(':')[1]), x]));
  return { bg, w: st.width, h: st.height, wins: wins.map(w => ({ x: w.x - st.x, y: w.y - st.y, width: w.width, height: w.height, src: byWid.get(w.wid)?.thumbnail.toDataURL() })).filter(x => x.src) };
}
// 윈도우: 0.5초마다 화면을 새로 찍으면(getSources) 찍을 때마다 화면 복제를 새로 시작해 코어 하나의 절반을 쓰고
// 컴퓨터 전체가 끊겼다 (선생님 확인, docs/poc/windows.md). 그래서 사이드바 화면이 학생 화면을 영상으로 한 번 받아 초당 2장만 그린다
let previewStream = null;   // 윈도우: 지금 영상으로 받는 학생 화면 display.id
async function syncPreviewStream(want){
  const d = want ? studentElectronDisplay() : null;
  if (!d){ if (previewStream != null){ previewStream = null; win?.webContents.send('preview', null); } return; }
  if (previewStream === d.id) return;
  previewStream = d.id;
  const src = (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => [])).find(x => String(x.display_id) === String(d.id));
  if (previewStream !== d.id) return;   // 그사이 꺼짐
  if (!src){ previewStream = null; return; }
  win?.webContents.send('preview', { stream: src.id, ratio: d.bounds.height / d.bounds.width });
}
function syncPreview(){
  const want = previewOn && session?.dual && screenAccess() === 'granted' && !!win;
  // 윈도우는 영상(초당 1장)으로 — 찍을 때마다 화면 복제(DXGI)를 새로 시작해 5초마다 한 장 찍기가 오히려 무겁다
  // (코어 하나 기준 5초마다 찍기 7.5%, 영상 초당 1장 2.2%, 0.2장도 2.7% — windows.md "최종 점검"). 사이드바가 접혀 있으면 영상을 끈다
  if (IS_WIN) return syncPreviewStream(want && !collapsed);   // 맥은 아래처럼 5초마다 찍기
  if (!want){
    if (previewLive){ previewLive = false; clearTimeout(previewT); previewT = null; win?.webContents.send('preview', null); }
    return;
  }
  // 학생 화면이 바뀌었을 만한 일(띄운 자료·나란히 보기·가리기·접기)이면 곧바로 한 번 더
  const key = [session.highlight, session.tile?.ids?.join(','), session.tile?.layout, cover.mode, collapsed, session.student?.index].join('|');
  if (!previewLive){ previewLive = true; previewKey = key; return nextPreview(0); }
  if (key !== previewKey){ previewKey = key; nextPreview(PREVIEW_SOON); }
}
function nextPreview(ms){ clearTimeout(previewT); previewT = setTimeout(takePreview, ms); }
async function takePreview(){
  previewT = null;
  if (!previewLive) return;
  if (previewBusy) return nextPreview(300);
  if (collapsed) return nextPreview(PREVIEW_EVERY);   // 접혀 있으면 찍지 않는다 (펼치면 key가 바뀌어 바로 찍음)
  previewBusy = true;
  try {
    const d = studentElectronDisplay(); if (!d) return;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 264, height: Math.round(264 * d.bounds.height / d.bounds.width) } });
    const src = sources.find(x => String(x.display_id) === String(d.id));
    if (!src || !previewLive) return;
    if (cover.mode === 'freeze' && process.platform === 'darwin'){
      // 맥은 가림 창 아래 창들이 화면 찍기에서 빠진다(가려진 것으로 봄). 창을 하나씩 찍어 앞뒤 순서대로 쌓아 실제 상태를 보인다 (mac.md 41)
      return win?.webContents.send('preview', await composeStudent(src.thumbnail.toDataURL()));
    }
    win?.webContents.send('preview', src.thumbnail.toDataURL());
  } catch { /* 다음에 다시 */ } finally {
    previewBusy = false;
    if (previewLive && !previewT) nextPreview(PREVIEW_EVERY);
  }
}

// ---------- 화면 녹화 + 목차 (docs/PLAN.md 8) ----------
// 녹화 창(보이지 않음)이 학생 화면(없으면 이 화면)을 MP4로 2초마다 조각내 보내고, 메인이 이 PC 임시 폴더에 바로 이어 쓴다.
// 끝내면 수업 폴더 _녹화/로 옮기고 목차(.txt)를 함께 둔다. 앱이 갑자기 꺼지면 다음에 켤 때 임시 파일을 _녹화/로 옮긴다(복구).
// 앞에 띄운 자료가 바뀔 때마다 목차에 남긴다. 남은 공간이 2GB 아래면 시작하지 않고, 녹화 중 1GB 아래로 내려가면 멈춘다.
let rec = null;   // { name, root, title, startedAt, parts:[{ n, file, meta, fd, startedAt, chapters, closed }], cur, split, recWin, lastHi, spaceTimer, splitTimer, stopping }
// 1시간마다 나눠 저장 (선생님 결정 2026-11-22): 파일이 작아 구글 드라이브 올리기·공유·편집이 쉽고, 하나가 손상돼도 그 1시간만.
// 부마다 임시 파일·목차를 따로 두고(앱이 갑자기 꺼져도 부별로 복구), 끝낼 때 모두 _녹화/로 옮긴다 (이름 끝 _1부·_2부).
const REC_SPLIT_MS = (DEBUG_ON && Number(process.env.SIDEBAR_REC_SPLIT_MS)) || 60 * 60000;   // 시험할 때만 짧게
const recDir = () => path.join(app.getPath('userData'), 'recording');
const freeAt = p => { try { const f = statfsSync(p); return f.bavail * f.bsize; } catch { return null; } };
const stamp = (d = new Date()) => { const p2 = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`; };
function recordTarget(){
  const root = session.lesson?.root ?? null;
  return { root, title: session.lesson?.title ?? '녹화' };
}
let recPreparing = false;
async function startRecording(){
  if (rec) return stopRecording();
  if (recPreparing) return;
  if (screenAccess() !== 'granted') return session.say(SCREEN_PERM, { act: 'screenSettings', label: '화면 기록 설정 열기' });
  // 맥: 마이크 허락을 아직 묻지 않았으면 먼저 묻고 답을 기다린 뒤 시작한다 (전에는 녹화 도중에 허락 창이 떠
  // 첫 녹화에서 허락을 여러 번 누르고 녹화도 다시 눌러야 했다 — 선생님 요청 2026-11-22)
  let micOk = prefs.recMic !== false;
  if (micOk && process.platform === 'darwin'){
    const st = systemPreferences.getMediaAccessStatus('microphone');
    if (st === 'not-determined'){
      recPreparing = true;
      session.say('마이크를 써도 되는지 맥이 묻습니다 · "허용"을 누르면 바로 녹화를 시작합니다');
      try { micOk = await systemPreferences.askForMediaAccess('microphone'); } catch { micOk = false; } finally { recPreparing = false; }
      if (rec) return;
    } else if (st === 'denied' || st === 'restricted') micOk = false;
  }
  const { root, title } = recordTarget();
  const free = freeAt(root ?? app.getPath('userData'));
  if (free != null && free < 2 * 1024 ** 3) return session.say(`남은 공간이 ${fmtBytes(free)}뿐이라 녹화를 시작하지 않았습니다 (2GB 이상 필요 · 1시간에 약 1.5GB)`);
  // 녹화할 화면: 학생 화면(기본, 모니터 한 대면 이 화면) 또는 교사 화면(사이드바가 있는 화면 — 진행 과정을 남길 때)
  const teacherDisp = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const d = prefs.recScreen === 'teacher' ? teacherDisp : (studentElectronDisplay() ?? screen.getPrimaryDisplay());
  const src = (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })).find(x => String(x.display_id) === String(d.id));
  if (!src) return session.say('녹화할 화면을 찾지 못했습니다');
  mkdirSync(recDir(), { recursive: true });
  const name = `${stamp()}_${safeName(title, 40)}`;
  const startedAt = Date.now();
  rec = { name, root, title, startedAt, displayId: d.id, parts: [], cur: null, split: false, lastHi: null, where: !session.dual ? '이 화면' : prefs.recScreen === 'teacher' ? '교사 화면' : '학생 화면' };
  newPart(1, startedAt);
  noteChapter();
  // 소리 섞기(AudioContext)가 보이지 않는 창에서도 멈추지 않게 자동 재생 제한을 푼다
  rec.recWin = new BrowserWindow({ show: false, webPreferences: { ...SECURE('recorder-preload.cjs'), autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false } });
  lockDown(rec.recWin);
  onGone(rec.recWin, '녹화', () => { if (rec){ session.say('녹화 창에 문제가 생겨 지금까지 녹화한 것을 저장합니다'); rec.stopping = true; finishRecording(); } });
  await rec.recWin.loadFile(path.join(HERE, 'renderer', 'recorder.html'));
  // 컴퓨터 소리: 녹화 창이 getDisplayMedia로 소리만 받는다 (이 창의 요청에만 같은 화면 + 'loopback'을 준다)
  const recWc = rec.recWin.webContents;
  recWc.session.setDisplayMediaRequestHandler((req, cb) => {
    if (!rec?.recWin || rec.recWin.isDestroyed() || req.frame?.top !== rec.recWin.webContents.mainFrame) return cb({});
    cb({ video: src, audio: 'loopback' });
  });
  rec.micAsked = prefs.recMic !== false && !micOk;   // 마이크를 켰는데 맥에서 막혀 있음 → 시작 안내에 알림
  // one: 컴퓨터 소리를 받는 화면을 그대로 녹화에도 쓴다 (맥 — 같은 화면을 두 번 찍지 않게). 윈도우는 확인된 방식 그대로 (HANDOFF 넘길 일)
  setTimeout(syncRecCover, 0);   // 이미 가리거나 멈춘 채 녹화를 시작하면 처음부터 그 화면으로
  recWc.send('rec:start', { sourceId: src.id, mic: micOk, micId: prefs.recMicId || '', sys: !!prefs.recSys, light: !!prefs.recLight, one: !IS_WIN });
  rec.splitTimer = setInterval(splitRecording, REC_SPLIT_MS);
  rec.spaceTimer = setInterval(() => {
    const f = freeAt(recDir());
    if (f != null && f < 1024 ** 3){ session.say(`남은 공간이 ${fmtBytes(f)}라 녹화를 멈춥니다`); stopRecording(); }
  }, 60000);
  push();
}
/** 녹화 중인 화면을 가리거나 멈추면 녹화에도 그 화면(가림 · 멈춘 장면)을 담게 녹화 창에 알린다 (recorder.js coverGate) */
function syncRecCover(){
  if (!rec?.recWin || rec.recWin.isDestroyed()) return;
  const same = !!cover.mode && coverDisplay()?.id === rec.displayId;
  rec.recWin.webContents.send('rec:cover', same ? cover.payload : null);
}
/** 새 부: 임시 파일(1부는 이름 그대로, 2부부터 _p2…)과 그 부의 목차 */
function newPart(n, at){
  const file = path.join(recDir(), `${rec.name}${n > 1 ? `_p${n}` : ''}.mp4`);
  const p = { n, file, meta: file.replace(/\.mp4$/, '.json'), fd: openSync(file, 'w'), startedAt: at, chapters: new Chapters(at), closed: false };
  rec.parts.push(p); rec.cur = p;
  writePartMeta(p);
  return p;
}
/** 부의 목차·정보 (나눈 뒤에는 몇 부인지도 — 복구할 때 이름에 붙인다) */
function writePartMeta(p){
  try { writeFileSync(p.meta, JSON.stringify({ root: rec.root, title: rec.title, name: rec.name, part: rec.split ? p.n : undefined, chapters: p.chapters })); } catch { /* 다음에 */ }
}
function closePart(p){ if (p && !p.closed){ p.closed = true; try { closeSync(p.fd); } catch { /* 이미 닫힘 */ } } }
/** 1시간마다: 새 부를 만들고 녹화 창에 알린다 (녹화 창이 새 녹화기를 켠 뒤 옛 것을 1초 뒤에 끄고 'rec:partDone'을 보냄) */
function splitRecording(){
  if (!rec || rec.stopping || !rec.recWin || rec.recWin.isDestroyed() || !rec.cur) return;
  const prev = rec.cur;
  rec.split = true;
  for (const q of rec.parts) writePartMeta(q);   // 1부도 이제 "1부"
  const p = newPart(prev.n + 1, Date.now());
  const hi = rec.lastHi && session.item(rec.lastHi)?.title;
  if (hi){ p.chapters.add(`${hi} (앞 부에서 이어짐)`, p.startedAt); writePartMeta(p); }
  rec.recWin.webContents.send('rec:split', p.n);
  session.say(`녹화 ${prev.n}부를 마무리하고 ${p.n}부로 이어서 녹화합니다 (1시간마다 나눠 저장 · 끝낼 때 모두 _녹화 폴더로)`);
}
/** 앞에 띄운 자료가 바뀌면 목차에 남긴다 (session 'change'마다 불림) */
function noteChapter(){
  if (!rec?.cur) return;
  const id = session.highlight;
  if (!id || id === rec.lastHi) return;
  rec.lastHi = id;
  rec.cur.chapters.add(session.item(id)?.title, Date.now());
  writePartMeta(rec.cur);
}
function stopRecording(){
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  clearInterval(rec.spaceTimer); clearInterval(rec.splitTimer);
  session.say('녹화를 마무리하는 중…');
  rec.recWin?.webContents.send('rec:stop');
  setTimeout(() => { if (rec?.stopping) finishRecording(); }, 8000);   // 녹화 창이 답하지 않아도 마무리
}
/** 임시 파일을 수업 폴더 _녹화/로 옮기고 목차를 쓴다. 복구할 때도 쓴다 */
function recordingDest(file, meta, recovered){
  let m = {};
  try { m = JSON.parse(readFileSync(meta, 'utf8')); } catch { /* 목차 없이 */ }
  const root = m.root && existsSync(m.root) ? m.root : app.getPath('desktop');
  const dir = path.join(root, '_녹화');
  mkdirSync(dir, { recursive: true });
  const base = `${m.name ?? path.basename(file, '.mp4')}${m.part ? `_${m.part}부` : ''}${recovered ? '_복구' : ''}`;
  let dest = path.join(dir, `${base}.mp4`);
  for (let i = 2; existsSync(dest); i++) dest = path.join(dir, `${base}_${i}.mp4`);
  return { dest, m };
}
function recordingDone(dest, m, meta){
  const ch = Chapters.from(m.chapters);
  if (ch.list.length) writeFileSync(dest.replace(/\.mp4$/, '_목차.txt'), ch.text(`${m.title ?? ''} 녹화 목차`));
  try { unlinkSync(meta); } catch { /* 없음 */ }
  return dest;
}
/** 끝낼 때·복구할 때 (바로 끝나야 함) */
function moveRecording(file, meta, recovered = false){
  const { dest, m } = recordingDest(file, meta, recovered);
  try { renameSync(file, dest); } catch { copyFileSync(file, dest); unlinkSync(file); }
  return recordingDone(dest, m, meta);
}
/** 수업 중: 수업 폴더가 다른 드라이브(윈도우 구글 드라이브 G: 등)면 1GB 넘는 파일을 복사하는 동안 사이드바가 굳지 않게 */
async function moveRecordingAsync(file, meta){
  const { dest, m } = recordingDest(file, meta, false);
  try { renameSync(file, dest); }
  catch { session.say('녹화 파일을 수업 폴더로 옮기는 중… (사이드바는 그대로 쓸 수 있습니다)'); await copyFile(file, dest); unlinkSync(file); }
  return recordingDone(dest, m, meta);
}
/** sync: 사이드바를 끝낼 때 (기다릴 수 없어 바로 옮김) */
async function finishRecording({ sync = false } = {}){
  if (!rec) return;
  const r = rec; rec = null;
  clearInterval(r.spaceTimer); clearInterval(r.splitTimer);
  for (const p of r.parts) closePart(p);
  r.recWin?.destroy();
  push();
  const saved = [];
  for (const p of r.parts){
    let dest = null;
    try { dest = statSync(p.file).size > 0 ? (sync ? moveRecording(p.file, p.meta) : await moveRecordingAsync(p.file, p.meta)) : null; }
    catch (e){ session.say(`녹화 파일을 옮기지 못했습니다 (${e.message}) · ${p.file}`); continue; }
    if (dest) saved.push(dest);
    else { try { unlinkSync(p.file); unlinkSync(p.meta); } catch { /* 없음 */ } }
  }
  const len = clock(Date.now() - r.startedAt);
  const where = r.root ? '수업 폴더' : '바탕화면';
  let size = 0; for (const f of saved){ try { size += statSync(f).size; } catch { /* 없음 */ } }
  const toc = r.parts.some(p => p.chapters.list.length) ? ' · 목차 함께' : '';
  if (saved.length > 1) session.say(`녹화를 ${saved.length}개로 나눠 저장했습니다 (${len} · ${fmtBytes(size)}) · ${where} _녹화/${path.basename(saved[0])} 외${toc}`, { act: 'revealRec', id: saved[0], label: '녹화 폴더 열기' });
  else if (saved.length) session.say(`녹화를 저장했습니다 (${len} · ${fmtBytes(size)}) · ${where} _녹화/${path.basename(saved[0])}${toc}`, { act: 'revealRec', id: saved[0], label: '녹화 폴더 열기' });
  else session.say('녹화된 내용이 없어 저장하지 않았습니다');
  push();
}
/** 앱이 갑자기 꺼져 남은 녹화를 다음에 켤 때 _녹화/로 옮긴다 */
function recoverRecordings(){
  let names = [];
  try { names = readdirSync(recDir()).filter(n => n.endsWith('.mp4')); } catch { return; }
  for (const n of names){
    const file = path.join(recDir(), n), meta = file.replace(/\.mp4$/, '.json');
    try {
      if (statSync(file).size === 0){ unlinkSync(file); try { unlinkSync(meta); } catch {} continue; }
      const dest = moveRecording(file, meta, true);
      session.say(`지난번에 끝내지 못한 녹화를 복구했습니다 · _녹화/${path.basename(dest)}`);
    } catch { /* 다음에 다시 */ }
  }
}
const fromRec = e => rec?.recWin && !rec.recWin.isDestroyed() && e.sender === rec.recWin.webContents;
ipcMain.on('rec:chunk', (e, buf, n) => {
  if (!fromRec(e)) return;
  const p = rec.parts.find(x => x.n === Number(n)) ?? rec.cur;
  if (p && !p.closed) try { writeSync(p.fd, Buffer.from(buf)); } catch { /* 디스크 문제 */ }
});
ipcMain.on('rec:partDone', (e, n) => { if (fromRec(e)) closePart(rec.parts.find(x => x.n === Number(n))); });
ipcMain.on('rec:started', (e, info) => {
  if (!fromRec(e)) return;
  rec.mic = !!info?.mic;
  rec.sys = !!info?.sys;
  const sysMiss = prefs.recSys && !rec.sys
    ? ` · 컴퓨터 소리는 담지 못했습니다${process.platform === 'darwin' ? ' (맥에서는 아직 시험 중인 기능입니다 · 화면·마이크는 그대로 녹화)' : ''}` : '';
  const micMiss = rec.micAsked ? ' · 마이크가 꺼져 있어 목소리는 빠집니다 (시스템 설정 → 개인정보 보호 및 보안 → 마이크에서 수업 사이드바를 켜면 다음부터 담김)'
    : prefs.recMic !== false && !rec.mic ? ' · 마이크는 쓸 수 없어 빼고 녹화합니다' : '';
  session.say(`녹화를 시작했습니다 · ${rec.where}${rec.sys ? ' + 컴퓨터 소리' : ''}${rec.mic ? ' + 마이크' : ''}${sysMiss}${micMiss} · 학생 얼굴·목소리·이름이 담길 수 있으니 공유하기 전에 확인하세요`);
  push();
});
ipcMain.on('rec:stopped', e => { if (fromRec(e)) finishRecording(); });
ipcMain.on('rec:waiting', e => { if (fromRec(e)) session.say('맥이 허락을 묻는 창을 띄웠다면 "허용"을 눌러 주세요 · 누르면 녹화가 저절로 시작됩니다 (다시 누르지 않아도 됨)'); });
ipcMain.on('rec:error', (e, msg) => { if (!fromRec(e)) return; session.say(`녹화하지 못했습니다: ${msg}`); if (rec){ rec.stopping = true; finishRecording(); } });

const fromOverlay = e => [...overlays.values()].some(w => !w.isDestroyed() && w.webContents === e.sender);
ipcMain.on('overlay:wheel', (e, dy) => {
  if (!fromOverlay(e) || !Number.isFinite(dy)) return;
  tools.r = Math.max(60, Math.min(500, Math.round(tools.r - dy * 0.4)));
  for (const w of overlays.values()) if (!w.isDestroyed()) w.webContents.send('overlay:state', { r: tools.r });
});
ipcMain.on('overlay:close', e => { if (fromOverlay(e)) setTool('spot', false); });

// ---------- 배치 저장 (lesson.json layouts) ----------
let lastRemovedLayout = null;   // { root, layout, at } — 저장한 배치 지우기 되돌리기
function editLayouts(root, fn){
  const d = new LessonDoc(root).load();
  d.data.layouts = fn(Array.isArray(d.data.layouts) ? d.data.layouts : []);
  d.save();
  if (doc?.root === root) doc.load();   // 준비 화면이 이 수업을 열고 있으면 바로 다시 읽어, 나중에 저장할 때 배치를 지우지 않게
  refreshSessionIfSame(root);
  prepPush();
}

// ---------- 자동 숨김 ----------
async function setAutoHide(v){
  session.autoHide = !!v;
  saveSettings({ autoHide: session.autoHide });
  // 자동 숨김과 "가려지는 창 비키기"는 함께 쓸 수 없다 → 자동 숨김을 켜면 비키기를 끈다 (선생님 요청, 2026-11-22).
  // 계속 비키기 타이머도 먼저 멈춰서, 돌려놓는 동안 창을 다시 옮기지 않게 한다
  const asideOff = session.autoHide && prefs.aside;
  if (asideOff){ prefs.aside = false; saveSettings({ aside: false }); }
  syncAsideWatch();
  clearInterval(cursorTimer);
  collapsed = session.autoHide;
  placeSidebar();
  if (session.autoHide) cursorTimer = setInterval(watchCursor, 120);
  if (session.autoHide){
    // 고정을 풀면 옆으로 옮겼던 창을 돌려놓는다 (자동 숨김 중에는 펼칠 때마다 창이 들썩이지 않게 옮기지 않음)
    const n = await session.restoreAside();
    session.say(`자동 숨김: 화면 왼쪽 끝에 마우스를 대면 나타납니다 (왼쪽 가운데 노란 막대)${asideOff ? " · '가려지는 창 비키기'를 껐습니다" : ''}${n ? ` · 옮겼던 창 ${n}개를 돌려놓았습니다` : ''}`);
  } else {
    const n = prefs.aside ? await session.stepAside() : 0;
    session.say(`사이드바를 화면 왼쪽에 고정했습니다${n ? ` · 가려지던 창 ${n}개를 오른쪽으로 옮겼습니다` : ''}`);
  }
  syncAsideWatch();
}

// ---------- 설정 ----------
function setOpacity(v){
  const n = Number(v);
  if (!OPACITY_STEPS.includes(n)) return;
  prefs.opacity = n;
  saveSettings({ opacity: n });
  push();
}

async function setAside(v){
  prefs.aside = ASIDE_OK && !!v;
  saveSettings({ aside: prefs.aside });
  syncAsideWatch();
  if (!prefs.aside){
    const n = await session.restoreAside();
    return session.say(`고정해 두어도 다른 창을 옮기지 않습니다${n ? ` · 옮겼던 창 ${n}개를 돌려놓았습니다` : ''}`);
  }
  if (session.autoHide){
    // 비키기는 고정해 둘 때만 동작하므로, 자동 숨김 중에 켜면 사이드바를 고정한다 (자동 숨김을 켜면 비키기가 꺼지는 것과 짝)
    await setAutoHide(false);
    return session.say("'가려지는 창 비키기'를 켜서 사이드바를 고정했습니다 (자동 숨김 끔) · 가려지는 창을 오른쪽으로 옮깁니다");
  }
  const n = await session.stepAside();
  const later = ASIDE_KEEP ? '고정해 둔 동안 새로 가려지는 창도 옮깁니다' : '고정해 둔 동안 새로 연 창은 옮기지 않습니다';
  session.say(n ? `가려지던 창 ${n}개를 사이드바 오른쪽으로 옮겼습니다 · 고정을 풀거나 이 설정을 끄면 돌려놓습니다` : `사이드바에 가려진 창이 없습니다 · ${later}`);
}

let lastCursor = null;
function watchCursor(){
  if (!win) return;
  const p = screen.getCursorScreenPoint();
  const prev = lastCursor;
  lastCursor = p;
  if (collapsed){
    const wa = teacherArea(), bar = barRect();
    // 손잡이는 작아도 교사 화면 왼쪽 끝 어디에 대든 나온다. 왼쪽에 다른 모니터(학생 화면)가 있으면 그 화면은 빼고
    const atEdge = p.y >= wa.y && p.y <= wa.y + wa.height && p.x >= wa.x && p.x <= wa.x + EDGE_W;
    // 학생 화면이 왼쪽에 있으면 마우스가 끝에서 멈추지 않고 넘어가므로, 막대 높이에서 왼쪽으로 넘어간 것도 "밀었다"로 본다
    // (넘어간 뒤의 높이는 보지 않는다: 배율이 다른 화면에서는 같은 높이도 화면 단위 값이 달라진다)
    const inBand = pt => pt.y >= bar.y - HOT_MARGIN && pt.y <= bar.y + bar.height + HOT_MARGIN;
    const pushedPast = prev && inBand(prev) && prev.x >= wa.x && p.x < wa.x;
    if (atEdge || pushedPast){ collapsed = false; outSince = 0; placeSidebar(); push(); }
    return;
  }
  const b = win.getBounds();
  if (p.y >= b.y && p.y <= b.y + b.height && p.x >= b.x && p.x <= b.x + b.width + 16){
    outSince = 0;
  } else {
    outSince ||= Date.now();
    if (Date.now() - outSince > 700){ collapsed = true; outSince = 0; placeSidebar(); push(); }
  }
}

// ---------- 사이드바에서 진행할 수업 ----------
function runLesson(folder){
  try {
    const lesson = loadLesson(folder);
    const prev = session.lesson?.root;
    if (prev && prev !== lesson.root && prev !== doc?.root) clearLock(prev, DEVICE);
    if (prev === lesson.root) session.reload(lesson); else session.load(lesson);
    sessionMtime = mtimeOf(path.join(lesson.root, 'lesson.json'));
    writeLock(lesson.root, DEVICE);
    saveSettings({ lastFolder: lesson.root });
    return true;
  } catch (e){
    session.say(e.message);
    return false;
  }
}

/** 편집한 수업이 사이드바에서 진행 중이면 바로 반영 */
function refreshSessionIfSame(root){
  if (session.lesson?.root !== root) return;
  try { session.reload(loadLesson(root)); sessionMtime = mtimeOf(path.join(root, 'lesson.json')); }
  catch (e){ session.say(e.message); }
}

// ---------- 발표자 화면 · 휴대폰 리모컨 (docs/PLAN.md 13 "4단계 확장") ----------
// 두 화면은 같은 웹 페이지(renderer/live.*)를 LiveServer에서 받는다. 발표자 화면은 이 PC 안(127.0.0.1) 창,
// 휴대폰은 같은 와이파이에서 QR 주소로. 휴대폰 주소의 열쇠는 리모컨을 켤 때마다 새로 만든다.
const timing = new Timing();
let presWin = null, remote = null, nextThumb = null, thumbTimer = null;
const memoCache = new Map();   // 메모 파일 → { m: 고친 시각, text }
function memoText(abs){
  try {
    const m = statSync(abs).mtimeMs, c = memoCache.get(abs);
    if (c?.m === m) return c.text;
    let text = readFileSync(abs, 'utf8');
    if (text.length > 20000) text = `${text.slice(0, 20000)}\n…`;
    memoCache.set(abs, { m, text });
    return text;
  } catch { return ''; }
}
function liveState(){
  const snap = session.snapshot();
  const v = liveView(snap.lesson, snap.highlight, timing);
  // 지난 시간은 화면이 since로 스스로 센다 (같은 내용이면 다시 보내지 않도록 시간이 흐르는 값은 뺀다)
  if (v){ delete v.lesson.elapsed; if (v.section){ delete v.section.elapsed; delete v.section.over; } }
  return {
    live: v,
    memo: memoFor(session.lesson, snap.highlight).map(m => ({ title: m.title, text: memoText(m.abs) })).filter(m => m.text.trim()),
    thumb: nextThumb && nextThumb.id === v?.next?.id ? nextThumb.v : null,
    cover: cover.mode, dual: snap.dual, rec: rec ? { since: rec.startedAt } : null, msg: snap.msg,
  };
}
async function liveAct(action, arg){
  if (!session.lesson && action !== 'blank') return;
  try {
    if (action === 'next') await session.next({ skipMemo: true });
    else if (action === 'prev') await session.prev();
    else if (action === 'activate'){ if (typeof arg === 'string' && session.item(arg)) await session.activate(arg); }
    else if (action === 'freeze' || action === 'blank') await setCover(action);
    else if (action === 'hideOthers') await session.hideOthers();
    else if (action === 'restartClock'){ timing.restart(); session.say('수업·구간 시계를 지금부터 다시 잽니다'); }
  } catch (e){ session.say(e.message); }
}
const liveSrv = new LiveServer({
  dir: path.join(HERE, 'renderer'), getState: liveState, onAct: liveAct,
  getThumb: () => nextThumb?.buf ?? null,
  // 휴대폰이 처음 붙으면 QR을 접는다 (모니터 한 대일 때 학생이 찍지 않게)
  onClients: () => { if (remote && liveSrv.clients('lan') > 0) remote.showQr = false; push(); },
});
function syncLive(){
  timing.update(session.lesson, session.highlight);
  liveSrv.broadcast();
  const want = !!presWin || liveSrv.clients('lan') > 0;
  if (want && !thumbTimer){ thumbTimer = setInterval(refreshThumb, 3000); refreshThumb(); }
  else if (!want && thumbTimer){ clearInterval(thumbTimer); thumbTimer = null; nextThumb = null; }
}
/** 다음 자료 창이 미리 열려 있으면 작게 찍어 둔다 (화면 기록 권한이 있을 때만). 다음 자료가 바뀌면 바로, 그대로면 30초마다 */
let thumbBusy = false;
async function refreshThumb(){
  if (thumbBusy || screenAccess() !== 'granted' || !session.lesson) return;
  const nx = liveView(session.snapshot().lesson, session.highlight, timing)?.next;
  const wid = nx ? session.state.get(nx.id)?.wid : null;
  if (!wid){ if (nextThumb){ nextThumb = null; liveSrv.broadcast(); } return; }
  if (nextThumb?.id === nx.id && Date.now() - nextThumb.at < 30000) return;   // 같은 자료면 30초마다 (창 그림 찍기는 모든 창을 찍어 1초쯤 걸림)
  thumbBusy = true;
  try {
    const srcs = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 480, height: 300 } });
    const src = srcs.find(x => Number(String(x.id).split(':')[1]) === Number(wid));
    nextThumb = src && !src.thumbnail.isEmpty() ? { id: nx.id, wid, buf: src.thumbnail.toJPEG(75), v: `${nx.id}-${Date.now()}`, at: Date.now() } : null;
    liveSrv.broadcast();
  } catch { /* 다음에 다시 */ } finally { thumbBusy = false; }
}

async function setPresenter(on){
  if (!on){ presWin?.close(); return; }
  if (presWin){ presWin.show(); presWin.focus(); return; }
  await liveSrv.listen('local', '127.0.0.1');
  const wa = teacherArea();
  const w = Math.min(1100, wa.width - SIDEBAR_W - 40), h = Math.min(720, wa.height - 20);
  presWin = new BrowserWindow({
    x: Math.round(wa.x + SIDEBAR_W + Math.max(20, (wa.width - SIDEBAR_W - w) / 2)), y: Math.round(wa.y + Math.max(10, (wa.height - h) / 2)),
    width: w, height: h, minWidth: 360, minHeight: 420, title: '발표자 화면 — 수업 사이드바', backgroundColor: '#1b2f2a', show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  lockDown(presWin);
  onGone(presWin, '발표자 화면', () => presWin?.destroy());
  presWin.loadURL(liveSrv.url('local'));
  presWin.once('ready-to-show', () => presWin?.show());
  presWin.on('closed', () => { presWin = null; liveSrv.close('local'); push(); });
  session.say(session.dual ? '발표자 화면을 교사 화면에 열었습니다 · 진행 메모, 구간 시계, 다음 자료 · 키보드 → 다음, ← 이전'
    : '발표자 화면을 열었습니다 · 모니터가 한 대라 학생에게도 보입니다');
  push();
}

// 와이파이가 바뀌면(핫스팟으로 옮김 등) 이 PC 주소도 바뀐다. 옛 주소의 QR은 휴대폰에서 "연결 거부"가 나므로 주소를 새로 만든다
let netWatch = null;
function watchNet(){
  clearInterval(netWatch); netWatch = null;
  if (!remote) return;
  netWatch = setInterval(() => {
    if (!remote) return watchNet();
    const l = liveSrv.ls.get('lan'); if (!l) return;   // 주소를 만드는 중
    const a = lanAddress(os.networkInterfaces());
    if (a && a.address !== l.host) setRemote(true, true);   // 잠깐 끊긴 동안(a 없음)은 기다린다
  }, 3000);
}
async function setRemote(on, moved = false){
  liveSrv.close('lan');
  if (!on){
    if (remote){ remote = null; session.say('휴대폰 리모컨을 껐습니다 · 연결했던 휴대폰은 더 이상 조작할 수 없습니다'); }
    watchNet();
    return push();
  }
  const a = lanAddress(os.networkInterfaces());
  if (!a){ remote = null; session.say('와이파이(또는 유선 인터넷)에 연결되어 있지 않아 휴대폰 리모컨을 켤 수 없습니다'); return push(); }
  try { await liveSrv.listen('lan', a.address); }
  catch (e){ remote = null; session.say(`휴대폰 리모컨을 켜지 못했습니다 (${e.code ?? e.message})`); return push(); }
  const url = liveSrv.url('lan');
  const q = qrcode(0, 'M'); q.addData(url); q.make();
  remote = { url, qr: q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }), showQr: true };
  watchNet();
  if (moved){ session.say('와이파이가 바뀌어 리모컨 주소를 새로 만들었습니다 · 휴대폰으로 QR을 다시 찍어 주세요 (휴대폰도 같은 와이파이)'); return push(); }
  session.say(`휴대폰 카메라로 QR을 찍어 주세요 (이 PC와 같은 와이파이) · 처음이면 '들어오는 연결 허용'을 물을 수 있습니다${session.dual ? '' : ' · 모니터가 한 대라 QR이 학생에게도 보입니다. 연결한 뒤 QR을 닫아 주세요'}`);
  push();
}

// ---------- 링크 QR (docs/PLAN.md 15 "학생 공유 QR") ----------
// 링크 자료의 주소를 학생 화면(모니터 한 대면 이 화면)에 큰 QR로 띄운다. 누르거나 Esc로 닫는다
let qrWin = null;
function shortUrl(u){
  try { const x = new URL(u); return (x.host.replace(/^www\./, '') + (x.pathname === '/' ? '' : x.pathname)).slice(0, 60) + (u.length > 70 ? '…' : ''); } catch { return ''; }
}
function closeQr(){ if (qrWin && !qrWin.isDestroyed()) qrWin.close(); qrWin = null; }
function shareQr(id){
  if (qrWin && !qrWin.isDestroyed()){ closeQr(); return session.say('링크 QR을 닫았습니다'); }
  const it = session.item(id);
  if (!it?.url || !/^https?:\/\//i.test(it.url)) return session.say('링크가 있는 자료만 QR로 띄울 수 있습니다');
  const q = qrcode(0, 'M'); q.addData(it.url); q.make();
  const src = `data:image/svg+xml;base64,${Buffer.from(q.createSvgTag({ cellSize: 8, margin: 0, scalable: true })).toString('base64')}`;
  const d = coverDisplay();
  qrWin = new BrowserWindow({
    ...d.bounds, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, show: false, alwaysOnTop: true, hasShadow: false, backgroundColor: '#1b2f2a', enableLargerThanScreen: true,
    type: process.platform === 'darwin' ? 'panel' : undefined, thickFrame: false,   // 윈도우: 보이지 않는 테두리(5픽셀)가 교사 화면으로 넘치지 않게
    webPreferences: SECURE('qr-preload.cjs'),
  });
  qrWin.setAlwaysOnTop(true, 'screen-saver');   // 겹침 창·가림 창과 같은 높이, 사이드바(한 칸 위)보다 아래
  qrWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  lockDown(qrWin);
  onGone(qrWin, '링크 QR', () => { qrWin?.destroy(); qrWin = null; });
  const w = qrWin;
  w.loadFile(path.join(HERE, 'renderer', 'qr.html'));
  w.webContents.on('did-finish-load', () => { w.webContents.send('qr:show', { title: it.title, src, short: shortUrl(it.url) }); w.setBounds(d.bounds); w.show(); w.moveTop(); w.focus(); });
  w.on('closed', () => { if (qrWin === w) qrWin = null; push(); });
  win?.setAlwaysOnTop(true, 'screen-saver', 1);   // 사이드바는 그 위
  session.say(`'${it.title}' 링크를 ${session.dual ? '학생 화면에 ' : ''}QR로 띄웠습니다 · 화면을 누르거나 Esc로 닫습니다`);
}
ipcMain.on('qr:close', e => { if (qrWin && !qrWin.isDestroyed() && e.sender === qrWin.webContents) closeQr(); });

// ---------- 새 버전 알림 (docs/PLAN.md 13 "서명·자동 업데이트") ----------
// 하루 한 번 GitHub Releases의 최신 버전을 보고, 새 버전이면 사이드바에 "내려받기"를 보인다. 깔기는 선생님이 직접 (update.js 맨 위 이유)
let update = null;   // { version, url, page, notes, size, dismissed }
async function runUpdateCheck({ manual = false } = {}){
  try {
    const u = DEBUG_ON && process.env.SIDEBAR_FAKE_UPDATE
      ? { version: process.env.SIDEBAR_FAKE_UPDATE, url: process.env.SIDEBAR_FAKE_UPDATE_URL || 'https://github.com/janghwansangai/lesson-sidebar/releases', page: 'https://github.com/janghwansangai/lesson-sidebar/releases', notes: '시험용 새 버전', size: null }
      : await checkUpdate(app.getVersion(), { fetchFn: net.fetch });
    saveSettings({ lastUpdateCheck: Date.now() });
    if (!updating) update = u;   // 받는 중이면 진행 표시를 지우지 않는다
    push();
    // 선생님이 직접 "업데이트 확인"을 눌렀으면(설정·도움말) 새 버전을 바로 받아 바꿔 깐다 — 사이드바 위 '업데이트'를 또 누르지 않게 (선생님 요청)
    if (manual){
      if (u && !updating) installUpdate();
      else if (!u) updSay(`지금 버전(${app.getVersion()})이 가장 새 버전입니다`);
    }
    return true;
  } catch (e){
    if (manual) updSay(`새 버전을 확인하지 못했습니다 (인터넷 연결 확인 · ${e.message})`);
    return false;
  }
}
// ---------- 업데이트 바꿔 깔기 (core/selfupdate.js) ----------
// 시험(SIDEBAR_DEBUG=1)에서만: SIDEBAR_UPDATE_TEST=<시험용 .app 경로> — 그 앱을 바꾸고 다시 켜지 않는다. SIDEBAR_FAKE_UPDATE_URL은 127.0.0.1만
const UPDATE_TEST = DEBUG_ON ? process.env.SIDEBAR_UPDATE_TEST || null : null;
let updating = false;
let updMsg = null;   // 마지막 업데이트 안내 — 도움말 창에서 "업데이트 확인"을 눌렀을 때 그 창에도 보인다
/** 업데이트 진행(받는 중 %, 바꿔 까는 중)과 안내를 도움말 창에 보낸다 */
function helpUpdate(extra = {}){
  if (!helpWin || helpWin.isDestroyed()) return;
  helpWin.webContents.send('help:update', { version: update?.version ?? null, phase: update?.phase ?? null, pct: update?.pct ?? null, msg: updMsg, ...extra });
}
function updSay(msg, opt){ updMsg = msg; session.say(msg, opt); helpUpdate(); }
const updPush = () => { push(); helpUpdate(); };
async function installUpdate(){
  const u = update;
  if (!u || updating) return;
  updMsg = null;
  if (rec) return updSay('녹화 중에는 업데이트하지 않습니다 · 녹화를 끝낸 뒤 눌러 주세요');
  const page = isReleaseUrl(u.page) ? u.page : `https://github.com/${GH_REPO}/releases`;
  const byHand = why => { if (!UPDATE_TEST) shell.openExternal(isReleaseUrl(u.url) ? u.url : page).catch(e => logErr('업데이트 페이지 열기', e)); updSay(`${why} · 브라우저에서 새 버전을 받아 직접 설치해 주세요 (사이드바를 끝낸 뒤 덮어 설치)`); };
  const asset = typeof u.url === 'string' && (u.url.startsWith(`https://github.com/${GH_REPO}/releases/download/`) || (UPDATE_TEST && u.url.startsWith('http://127.0.0.1:')));
  if (!app.isPackaged && !UPDATE_TEST) return byHand('개발용으로 켠 사이드바라 바꿔 깔 수 없습니다');
  if (!asset || (IS_WIN && process.env.PORTABLE_EXECUTABLE_FILE) || (!IS_WIN && process.platform !== 'darwin')) return byHand('이 PC에 맞는 설치 파일을 찾지 못했습니다');
  const macApp = process.platform === 'darwin' ? (UPDATE_TEST ?? currentMacApp(app.getPath('exe'))) : null;
  if (process.platform === 'darwin' && !macApp) return byHand('응용 프로그램 폴더에서 켠 사이드바가 아니라 바꿔 깔 수 없습니다');
  updating = true;
  const dir = IS_WIN ? updDirWin() : workDirOf(app.getPath('temp'));
  let got = false;   // 다 받았는지 (받기 실패와 설치 실패를 다르게 안내)
  try {
    rmSync(dir, { recursive: true, force: true });
    const file = path.join(dir, path.basename(new URL(u.url).pathname));
    u.phase = 'downloading'; u.pct = 0; updPush();
    let shown = 0;
    // 받기는 업데이트만 쓰는 메모리 세션으로 하고, 다시 받을 때마다 새 세션(새 연결)으로 바꾼다.
    // 공개 직후 GitHub가 400으로 답하면 그 연결이 망가진 채 다시 쓰여 다시 받기가 모두 ERR_HTTP2_PROTOCOL_ERROR로
    // 실패했다 — 사이드바를 껐다 켜야만 됐다 (2026-11-22 v0.3.4 시험, docs/poc/mac.md 76)
    const dlSession = name => { const ss = eSession.fromPartition(name); ss.setUserAgent(`LessonSidebar/${app.getVersion()} (${process.platform})`); return ss; };
    let dl = dlSession(`update-${Date.now()}`);
    await download(u.url, file, { fetchFn: (url, o) => dl.fetch(url, o), expected: u.size, sha256: u.sha256 ?? null, onProgress: pct => { u.pct = pct; if (Date.now() - shown > 400){ shown = Date.now(); updPush(); } },
      onRetry: (n, e) => { dl.closeAllConnections?.().catch(() => {}); dl = dlSession(`update-${Date.now()}-${n}`);
        logErr('업데이트 받기 다시', `${n}번째 · ${e.message} ${e.detail ?? ''}`); updSay(`새 버전을 받지 못해 잠시 뒤 다시 받습니다 (${e.message})`); } });
    got = true;
    u.phase = 'installing'; updPush();
    if (process.platform === 'darwin'){
      const staged = await stageMacUpdate(file, { currentApp: macApp, version: u.version, workDir: dir });
      rmSync(dir, { recursive: true, force: true });   // 받은 설치판(120MB)은 이제 필요 없음
      startMacSwap({ pid: process.pid, staged, dest: macApp, relaunch: !UPDATE_TEST });
      updSay(`새 버전 ${u.version}을 받았습니다 · 사이드바를 껐다가 새 버전으로 다시 켭니다`);
    } else {
      try { await startWinInstaller(file); }
      catch (e){
        // 보안 프로그램이 자동 설치를 막았다: 받아 둔 설치 파일을 탐색기로 보여 준다 (브라우저로 다시 받게 하지 않는다 — 저장 창이 떠 헷갈렸다)
        logErr('업데이트 설치 실행', e);
        updating = false; u.phase = null; u.pct = null; updPush();
        shell.showItemInFolder(file);
        updSay(`새 버전 ${u.version}을 받았지만 보안 프로그램이 자동 설치를 막았습니다 · 열린 폴더의 설치 파일(${path.basename(file)})을 두 번 눌러 설치해 주세요 (켜 둔 사이드바는 설치할 때 저절로 꺼집니다)`);
        return;
      }
      updSay(`새 버전 ${u.version}을 받았습니다 · 사이드바를 끄고 설치합니다 (설치가 끝나면 다시 켜집니다)`);
    }
    setTimeout(() => app.quit(), IS_WIN ? 400 : 1500);   // 윈도우 설치 프로그램(--updated)은 사이드바가 끝나기를 기다린다
  } catch (e){
    logErr('업데이트', `${e.message} ${e.detail ?? ''}`);
    updating = false; u.phase = null; u.pct = null; updPush();
    // 받기가 안 됐으면(인터넷·GitHub 일시 오류) 브라우저 저장 창을 띄우지 않고 다시 눌러 달라고 한다
    if (!got) return updSay(`새 버전을 받지 못했습니다 (${e.message}) · 잠시 뒤 '업데이트'를 다시 눌러 주세요`, { act: 'updatePage', label: '내려받기 페이지 열기' });
    byHand(`새 버전을 바꿔 깔지 못했습니다 (${e.message})`);
  }
}
/** 윈도우: 받은 설치 파일을 둘 곳 */
const updDirWin = () => winUpdateDir(process.env.LOCALAPPDATA, app.getPath('temp'));
/** 윈도우: 지난번 업데이트에서 남은 설치 파일(120MB)을 지운다 (설치 프로그램이 다 끝난 뒤에 켜지므로 잠시 뒤) */
function cleanupWinUpdate(){
  if (!IS_WIN || !app.isPackaged) return;
  setTimeout(() => { try { rmSync(updDirWin(), { recursive: true, force: true }); } catch { /* 아직 쓰는 중이면 다음에 */ } }, 30000);
}
/** 맥: 바꿔 깐 뒤 남은 옛 앱(.LessonSidebar.old-….app)은 휴지통으로, 바꾸다 남은 복사본(.updating)은 지운다 */
async function cleanupOldApps(){
  if (process.platform !== 'darwin' || !app.isPackaged) return;
  const me = currentMacApp(app.getPath('exe')); if (!me) return;
  let names = [];
  try { names = readdirSync(path.dirname(me)); } catch { return; }
  for (const p of leftovers(me, names)) await shell.trashItem(p).catch(() => {});
  rmSync(path.join(path.dirname(me), `.${path.basename(me, '.app')}.updating.app`), { recursive: true, force: true });
  rmSync(workDirOf(app.getPath('temp')), { recursive: true, force: true });   // 바꾸다 남은 받은 파일
}

// ---------- 오류 신고 · 도움말 ----------
// 오류 신고: 기본 브라우저로 다있쌤 오류 취합 센터를 연다 (앱 이름·버전·화면 이름만 보낸다 — 선생님·학생 정보는 넣지 않음)
const BUG_URL = 'https://script.google.com/macros/s/AKfycbxsRD7vRlEP9oKlvlDDPww8cYaDadTTIp1KrqYWSVU5qE5_gUh3bNUskBhHDlXH6FskvA/exec';
const bugUrl = (v, where) => `${BUG_URL}?app=lesson-sidebar&v=${encodeURIComponent(v)}&where=${encodeURIComponent(where)}`;
const OS_NAME = IS_WIN ? '윈도우' : process.platform === 'darwin' ? '맥' : process.platform;
function reportBug(where){
  shell.openExternal(bugUrl(app.getVersion(), `${String(where).slice(0, 30)} (${OS_NAME})`));
  session.say('오류 신고 페이지를 브라우저에서 열었습니다 · 어떤 상황이었는지 적어 보내 주세요');
}
// 도움말: 앱 안의 페이지(인터넷 없이 열림). 링크는 다있쌤 툴즈만 기본 브라우저로 연다
const TOOLS_URL = 'https://hwansang.kr/tools';
let helpWin = null;
function openHelp(){
  if (helpWin && !helpWin.isDestroyed()){ helpWin.show(); helpWin.focus(); return; }
  const wa = teacherArea();
  const w = Math.min(860, wa.width - SIDEBAR_W - 40), h = Math.min(820, wa.height - 20);
  helpWin = new BrowserWindow({
    x: Math.round(wa.x + SIDEBAR_W + Math.max(20, (wa.width - SIDEBAR_W - w) / 2)), y: Math.round(wa.y + Math.max(10, (wa.height - h) / 2)),
    width: w, height: h, minWidth: 420, minHeight: 400, title: '도움말 — 수업 사이드바', backgroundColor: '#14241f', show: false,
    webPreferences: SECURE('help-preload.cjs'),
  });
  lockDown(helpWin);
  onGone(helpWin, '도움말', () => helpWin?.destroy());
  helpWin.loadFile(path.join(HERE, 'renderer', 'help.html'));
  helpWin.once('ready-to-show', () => { helpWin.show(); helpWin.focus(); app.focus({ steal: true }); });
  helpWin.on('closed', () => { helpWin = null; });
}
const fromHelp = e => helpWin && !helpWin.isDestroyed() && e.sender === helpWin.webContents;
ipcMain.handle('help:info', e => fromHelp(e) ? { version: app.getVersion(), os: IS_WIN ? 'win' : 'mac', keys: SHORTCUTS.map(s => ({ key: keyLabel(s), label: s.label })) } : null);
ipcMain.on('help:act', async (e, what) => {
  if (!fromHelp(e)) return;
  if (what === 'tools') shell.openExternal(TOOLS_URL);
  else if (what === 'bug') reportBug('도움말');
  else if (what === 'update'){
    if (updating) return helpUpdate();   // 이미 받는 중이면 진행만 보여 준다
    updMsg = null;
    const ok = await runUpdateCheck({ manual: true });   // 새 버전이면 바로 받아 바꿔 깐다 (진행은 helpUpdate로)
    if (e.sender.isDestroyed()) return;
    if (!ok) e.sender.send('help:update', { error: true, msg: updMsg });
    else if (!update) e.sender.send('help:update', { latest: app.getVersion() });
  }
});

function scheduleUpdateCheck(){
  // 개발 중(npx electron .)에는 확인하지 않는다. 시험할 때는 SIDEBAR_FAKE_UPDATE=0.2.0
  if (!app.isPackaged && !process.env.SIDEBAR_FAKE_UPDATE) return;
  const due = () => prefs.updateCheck && Date.now() - (readSettings().lastUpdateCheck ?? 0) > 20 * 3600e3;
  setTimeout(() => { if (due()) runUpdateCheck(); }, 15000);
  setInterval(() => { if (due()) runUpdateCheck(); }, 3600e3);
}

// ---------- 수업 준비 창 ----------
function openPrep(){
  if (prepWin){ prepWin.show(); prepWin.focus(); return; }
  const wa = teacherArea();
  const w = Math.min(1200, wa.width - SIDEBAR_W - 40), h = Math.min(820, wa.height - 20);
  prepWin = new BrowserWindow({
    x: Math.round(wa.x + SIDEBAR_W + Math.max(20, (wa.width - SIDEBAR_W - w) / 2)), y: Math.round(wa.y + Math.max(10, (wa.height - h) / 2)),
    width: w, height: h, minWidth: 760, minHeight: 520, title: '수업 준비 — 수업 사이드바', backgroundColor: '#f2f4f1', show: false,
    webPreferences: SECURE('prep-preload.cjs'),
  });
  lockDown(prepWin);
  onGone(prepWin, '수업 준비', () => setTimeout(() => { if (prepWin && !prepWin.isDestroyed()) prepWin.reload(); }, 300));
  prepWin.loadFile(path.join(HERE, 'renderer', 'prep.html'));
  prepWin.once('ready-to-show', () => { prepWin.show(); app.focus({ steal: true }); });
  prepWin.on('closed', () => { prepWin = null; });
}

const libraryRoot = () => readSettings().libraryRoot ?? null;
const documentsDir = () => { try { return app.getPath('documents'); } catch { return null; } };

/** 처음 켰을 때(보관함을 정한 적이 없을 때) 이 PC 안의 폴더를 묻지 않고 보관함으로 정한다 (2026-12-08 선생님 결정, docs/poc/mac.md 86).
 *  문서 폴더 → (문서가 OneDrive 등 동기화 폴더거나 쓸 수 없으면) 사용자 폴더 → 설정 폴더 순으로 써 보고 되는 곳.
 *  예전에 정한 보관함(구글 드라이브 포함)은 그대로 둔다. 설정 파일을 읽지 못하면(깨짐 등) 아무것도 바꾸지 않는다.
 *  개발·시험 실행은 선생님 문서 폴더를 건드리지 않게 설정 폴더(시험용) 안에 둔다 */
function setupDefaultLibrary(){
  let s;
  try { s = JSON.parse(readFileSync(settingsFile(), 'utf8')); }
  catch (e){ if (e.code !== 'ENOENT') return; s = {}; }
  if (s.libraryRoot) return;
  const inData = path.join(app.getPath('userData'), LIB_NAME);
  const cands = !app.isPackaged || process.env.SIDEBAR_USERDATA ? [inData]
    : [...localRoots({ documents: documentsDir() }).map(c => c.path), inData];
  for (const dir of cands){
    try { mkdirSync(dir, { recursive: true }); } catch { continue; }
    if (writeProblem(dir)) continue;
    saveSettings({ libraryRoot: dir, libraryAuto: true });
    return;
  }
}

/** 보관함에 쓰다 실패한 오류를 쉬운 말로: 보관함 자체를 못 쓰는 경우(구글 드라이브가 꺼짐·쓸 권한 없음)만 바꾸고, 나머지는 그대로 */
const LIB_ERR = new Set(['ENOENT', 'ENOTDIR', 'EPERM', 'EACCES', 'EROFS', 'EIO', 'ENXIO', 'ENODEV']);
function libraryErrorText(e){
  const lib = libraryRoot();
  if (!lib || !LIB_ERR.has(e?.code)) return null;
  const problem = writeProblem(lib);
  return problem ? writeProblemText(problem, lib) : null;
}

// 보관함 고르기에 보일 것: 추천 위치(처음 한 번 읽어 둠)와 구글 드라이브에서 찾은, 이미 쓰던 보관함 (다른 PC가 만든 것 포함)
let libSug = null, libFound = null, libFoundAt = 0;
// 같은 폴더인지: 한글 이름의 NFC/NFD 차이(맥에서 만든 이름)와 윈도우의 대소문자 차이는 같은 것으로 본다
const pathKey = p => { const r = path.resolve(String(p)).normalize('NFC'); return process.platform === 'win32' ? r.toLowerCase() : r; };
const samePath = (a, b) => !!a && !!b && pathKey(a) === pathKey(b);
function librarySuggestions(){
  return libSug ??= suggestRoots({ documents: documentsDir() }).map(s => ({ ...s, where: shortPath(s.path) }));
}
async function findLibrariesNow(){
  if (libFound?.busy) return;
  if (libFound && Date.now() - libFoundAt < 60_000) return prepPush();   // 방금 찾았으면 그대로 (드라이브를 자꾸 훑지 않게)
  libSug = null;
  const starts = searchStarts(librarySuggestions());
  if (!starts.length){ libFound = { busy: false, list: [], none: true }; return prepPush(); }
  // 맥에 구글 계정이 여럿이면 어느 계정의 보관함인지 가린 메일로 붙인다 (추천과 같은 이름)
  const acct = p => librarySuggestions().find(s => s.kind === 'drive' && s.label.includes('@') && p.startsWith(path.dirname(path.dirname(s.path)) + path.sep))?.label;
  const show = list => list.slice(0, 8).map(f => ({ ...f, name: path.basename(f.path).normalize('NFC'),
    where: acct(f.path) ? shortPath(f.path).replace(/^구글 드라이브/, acct(f.path)) : shortPath(f.path) }));
  libFound = { busy: true, list: [] };
  prepPush();
  try {
    // 찾는 대로 보여 준다 (맥 구글 드라이브는 처음 여는 폴더 목록을 받느라 느릴 수 있음)
    const r = await findLibraries(starts, { onFound: list => { libFound = { busy: true, list: show(list) }; prepPush(); } });
    libFound = { busy: false, partial: !r.done, list: show(r.list) };
  } catch { libFound = { busy: false, list: [] }; }
  libFoundAt = Date.now();
  prepPush();
}

function prepSnapshot(){
  const root = libraryRoot();
  const openIds = doc && session.lesson?.root === doc.root
    ? [...session.state].filter(([, st]) => st.wid).map(([id]) => id) : [];
  let lockedBy = null;
  if (doc){ lockedBy = otherLock(doc.root, DEVICE)?.device ?? null; }
  return {
    // 처음에는 짧은 위치(where)로 보인다: 전체 경로에는 PC 사용자 이름·구글 계정 이메일이 들어 있어 연수 화면에 띄우면 드러난다.
    // 위치 글자를 누르면 전체 경로로 바뀌고(fullPath), 그 선택은 설정에 남는다
    library: { root, where: shortPath(root), lessons: root ? listLessons(root) : [], libName: LIB_NAME, hidden: root ? hiddenLessons(root).size : 0,
      // 보관함 폴더가 없어졌으면(구글 드라이브가 꺼짐 등) 알린다 — 매번 쓰기 시험은 하지 않고 있는지만 본다 (가볍게)
      problem: root && !existsSync(root) ? writeProblemText('missing', root) : null,
      auto: !!readSettings().libraryAuto,
      // 추천 위치는 처음(보관함 없음)이나 고르기 칸을 열었을 때만 읽는다 (윈도우는 드라이브 문자마다 폴더 목록을 읽음)
      suggestions: !root || libFound ? librarySuggestions().map(s => ({ ...s, current: samePath(s.path, root) })) : [],
      found: libFound && { ...libFound, list: libFound.list.map(f => ({ ...f, current: samePath(f.path, root),
        dup: librarySuggestions().findIndex(s => samePath(s.path, f.path)) })) } },
    doc: doc ? { ...doc.snapshot(), where: shortPath(doc.root), lockedBy } : null,
    running: session.lesson?.root ?? null, openIds, device: DEVICE, msg: prepMsg, platform: process.platform, fullPath: !!readSettings().prepFullPath,
    check: doc && lastCheck?.root === doc.root ? lastCheck : null,
    conflicts: doc ? findConflicts(doc.root) : [],
  };
}
function prepPush(){ prepWin?.webContents.send('prep:state', prepSnapshot()); }
function note(msg){ prepMsg = msg; prepPush(); }

function openDoc(folder){
  const next = new LessonDoc(folder).load();
  if (doc && doc.root !== next.root && doc.root !== session.lesson?.root) clearLock(doc.root, DEVICE);
  const other = otherLock(next.root, DEVICE);
  doc = next;
  writeLock(doc.root, DEVICE);
  saveSettings({ lastPrepFolder: doc.root });
  note(other ? `주의: '${other.device}'에서 이 수업을 ${Math.max(1, Math.round((Date.now() - other.at) / 60000))}분 전까지 열고 있었습니다. 동시에 고치면 내용이 부딪힐 수 있습니다`
             : `'${doc.data.title}' 수업을 열었습니다`);
}

// ---------- 웹 자료 저장본 (docs/PLAN.md 15 "웹 자료 스냅샷") ----------
// 준비할 때 웹 페이지를 PDF로 찍어 둔다 → 수업 중 인터넷이 끊겨도 저장본을 띄울 수 있다.
// 따로 떨어진 메모리 세션(쿠키·로그인 없음)의 보이지 않는 창에서 열고, 내려받기·새 창·권한 요청은 모두 막는다
let snapSession = null;
function snapshotSession(){
  if (snapSession) return snapSession;
  snapSession = eSession.fromPartition('snapshot');   // persist: 없음 → 메모리에만
  snapSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  snapSession.on('will-download', e => e.preventDefault());
  return snapSession;
}
async function snapshotPdf(url){
  const w = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { session: snapshotSession(), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.setAudioMuted(true);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    await Promise.race([w.loadURL(url), wait(30000).then(() => { throw new Error('30초 안에 열리지 않았습니다'); })]);
    await wait(1500);
    // 아래로 내려 가며 늦게 뜨는 그림을 불러온 뒤 맨 위로 (최대 30000px)
    await Promise.race([w.webContents.executeJavaScript(`new Promise(r => { let y = 0; const t = setInterval(() => { scrollBy(0, 900); y += 900;
      if (y > document.documentElement.scrollHeight || y > 30000){ clearInterval(t); scrollTo(0, 0); r(); } }, 120); })`), wait(8000)]).catch(() => {});
    await wait(800);
    return await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
  } finally { w.destroy(); }
}

function needDoc(){ if (!doc) throw new Error('먼저 왼쪽에서 수업을 고르거나 새로 만드세요'); return doc; }

const insideDir = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };
/** 이 수업 자료가 사이드바에서 열려 있거나 녹화 중이면 그 까닭 (옮기기·지우기를 하면 안 됨) */
function busyReason(root){
  if (rec?.root === root) return '녹화 중';
  if (session.lesson?.root === root && [...session.state].some(([, st]) => st.wid)) return '사이드바에서 자료가 열려 있음';
  return null;
}
/** 사이드바가 이 수업을 진행 중이면(열린 자료 없음) 예시 수업으로 바꿔 둔다 → 그 수업 폴더를 옮기거나 지울 수 있다 */
function releaseFromSidebar(root){
  if (session.lesson?.root !== root) return false;
  runLesson(sampleLesson());
  return true;
}
/** 보던 수업이 이 보관함 밖이면 닫는다 (왼쪽 목록과 오른쪽 내용이 어긋나지 않게) */
function closeDocOutside(lib){
  if (!doc || insideDir(doc.root, lib)) return false;
  if (doc.root !== session.lesson?.root) clearLock(doc.root, DEVICE);
  doc = null; lastCheck = null;
  saveSettings({ lastPrepFolder: null });
  return true;
}

/** 보관함 위치를 바꾼다. 예전 보관함의 수업과 지금 보던 수업을 새 위치로 옮길지 묻는다
 *  (시험용 DEBUG: p.move = 'all'|'cur'|'keep'|'cancel') */
async function changeLibrary(dir, p = {}){
  const old = libraryRoot();
  if (old && samePath(old, dir)){ note('지금 쓰는 보관함과 같은 위치입니다'); return; }
  const lessons = old ? listLessons(old).filter(l => !l.broken) : [];
  // 보던 수업이 예전 보관함 밖(다른 폴더 열기로 연 수업)이어도 함께 옮길 수 있게
  const cand = doc && !insideDir(doc.root, dir) && !lessons.some(l => l.folder === doc.root)
    ? [...lessons, { folder: doc.root, title: doc.data.title }] : lessons;
  const bad = libraryProblem(dir, cand); if (bad) throw new Error(bad);
  // 고르기 전에 실제로 써 본다: 꺼진 구글 드라이브, 보기 권한만 있는 공유 드라이브 등은 고르지 못하게 (나중에 가져오기·새 수업이 실패하지 않게)
  const wp = writeProblem(dir); if (wp) throw new Error(writeProblemText(wp, dir));
  const curIn = doc && cand.some(l => l.folder === doc.root);
  let pick = 'keep';
  if (cand.length){
    const modes = ['all', ...(curIn && cand.length > 1 ? ['cur'] : []), 'keep', 'cancel'];
    const label = { all: cand.length > 1 ? `모두 옮기기 (${cand.length}개)` : '새 위치로 옮기기', cur: '보던 수업만 옮기기', keep: '옮기지 않기', cancel: '취소' };
    pick = DEBUG && modes.includes(p.move) ? p.move : modes[(await dialog.showMessageBox(prepWin, {
      type: 'question', title: '수업 보관함 위치 바꾸기',
      message: cand.length > 1 ? `수업 ${cand.length}개를 새 위치로 옮길까요?` : `'${cand[0].title}' 수업을 새 위치로 옮길까요?`,
      detail: [`예전 위치: ${shortPath(old) || '없음'}`, `새 위치: ${shortPath(dir)}`, curIn ? `지금 보던 수업: '${doc.data.title}'` : '', '',
        '옮기면 수업 폴더(자료·메모·녹화 포함)가 새 위치로 갑니다. 디스크가 다르면 복사한 뒤 예전 폴더는 휴지통으로 보냅니다.',
        '옮기지 않으면 예전 수업은 예전 위치에 그대로 남습니다. "위치 바꾸기"로 예전 위치를 다시 고르면 다시 보입니다.'].filter((l, i) => l || i === 3).join('\n'),
      buttons: modes.map(m => label[m]), defaultId: 0, cancelId: modes.length - 1,
    })).response];
    if (pick === 'cancel'){ note('보관함 위치를 그대로 두었습니다'); return; }
  }
  mkdirSync(dir, { recursive: true });
  if (pick === 'cur') return oneAtATime(() => moveLessons(cand.filter(l => l.folder === doc.root), dir, lessons.filter(l => l.folder !== doc.root).length));
  if (pick === 'all') return oneAtATime(() => moveLessons(cand, dir));
  saveSettings({ libraryRoot: dir, libraryAuto: false });
  const closed = closeDocOutside(dir);
  note(`수업 보관함: ${shortPath(dir)}` + (lessons.length ? ` · 예전 수업 ${lessons.length}개는 예전 위치(${shortPath(old)})에 그대로 있습니다` : '')
    + (closed ? ' · 보던 수업은 새 보관함 밖이라 닫았습니다' : ''));
}

async function moveLessons(lessons, dir, rest = 0){
  saveSettings({ libraryRoot: dir, libraryAuto: false });   // 먼저 바꿔 둔다: 옮기는 대로 새 목록에 보이고, 도중에 꺼져도 남은 수업은 예전 위치에 그대로
  const wasDoc = doc?.root ?? null;
  const moved = new Map(), skipped = [];
  let n = 0;
  for (const l of lessons){
    n++;
    const why = busyReason(l.folder) ?? (otherLock(l.folder, DEVICE) ? `${otherLock(l.folder, DEVICE).device}에서 열려 있음` : null);
    if (why){ skipped.push(`${l.title}: ${why}`); continue; }
    note(`수업 옮기는 중… ${n}/${lessons.length} '${l.title}'`);
    const wasRunning = releaseFromSidebar(l.folder);
    if (doc?.root === l.folder){ clearLock(l.folder, DEVICE); doc = null; }   // 옮기는 동안 이 창이 예전 위치에 저장하지 않게
    try {
      const r = await moveLesson(l.folder, dir, { trash: f => shell.trashItem(f) });
      moved.set(l.folder, r.dest);
      if (r.kept) skipped.push(`${l.title}: 새 위치로 복사했지만 예전 폴더는 휴지통에 넣지 못해 남겨 둠`);
      if (wasRunning) runLesson(r.dest);
    } catch (e){
      skipped.push(`${l.title}: ${e.message}`);
      if (wasRunning) runLesson(l.folder);
    }
  }
  if (doc) closeDocOutside(dir);                                        // 옮기지 않은 수업을 보고 있었으면 닫는다
  else if (wasDoc && moved.has(wasDoc)) openDoc(moved.get(wasDoc));    // 보던 수업을 옮겼으면 새 위치에서 다시 연다
  else if (wasDoc) saveSettings({ lastPrepFolder: null });
  note(`수업 보관함을 바꿨습니다: ${shortPath(dir)} · 수업 ${moved.size}개 옮김`
    + (skipped.length ? ` · ${skipped.length}개는 예전 위치에 남음 (${skipped.join(', ')})` : '')
    + (rest ? ` · 나머지 수업 ${rest}개는 예전 위치에 그대로 있습니다` : ''));
}
function afterEdit(msg){
  doc.save();
  refreshSessionIfSame(doc.root);
  note(msg ?? '저장했습니다');
}

const str = (v, max = 500) => typeof v === 'string' ? v.slice(0, max) : undefined;
/** 이 자료가 지금 사이드바에서 열려 있는지 (열린 창이 있으면 주소·파일을 바꾸지 않는다) */
const openInSidebar = id => !!(doc && session.lesson?.root === doc.root && session.state.get(id)?.wid);
const absPath = v => { const s = str(v, 4096); return s && path.isAbsolute(s) ? s : null; };

// ---------- 사전 점검 (core/precheck.js가 판단, 여기서는 실제 확인 방법을 넣어 준다) ----------
let lastCheck = null;   // { root, at, rows, counts, summary }
async function readThrough(abs){
  // 끝까지 한 번 읽는다: 구글 드라이브 스트리밍 폴더면 이때 이 PC로 내려받아 수업 중에 바로 열린다
  const t0 = Date.now(); let bytes = 0;
  for await (const chunk of createReadStream(abs, { highWaterMark: 1 << 20 })) bytes += chunk.length;
  return { bytes, ms: Date.now() - t0 };
}
async function runCheck(root, { quiet = false } = {}){
  const lesson = loadLesson(root);
  await session.refreshDisplays();
  let trusted = true;
  try { trusted = (await helper.call('trusted')).trusted; } catch { trusted = false; }
  let freeBytes = null;
  try { const f = statfsSync(root); freeBytes = f.bavail * f.bsize; } catch { /* 모름 */ }
  const st = session.student;
  if (!quiet) note('사전 점검 중… 링크와 파일을 확인합니다');
  const r = await precheck(lesson, {
    apps: L.APPS, browser: L.pickBrowser(), appInstalled: L.appInstalled, readThrough,
    checkLink: (url, type) => checkLink(url, type, { fetchFn: (u, o) => net.fetch(u, o) }),
    screens: { count: session.displays?.length ?? 1, student: st ? { name: st.name, width: Math.round(st.width), height: Math.round(st.height) } : null },
    trusted, freeBytes, lockedBy: otherLock(root, DEVICE)?.device ?? null, cloud: cloudOf(root), screenRec: screenAccess(),
    onProgress: quiet ? undefined : (phase, n, total) => note(`사전 점검 중… ${phase} ${n}/${total}`),
  });
  lastCheck = { root, at: Date.now(), ...r };
  if (!quiet) note(`사전 점검: ${r.summary}`);
  return r;
}

const DEBUG = DEBUG_ON;   // 시험용 원격 조작: 꾸러미 저장·열기 창 대신 경로를 받는다
let busy = false;
/** 꾸러미처럼 오래 걸리는 일은 하나씩 (두 번 눌러도 겹치지 않게) */
async function oneAtATime(fn){
  if (busy) throw new Error('앞의 작업이 끝날 때까지 기다려 주세요');
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

const PREP_ACTIONS = {
  async chooseLibrary(p){
    let dir = DEBUG ? absPath(p.path) : null;
    if (!dir){
      const r = await dialog.showOpenDialog(prepWin, { title: '수업 보관함으로 쓸 폴더 고르기', properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return;
      dir = r.filePaths[0];
    }
    await changeLibrary(dir, p);
  },
  togglePath(){ saveSettings({ prepFullPath: !readSettings().prepFullPath }); },
  /** 보관함 고르기를 열 때: 구글 드라이브에서 이미 쓰던 보관함을 찾는다 (기다리지 않음 — 찾는 대로 화면에 보냄) */
  findLibraries(){ findLibrariesNow().catch(e => logErr('findLibraries', e)); },
  async setLibrary(p){
    const dir = absPath(p.path); if (!dir) throw new Error('보관함 위치가 올바르지 않습니다');
    await changeLibrary(dir, p);
  },
  /** 수업 지우기: 목록에서만 뺄지(폴더·자료 그대로), 폴더까지 휴지통으로 보낼지 묻는다 (시험용 DEBUG: p.mode = 'hide'|'trash'|'cancel') */
  async removeLesson(p){
    const d = needDoc(), root = d.root, title = d.data.title;
    const lib = libraryRoot(), listed = inLibrary(root, lib);
    const why = busyReason(root);
    const lock = otherLock(root, DEVICE);
    const count = d.data.sections.reduce((a, s) => a + s.items.length, 0);
    const hasRec = existsSync(path.join(root, '_녹화'));
    const modes = why ? ['hide', 'cancel'] : ['hide', 'trash', 'cancel'];
    const pick = DEBUG && modes.includes(p.mode) ? p.mode : modes[(await dialog.showMessageBox(prepWin, {
      type: 'warning', title: '수업 지우기', message: `'${title}' 수업을 어떻게 지울까요?`,
      detail: [
        listed ? '목록에서만 빼기: 수업 폴더와 자료는 그대로 두고 보관함 목록에서만 숨깁니다. "다른 폴더 열기"로 그 폴더를 열면 목록에 다시 나옵니다.'
               : '이 창에서 닫기: 보관함 밖의 수업이라 목록에는 없습니다. 폴더와 자료는 그대로 둡니다.',
        why ? `폴더까지 지우기는 지금 할 수 없습니다 (${why}) · ${why === '녹화 중' ? '녹화를 끝낸' : '사이드바에서 자료 창을 닫은'} 뒤 다시 해 주세요.`
            : `폴더까지 지우기: 수업 폴더를 통째로(자료 ${count}개${hasRec ? ', 녹화 포함' : ''}) 휴지통으로 옮깁니다. 휴지통에서 되살릴 수 있습니다${IS_WIN ? '' : ' (구글 드라이브 안이면 드라이브 휴지통에도 들어갑니다)'}.`,
        lock ? `주의: ${lock.device}에서 이 수업을 열고 있습니다.` : '',
      ].filter(Boolean).join('\n\n'),
      buttons: [listed ? '목록에서만 빼기' : '이 창에서 닫기', ...(why ? [] : ['폴더까지 휴지통으로']), '취소'], defaultId: 0, cancelId: modes.length - 1,
    })).response];
    if (pick === 'cancel') return;
    if (pick === 'hide'){
      if (listed) setHidden(lib, path.basename(root), true);
      if (root !== session.lesson?.root) clearLock(root, DEVICE);
      doc = null; lastCheck = null;
      saveSettings({ lastPrepFolder: null });
      note(listed ? `'${title}' 수업을 목록에서 뺐습니다 · 폴더와 자료는 그대로 있습니다 ("다른 폴더 열기"로 열면 다시 나옵니다)` : `'${title}' 수업을 닫았습니다 · 폴더와 자료는 그대로 있습니다`);
      return;
    }
    const wasRunning = releaseFromSidebar(root);
    clearLock(root, DEVICE);
    doc = null; lastCheck = null;
    try { await shell.trashItem(root); }
    catch (e){
      if (wasRunning) runLesson(root);
      openDoc(root);
      throw new Error(`휴지통으로 옮기지 못했습니다 (${e.message}) · ${IS_WIN ? '탐색기' : 'Finder'}에서 수업 폴더를 직접 지우거나 "목록에서만 빼기"를 써 주세요`);
    }
    if (listed) setHidden(lib, path.basename(root), false);   // 휴지통에서 되살리면 목록에 바로 다시 나오게
    saveSettings({ lastPrepFolder: null });
    note(`'${title}' 수업 폴더를 휴지통으로 옮겼습니다 · 휴지통에서 되살릴 수 있습니다${wasRunning ? ' · 사이드바는 예시 수업으로 바꿨습니다' : ''}`);
  },
  // ---------- 정리와 재사용 ----------
  duplicate(p){
    const d = needDoc(); const lib = libraryRoot(); if (!lib) throw new Error('먼저 수업 보관함 위치를 정해 주세요');
    d.save();
    const dest = duplicateLesson(d.root, lib, { title: str(p.title, 120), date: str(p.date, 10) });
    openDoc(dest);
    note(`'${path.basename(dest)}' 수업을 만들었습니다 · 자료·순서·메모를 그대로 복사했고, 녹화·캡처는 빼고 복사했습니다`);
  },
  guide(){
    const d = needDoc();
    const file = path.join(d.root, '수업안내.html');
    writeFileSync(file, guideHtml(d.data));
    if (!DEBUG) shell.openPath(file);
    note('수업 폴더에 수업안내.html을 만들었습니다 · 참여자에게 나눠 주면 순서와 링크를 볼 수 있습니다 (진행 메모는 빠짐)');
  },
  resolveConflict(p){
    const d = needDoc();
    const pick = str(p.file, 200);
    resolveConflict(d.root, pick);
    d.load();
    refreshSessionIfSame(d.root);
    note(`${pick === 'lesson.json' ? '이 PC의 내용을' : `'${pick}' 내용을`} 쓰기로 했습니다 · 다른 사본은 .sidebar/backup에 남겼습니다`);
  },
  newLesson(p){
    const root = libraryRoot(); if (!root) throw new Error('먼저 수업 보관함 위치를 정해 주세요');
    const d = LessonDoc.create(root, { title: str(p.title, 120), date: str(p.date, 10) });
    openDoc(d.root);
    note(`새 수업을 만들었습니다: ${path.basename(d.root)}`);
  },
  openLesson(p){
    const dir = absPath(p.folder); if (!dir || !existsSync(path.join(dir, 'lesson.json'))) throw new Error('수업 폴더가 아닙니다 (lesson.json 없음)');
    openDoc(dir);
    // 목록에서 뺐던 수업을 다시 열면 목록에 다시 넣는다
    const lib = libraryRoot();
    if (inLibrary(dir, lib) && hiddenLessons(lib).has(path.basename(dir).normalize('NFC'))){
      setHidden(lib, path.basename(dir), false);
      note(`'${doc.data.title}' 수업을 목록에 다시 넣었습니다`);
    }
  },
  async openOther(){
    const r = await dialog.showOpenDialog(prepWin, { title: '수업 폴더 고르기 (lesson.json이 있는 폴더)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return;
    PREP_ACTIONS.openLesson({ folder: r.filePaths[0] });
  },
  info(p){ needDoc().setInfo({ title: str(p.title, 120), date: str(p.date, 10), review: str(p.review, 4000) }); afterEdit(); },
  addSection(){ needDoc().addSection(); afterEdit('구간을 넣었습니다'); },
  updateSection(p){ needDoc().updateSection(str(p.id, 60), { title: str(p.title, 40), minutes: p.minutes }); afterEdit(); },
  removeSection(p){ needDoc().removeSection(str(p.id, 60)); afterEdit('구간을 지웠습니다'); },
  async addFiles(p){
    const paths = Array.isArray(p.paths) ? p.paths.map(absPath).filter(Boolean).slice(0, 200) : [];
    if (!paths.length) throw new Error('넣을 파일이 없습니다');
    note(`파일 ${paths.length}개를 수업 폴더로 복사하는 중…`);
    const r = await needDoc().addFiles(paths, str(p.sec, 60));
    const skip = r.skipped.length ? ` · 넣지 않음 ${r.skipped.length}개 (${r.skipped.map(s => `${s.name}: ${s.reason}`).join(', ')})` : '';
    afterEdit(`${r.added.length}개 파일을 수업 폴더로 복사했습니다 (원본은 그대로)${skip}`);
  },
  async pickFiles(p){
    const r = await dialog.showOpenDialog(prepWin, { title: '넣을 자료 고르기', properties: ['openFile', 'multiSelections'] });
    if (r.canceled || !r.filePaths.length) return;
    await PREP_ACTIONS.addFiles({ paths: r.filePaths, sec: p.sec });
  },
  async snapshot(p){
    const d = needDoc(), loc = d.locate(str(p.id, 60));
    if (!loc || loc.item.type !== 'web' || !/^https?:\/\//i.test(loc.item.url ?? '')) throw new Error('웹사이트 링크만 PDF 저장본을 만들 수 있습니다');
    const after = loc.sec.items[loc.index + 1]?.id ?? null;
    note(`'${loc.item.title}' 페이지를 PDF로 저장하는 중… (최대 30초)`);
    let pdf;
    try { pdf = await snapshotPdf(loc.item.url); }
    catch (e){ throw new Error(`저장본을 만들지 못했습니다: ${e.message}`); }
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lesson-snap-'));
    try {
      const f = path.join(tmp, `${safeName(loc.item.title, 40)} (저장본).pdf`);
      writeFileSync(f, pdf);
      const r = await d.addFiles([f], loc.sec.id);
      const it = r.added[0]; if (!it) throw new Error(r.skipped[0]?.reason ?? '저장본을 넣지 못했습니다');
      d.moveItem(it.id, loc.sec.id, after);   // 원래 링크 바로 아래에
      d.updateItem(it.id, { title: `${loc.item.title} (저장본)`.slice(0, 80) });   // 파일 이름은 띄어쓰기를 줄이지만 보이는 이름은 그대로
      it.title = `${loc.item.title} (저장본)`.slice(0, 80);
      afterEdit(`'${it.title}'을(를) 링크 아래에 넣었습니다 · 인터넷이 안 될 때 이걸 띄우세요 (${fmtBytes(pdf.length)})`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  },
  addLink(p){ const it = needDoc().addLink(str(p.url, 2000), str(p.sec, 60), str(p.title, 80)); afterEdit(`'${it.title}' 링크를 넣었습니다`); },
  addMemo(p){ const it = needDoc().addMemo(str(p.sec, 60)); afterEdit(`'${it.title}'를 만들었습니다 · "편집"을 누르면 메모를 고칠 수 있습니다`); },
  updateItem(p){ needDoc().updateItem(str(p.id, 60), { title: str(p.title, 80), start: str(p.start, 20), screen: p.screen === null ? null : str(p.screen, 10) }); afterEdit(); },
  removeItem(p){ const it = needDoc().removeItem(str(p.id, 60)); afterEdit(it ? `'${it.title}'을(를) 흐름에서 뺐습니다${it.file ? ' · 파일은 .sidebar/휴지통에 있습니다' : ''}` : undefined); },
  moveItem(p){ needDoc().moveItem(str(p.id, 60), str(p.sec, 60), str(p.before, 60) ?? null); afterEdit('순서를 바꿨습니다 · 파일 이름 순번은 "정리하기"에서 맞춥니다'); },
  tidy(){
    const d = needDoc();
    const open = new Set(session.lesson?.root === d.root ? [...session.state].filter(([, st]) => st.wid).map(([id]) => id) : []);
    const r = d.tidy(open);
    afterEdit(r.renamed.length || r.skipped.length
      ? `파일 ${r.renamed.length}개 이름을 순서에 맞췄습니다${r.skipped.length ? ` · ${r.skipped.length}개는 건너뜀 (${r.skipped.map(s => `${s.title}: ${s.reason}`).join(', ')})` : ''}`
      : '이미 순서대로 정리되어 있습니다');
  },
  // ---------- 사전 점검 ----------
  async precheck(){
    const d = needDoc();
    return oneAtATime(() => runCheck(d.root));
  },
  closeCheck(){ lastCheck = null; },

  // ---------- 수업 꾸러미(.zip) ----------
  async exportBundle(p){
    const d = needDoc();
    return oneAtATime(async () => {
      // 보내기 전에 "정리하기" (사이드바에서 열린 파일은 건너뜀)
      const open = new Set(session.lesson?.root === d.root ? [...session.state].filter(([, st]) => st.wid).map(([id]) => id) : []);
      const t = d.tidy(open); d.save(); refreshSessionIfSame(d.root);
      let file = DEBUG ? absPath(p.file) : null;
      if (!file){
        const r = await dialog.showSaveDialog(prepWin, { title: '수업 꾸러미 저장', defaultPath: path.join(app.getPath('desktop'), `${path.basename(d.root)}.zip`),
          filters: [{ name: '수업 꾸러미', extensions: ['zip'] }] });
        if (r.canceled || !r.filePath) return;
        file = /\.zip$/i.test(r.filePath) ? r.filePath : `${r.filePath}.zip`;
      }
      if (path.resolve(file).startsWith(d.root + path.sep)) throw new Error('꾸러미는 수업 폴더 밖에 저장해 주세요');
      note('꾸러미를 만드는 중…');
      const r = await exportBundle(d.root, file, { appVersion: app.getVersion() });
      note(`꾸러미를 만들었습니다: ${path.basename(file)} (파일 ${r.count}개, ${fmtBytes(r.bytes)})`
        + (t.skipped.length ? ` · 열린 파일 ${t.skipped.length}개는 이름 정리를 건너뜀` : '')
        + (r.needAccess.length ? ` · 구글 문서·캔바 링크 ${r.needAccess.length}개는 받는 분 계정에 열람 권한이 있어야 열립니다` : ''));
      if (!DEBUG) shell.showItemInFolder(file);
    });
  },
  async importBundle(p){
    const lib = libraryRoot(); if (!lib) throw new Error('먼저 수업 보관함 위치를 정해 주세요');
    return oneAtATime(async () => {
      let file = DEBUG ? absPath(p.file) : null;
      if (!file){
        const r = await dialog.showOpenDialog(prepWin, { title: '가져올 수업 꾸러미(.zip) 고르기', properties: ['openFile'], filters: [{ name: '수업 꾸러미', extensions: ['zip'] }] });
        if (r.canceled || !r.filePaths[0]) return;
        file = r.filePaths[0];
      }
      note('꾸러미를 살펴보는 중…');
      const info = await inspectBundle(file);
      const existing = findExisting(info, lib);
      let mode = 'copy';
      if (existing){
        const running = session.lesson?.root === existing;
        const lock = otherLock(existing, DEVICE);
        const modes = running ? ['copy', 'cancel'] : ['copy', 'overwrite', 'cancel'];
        const pick = DEBUG && modes.includes(p.mode) ? p.mode : modes[(await dialog.showMessageBox(prepWin, {
          type: 'question', title: '같은 수업이 있습니다', message: `'${info.lesson.title}' 수업이 보관함에 이미 있습니다.`,
          detail: [
            `가져올 꾸러미: ${path.basename(file)} · 파일 ${info.plan.length}개`,
            '사본으로 가져오면 따로 고치는 새 수업이 하나 더 생깁니다.',
            running ? '지금 사이드바에서 진행 중인 수업이라 덮어쓸 수 없습니다.' : '덮어쓰면 지금 수업 폴더는 보관함의 .sidebar/덮어쓰기 전 폴더로 옮겨 둡니다.',
            lock ? `주의: ${lock.device}에서 이 수업을 열고 있습니다.` : '',
          ].filter(Boolean).join('\n'),
          buttons: running ? ['사본으로 가져오기', '취소'] : ['사본으로 가져오기', '덮어쓰기', '취소'], defaultId: 0, cancelId: modes.length - 1,
        })).response];
        if (pick === 'cancel'){ note('꾸러미 가져오기를 취소했습니다'); return; }
        mode = pick;
      }
      note(`꾸러미를 푸는 중… (${fmtBytes(info.totalBytes)})`);
      const wasOpen = mode === 'overwrite' && doc?.root === existing;
      if (wasOpen){ clearLock(existing, DEVICE); doc = null; }   // 푸는 동안 이 창이 저장하지 않게
      let r;
      try { r = await importBundle(info, lib, { mode, existing }); }
      catch (e){ if (wasOpen) openDoc(existing); throw e; }      // 못 덮어썼으면 보던 수업을 다시 연다 (수업은 그대로)
      openDoc(r.root);
      const c = await runCheck(r.root, { quiet: true });   // 가져오면 이 PC에 맞는지 바로 한 번 점검 (docs/PLAN.md 9.4)
      note(`'${info.lesson.title}' 수업을 가져왔습니다 (파일 ${r.count}개) · 사전 점검: ${c.summary}`
        + (r.backup ? ' · 예전 수업은 .sidebar/덮어쓰기 전에 있습니다' : '')
        + (r.skipped.length ? ` · ${r.skipped.length}개 뺌 (${r.skipped.map(x => `${x.name}: ${x.reason}`).join(', ')})` : '')
        + (r.damaged.length ? ` · 손상된 파일 ${r.damaged.length}개는 가져오지 못했습니다 (${r.damaged.join(', ')})` : ''));
    });
  },
  editMemo(p){
    const loc = needDoc().locate(str(p.id, 60));
    if (!loc?.item.file) return;
    // 윈도우는 .md에 연결된 프로그램이 없는 PC가 많아 메모장으로 연다
    if (IS_WIN) return L.openWithApp(L.APPS.text, doc.abs(loc.item.file));
    shell.openPath(doc.abs(loc.item.file));
  },
  // ---------- 자료 고치기 (✎ 고치기 칸) ----------
  setLink(p){
    const d = needDoc(), id = str(p.id, 60);
    if (openInSidebar(id)) throw new Error('사이드바에서 열려 있는 자료입니다 · 사이드바에서 닫은 뒤 주소를 바꿔 주세요');
    const it = d.setLink(id, str(p.url, 2000));
    afterEdit(`'${it.title}' 링크 주소를 바꿨습니다`);
  },
  async replaceFile(p){
    const d = needDoc(), id = str(p.id, 60);
    const loc = d.locate(id); if (!loc?.item.file) throw new Error('파일 자료만 다른 파일로 바꿀 수 있습니다');
    if (openInSidebar(id)) throw new Error('사이드바에서 열려 있는 자료입니다 · 사이드바에서 닫은 뒤 바꿔 주세요');
    let file = DEBUG ? absPath(p.path) : null;
    if (!file){
      const r = await dialog.showOpenDialog(prepWin, { title: `'${loc.item.title}' 대신 넣을 파일 고르기`, properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return;
      file = r.filePaths[0];
    }
    const it = await d.replaceFile(id, file);
    afterEdit(`'${it.title}'(으)로 바꿨습니다 · 새 파일을 수업 폴더로 복사했고, 옛 파일은 .sidebar/휴지통에 있습니다`);
  },
  /** 열어서 고치기: 파일은 수업 폴더의 복사본을 그 프로그램으로, 링크는 브라우저로 (구글 문서·슬라이드는 거기서 내용을 고침) */
  openItem(p){
    const loc = needDoc().locate(str(p.id, 60)); if (!loc) throw new Error('자료를 찾지 못했습니다');
    const it = loc.item;
    if (it.type === 'memo') return PREP_ACTIONS.editMemo(p);
    if (it.file){
      const f = doc.abs(it.file);
      if (!existsSync(f)) throw new Error('파일이 없습니다 (아직 동기화 중일 수 있습니다) · "다른 파일로 바꾸기"로 다시 넣을 수 있습니다');
      if (!DEBUG) shell.openPath(f);
      note(`'${it.title}'을(를) 열었습니다 · 수업 폴더에 복사된 파일을 고칩니다 (처음 넣은 원본은 바뀌지 않음) · 다 고치면 저장해 주세요`);
      return;
    }
    if (!/^https?:\/\//i.test(it.url ?? '')) throw new Error('열 수 있는 주소가 없습니다');
    if (!DEBUG) shell.openExternal(it.url);
    note(`'${it.title}'을(를) 브라우저로 열었습니다`);
  },
  writeMemo(p){
    const d = needDoc();
    d.writeMemo(str(p.id, 60), typeof p.text === 'string' ? p.text : '');
    note('메모를 저장했습니다');
  },
  reveal(){ shell.openPath(needDoc().root); },
  run(){
    const d = needDoc();
    if (runLesson(d.root)){ note(`사이드바에서 '${d.data.title}' 수업을 진행합니다`); prepWin?.hide(); }
  },
};

async function prepAct(action, payload){
  const fn = Object.hasOwn(PREP_ACTIONS, action) ? PREP_ACTIONS[action] : null;
  if (!fn) return false;
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  try { await fn(p); }
  catch (e){ note(libraryErrorText(e) ?? e.message); }
  prepPush();
  return true;
}

// ---------- 사이드바 화면에서 오는 요청 ----------
const ACTIONS = {
  activate: id => session.activate(id),
  move: id => session.move(id),
  close: id => session.close(id),
  closeTab: id => session.closeTab(id),
  toggleSel: id => session.toggleSel(id),
  split: v => session.split(v),
  relayout: v => session.relayout(v),
  applyLayout: v => session.applyLayout(v),
  saveLayout: () => {
    const t = session.tile, root = session.lesson?.root;
    if (!t || !root) return;
    const label = TILE_LAYOUTS[t.ids.length]?.find(l => l.id === t.layout)?.label ?? t.layout;
    const titles = t.ids.map(id => session.item(id)?.title ?? '').filter(Boolean);
    const round = a => a.map(v => Math.round(v * 1000) / 1000);
    const entry = { id: `lay_${randomBytes(4).toString('hex')}`, name: `${titles.join(' + ')} (${label})`.slice(0, 80), layout: t.layout, items: [...t.ids], c: round(t.c), r: round(t.r) };
    const same = l => l.layout === entry.layout && String(l.items) === String(entry.items);
    editLayouts(root, ls => [...ls.filter(l => !same(l)), entry].slice(-12));
    session.say(`이 배치를 수업에 저장했습니다: ${entry.name} · 아래 '저장한 배치'에서 한 번에 다시 놓을 수 있습니다`);
  },
  removeLayout: v => {
    const root = session.lesson?.root; if (!root) return;
    let gone = null, at = -1;
    editLayouts(root, ls => { at = ls.findIndex(l => l.id === v); gone = ls[at] ?? null; return ls.filter(l => l.id !== v); });
    if (!gone) return;
    lastRemovedLayout = { root, layout: gone, at };   // 잘못 눌렀을 때 되돌리기 (다음 안내가 오면 단추는 사라짐)
    session.say(`저장한 배치 '${gone.name ?? ''}'를 지웠습니다`, { act: 'restoreLayout', label: '되돌리기' });
  },
  restoreLayout: () => {
    const r = lastRemovedLayout; lastRemovedLayout = null;
    if (!r || r.root !== session.lesson?.root) return;
    editLayouts(r.root, ls => ls.some(l => l.id === r.layout.id) ? ls : [...ls.slice(0, Math.max(0, r.at)), r.layout, ...ls.slice(Math.max(0, r.at))]);
    session.say(`저장한 배치 '${r.layout.name ?? ''}'를 되돌렸습니다`);
  },
  untile: () => session.untile(),
  openAll: () => session.openAll(),
  next: () => session.next(),
  prev: () => session.prev(),
  presenter: v => setPresenter(v === true || v === 'true'),
  remote: v => setRemote(v === true || v === 'true'),
  remoteNew: () => setRemote(true),
  getUpdate: () => installUpdate(),
  help: () => openHelp(),
  reportBug: where => reportBug(typeof where === 'string' ? where : '사이드바'),
  dismissUpdate: () => { if (update){ update.dismissed = true; push(); } },
  updatePage: () => { const p = update?.page && isReleaseUrl(update.page) ? update.page : `https://github.com/${GH_REPO}/releases`; return shell.openExternal(p).catch(e => logErr('업데이트 페이지 열기', e)); },
  updateCheck: v => { prefs.updateCheck = v === true || v === 'true'; saveSettings({ updateCheck: prefs.updateCheck }); push(); },
  checkUpdateNow: () => runUpdateCheck({ manual: true }),
  remoteQr: v => { if (remote){ remote.showQr = v === true || v === 'true'; push(); } },
  hideOthers: () => session.hideOthers(),
  // 손쉬운 사용 설정 화면만 열어 준다 (켜는 것은 선생님이 직접)
  axSettings: () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'),
  closeAll: () => session.closeAll(),
  openTo: v => session.setOpenTo(v),
  record: () => startRecording(),
  recMic: v => { prefs.recMic = v === true || v === 'true'; saveSettings({ recMic: prefs.recMic }); push(); },
  recScreen: v => { prefs.recScreen = v === 'teacher' ? 'teacher' : 'student'; saveSettings({ recScreen: prefs.recScreen }); push(); },
  recSys: v => { prefs.recSys = v === true || v === 'true'; saveSettings({ recSys: prefs.recSys }); push(); },
  recLight: v => { prefs.recLight = v === true || v === 'true'; saveSettings({ recLight: prefs.recLight }); push(); },
  recMicId: v => { prefs.recMicId = typeof v === 'string' ? v.slice(0, 200) : ''; saveSettings({ recMicId: prefs.recMicId }); push(); },
  revealRec: v => { if (typeof v === 'string' && /_녹화[\\/]/.test(v) && existsSync(v)) shell.showItemInFolder(v); },
  freeze: () => setCover('freeze'),
  blank: () => setCover('blank'),
  preview: v => { previewOn = v === true || v === 'true'; syncPreview(); push(); },
  previewNow: () => { if (previewLive) nextPreview(0); },
  autoHide: v => setAutoHide(v === true || v === 'true'),
  opacity: v => setOpacity(v),
  aside: v => setAside(v === true || v === 'true'),
  prep: () => openPrep(),
  pointer: v => setTool('pointer', v === true || v === 'true'),
  spot: v => setTool('spot', v === true || v === 'true'),
  pen: v => setTool('pen', v === true || v === 'true'),
  zoom: where => startGrab('zoom', where),
  pin: where => startGrab('pick', where),
  closePins: () => { for (const p of [...pins]) p.close(); },
  screenSettings: () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'),
  cleanOrphans: () => cleanOrphans(),
  shareQr: id => shareQr(id),
  quit: () => app.quit(),
  shortcuts: v => { prefs.shortcuts = v === true || v === 'true'; saveSettings({ shortcuts: prefs.shortcuts }); syncShortcuts(true); push(); },
};

// ---------- 단축키 (core/shortcuts.js) ----------
// 켜 두면 어느 프로그램이 앞에 있어도 Ctrl+Alt(맥 ⌃⌥)+글자로 사이드바 기능을 부른다. 다른 프로그램이 이미 쓰는 조합은 건너뛰고 알린다
let shortcutsOn = false;
function syncShortcuts(announce = false){
  for (const s of SHORTCUTS) globalShortcut.unregister(accelerator(s));
  shortcutsOn = false;
  if (prefs.shortcuts === false){ if (announce) session.say('단축키를 껐습니다'); return; }
  const taken = [];
  for (const s of SHORTCUTS){
    const fn = s.act === 'pen' || s.act === 'pointer' || s.act === 'spot' ? () => setTool(s.act, !tools[s.act]) : () => act(s.act);
    let ok = false;
    try { ok = globalShortcut.register(accelerator(s), () => { Promise.resolve(fn()).catch(e => session.say(e.message)); }); } catch { ok = false; }
    if (!ok) taken.push(keyLabel(s));
  }
  shortcutsOn = true;
  if (taken.length) session.say(`단축키 ${taken.join(', ')}는 다른 프로그램이 쓰고 있어 건너뛰었습니다`);
  else if (announce) session.say(`단축키를 켰습니다 · ${keyLabel(SHORTCUTS[0])} 다음 자료, ${keyLabel(SHORTCUTS[1])} 이전 자료 (목록은 ⚙)`);
}

async function act(action, arg){
  const fn = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) return false;
  if (arg !== undefined && typeof arg !== 'string' && typeof arg !== 'boolean') return false;
  await fn(arg);
  return true;
}

ipcMain.handle('state', e => (e.sender === win?.webContents ? fullState() : null));   // 사이드바 화면에만 (휴대폰 열쇠가 든 주소도 담겨 있다)
ipcMain.handle('act', (e, action, arg) => {
  if (e.sender !== win?.webContents) return false;
  act(action, arg).catch(err => session.say(err.message));
  return true;
});
ipcMain.handle('prep:state', e => (e.sender === prepWin?.webContents ? prepSnapshot() : null));
ipcMain.handle('prep:act', (e, action, payload) => (e.sender === prepWin?.webContents ? prepAct(action, payload) : false));
// 고치기 칸에서 진행 메모 글을 불러온다 ({ text } 또는 { error })
ipcMain.handle('prep:memo', (e, id) => {
  if (e.sender !== prepWin?.webContents) return null;
  try { return { text: needDoc().readMemo(str(id, 60)) }; } catch (err){ return { error: err.message }; }
});
// 준비 창이 닫히는 순간 입력 중이던 글자를 놓치지 않도록, 글자 칸 고치기만 동기로 받아 바로 저장한다
const SYNC_EDITS = new Set(['info', 'updateSection', 'updateItem', 'writeMemo']);
ipcMain.on('prep:act-sync', (e, action, payload) => {
  let ok = false;
  if (e.sender === prepWin?.webContents && SYNC_EDITS.has(action) && payload && typeof payload === 'object' && !Array.isArray(payload)){
    try { PREP_ACTIONS[action](payload); ok = true; } catch (err){ prepMsg = err.message; }
  }
  e.returnValue = ok;
});

// ---------- 다른 PC·프로그램이 바꾼 내용 알아채기 (클라우드 동기화) ----------
function watchOutside(){
  if (doc?.changedOutside()){
    try { doc.load(); note('다른 곳(다른 PC 등)에서 바뀐 내용을 불러왔습니다'); refreshSessionIfSame(doc.root); }
    catch { /* 동기화 중 반쯤 쓰인 파일일 수 있어 다음에 다시 */ }
  }
  const sroot = session.lesson?.root;
  if (sroot && sroot !== doc?.root){
    const m = mtimeOf(path.join(sroot, 'lesson.json'));
    if (m && m !== sessionMtime){
      try { session.reload(loadLesson(sroot)); sessionMtime = m; session.say('다른 곳에서 바뀐 수업 내용을 불러왔습니다'); }
      catch { /* 다음에 다시 */ }
    }
  }
}

// ---------- 남은 조각 정리 (맥 설치판) ----------
// 지난번에 꺼지지 않고 남은 사이드바 도우미가 있으면 알리고, 선생님이 '정리하기'를 누르면 정상 종료를 요청한다 (강제 종료는 하지 않음)
const psText = () => new Promise(r => execFile('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,comm='], { timeout: 5000, maxBuffer: 4 << 20 }, (e, so) => r(e ? '' : String(so))));
const orphanName = () => path.basename(process.execPath);
async function checkOrphans(){
  if (process.platform !== 'darwin' || !app.isPackaged) return;
  const list = findOrphans(await psText(), orphanName(), process.pid);
  if (!list.length) return;
  const cpu = Math.round(list.reduce((a, o) => a + o.cpu, 0));
  session.say(`지난번에 꺼지지 않은 수업 사이드바 조각 ${list.length}개가 남아 있습니다${cpu >= 20 ? ` · CPU를 ${cpu}% 쓰고 있어 컴퓨터가 느려집니다` : ''}`, { act: 'cleanOrphans', label: '정리하기' });
}
async function cleanOrphans(){
  const list = findOrphans(await psText(), orphanName(), process.pid);
  for (const o of list){ try { process.kill(o.pid, 'SIGTERM'); } catch { /* 이미 끝남 */ } }
  await new Promise(r => setTimeout(r, 2500));
  const left = findOrphans(await psText(), orphanName(), process.pid);
  session.say(!list.length ? '남은 조각이 없습니다'
    : !left.length ? `남아 있던 조각 ${list.length}개를 정리했습니다`
    : `조각 ${left.length}개가 끝나지 않았습니다 · 응용 프로그램 → 유틸리티 → 활성 상태 보기에서 'LessonSidebar Helper'를 찾아 선택하고 위의 ⓧ(중단)를 눌러 주세요`);
}

function heartbeat(){
  for (const root of new Set([doc?.root, session.lesson?.root].filter(Boolean))) writeLock(root, DEVICE);
}

// 개발용 원격 조작 (SIDEBAR_DEBUG=1일 때만): 맥·윈도우 Claude가 화면을 누르지 않고 동작을 시험한다
async function startDebugServer(){
  const token = randomBytes(12).toString('hex');
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const [t, cmd] = u.pathname.split('/').filter(Boolean);
    if (t !== token){ res.writeHead(404); res.end(); return; }
    let out;
    if (cmd === 'prep'){
      if (u.searchParams.get('do') === 'open') openPrep();
      else await prepAct(u.searchParams.get('do'), JSON.parse(u.searchParams.get('p') ?? '{}'));
      out = prepSnapshot();
    } else {
      if (cmd === 'act') await act(u.searchParams.get('do'), u.searchParams.get('arg') ?? undefined).catch(e => session.say(e.message));
      out = fullState();
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const info = { url: `http://127.0.0.1:${srv.address().port}/${token}` };
  writeFileSync(path.join(app.getPath('userData'), 'debug.json'), JSON.stringify(info));
  console.log('[debug]', info.url);
}

// ---------- 시작 ----------
app.on('second-instance', () => { if (!win) return; collapsed = false; placeSidebar(); win.showInactive(); push(); });

app.whenReady().then(async () => {
  if (!firstInstance) return;
  if (await leaveDmg()) return;
  cleanupOldApps().catch(() => {});
  cleanupWinUpdate();
  if (process.platform === 'darwin') app.dock?.hide();
  const h = makeHelper();
  helper = h.helper;
  if (!helper.available()){
    dialog.showErrorBox('수업 사이드바', app.isPackaged
      ? '창 관리 도우미가 앱 안에 없습니다. 수업 사이드바를 다시 설치해 주세요.'
      : `창 관리 도우미를 찾지 못했습니다.\n${h.where}\n(${h.fix})`);
    app.quit();
    return;
  }
  // 윈도우: 문서는 Electron의 shell.openPath(ShellExecute)로 연다 — cmd를 거치지 않아 파일 이름의 특수 문자도 안전
  if (IS_WIN) L.setFileOpener(async p => { const err = await shell.openPath(p); if (err) throw new Error(err); });
  files = await startFileServer(() => session?.lesson?.root);
  session = new Session({ helper, files, ownPid: process.pid, sidebarWidth: SIDEBAR_W, physicalPixels: IS_WIN });
  session.on('change', push);
  await session.refreshDisplays();

  setupDefaultLibrary();
  const settings = readSettings();
  prefs = { opacity: OPACITY_STEPS.includes(settings.opacity) ? settings.opacity : 100, aside: ASIDE_OK && !!settings.aside, recMic: settings.recMic !== false, recSys: typeof settings.recSys === 'boolean' ? settings.recSys : IS_WIN,   // 맥은 아직 시험 중이라 기본은 끔 (docs/poc/mac.md 49)
     recMicId: typeof settings.recMicId === 'string' ? settings.recMicId : '', recScreen: settings.recScreen === 'teacher' ? 'teacher' : 'student', recLight: !!settings.recLight, updateCheck: settings.updateCheck !== false, shortcuts: settings.shortcuts !== false };
  createSidebar();
  if (!(settings.lastFolder && existsSync(settings.lastFolder) && runLesson(settings.lastFolder))) runLesson(sampleLesson());
  if (settings.lastPrepFolder && existsSync(path.join(settings.lastPrepFolder, 'lesson.json'))){
    try { openDoc(settings.lastPrepFolder); } catch { doc = null; }
  }
  if (settings.autoHide) setAutoHide(true);

  // 설치판은 권한이 없으면 macOS의 권한 요청 창을 띄운다 (켜는 것은 선생님이 직접)
  const trusted = (await helper.call('trusted', ...(app.isPackaged ? ['--prompt'] : []))).trusted;
  if (trusted) await session.relink();
  else session.say(NO_TRUST);
  session.trusted = trusted;
  watchTrust();
  helper.startWatch();
  syncShortcuts();
  // 고정한 채로 켜면 가려지는 창을 옆으로 (설정을 켰을 때만)
  if (trusted && prefs.aside && !session.autoHide){
    const n = await session.stepAside();
    if (n) session.say(`가려지던 창 ${n}개를 사이드바 오른쪽으로 옮겼습니다 · 끝내거나 자동 숨김으로 바꾸면 돌려놓습니다`);
  }
  if (trusted) syncAsideWatch();

  let t = null;
  const onDisplays = () => { clearTimeout(t); t = setTimeout(async () => { helper.restartServers(); await session.onDisplaysChanged(); placeSidebar(); for (const [id, w] of overlays){ if (!screen.getAllDisplays().some(d => d.id === id)){ w.destroy(); overlays.delete(id); } } syncTools(); syncPins(); if (cover.mode === 'freeze' && !session.dual) setCover(null); else if (cover.mode) ensureCover(coverDisplay()); syncPreview(); }, 800); };
  screen.on('display-added', onDisplays);
  screen.on('display-removed', onDisplays);
  screen.on('display-metrics-changed', onDisplays);

  recoverRecordings();
  scheduleUpdateCheck();
  setInterval(watchOutside, 3000);
  // 잠금 표시는 5분 동안 유효(lock.js FRESH_MS)라 2분마다면 충분하다. 30초마다 쓰면 구글 드라이브가 그때마다 올리느라 바빴다
  setInterval(heartbeat, 120000);
  setTimeout(checkOrphans, 8000);            // 켜면서 나오는 안내들 뒤에
  setInterval(checkOrphans, 30 * 60000);

  if (DEBUG_ON) await startDebugServer();
});

/**
 * 맥: 설치 파일(DMG) 창에서 바로 켰으면 응용 프로그램 폴더로 옮기도록 권한다.
 * DMG에서 켠 채로 설치 파일을 꺼내면 사이드바 조각이 남아 CPU를 계속 쓸 수 있다 (2026-11-22, orphans.js).
 * @returns true면 이 사이드바는 끝난다 (옮겨서 다시 켜짐 / 설치된 새 버전을 켬)
 */
async function leaveDmg(){
  if (process.platform !== 'darwin' || !app.isPackaged || !process.execPath.startsWith('/Volumes/') || app.isInApplicationsFolder()) return false;
  const installed = await new Promise(r => execFile('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `/Applications/${orphanName()}.app/Contents/Info.plist`], { timeout: 5000 }, (e, so) => r(e ? null : String(so).trim() || null)));
  const newer = installed && installed.localeCompare(app.getVersion(), undefined, { numeric: true }) > 0;
  const { response } = await dialog.showMessageBox({
    type: 'warning', title: '수업 사이드바', defaultId: 0, cancelId: 2,
    message: '설치 파일(DMG) 창에서 바로 켰습니다',
    detail: newer
      ? `응용 프로그램 폴더에 더 새 버전(${installed})이 있습니다. 그것을 켜 주세요.\n이 설치 파일은 ${app.getVersion()}입니다.`
      : `이대로 쓰다가 설치 파일을 꺼내면 사이드바 조각이 남아 컴퓨터가 느려질 수 있습니다.\n응용 프로그램 폴더로 옮겨 그곳에서 켜 주세요.${installed ? `\n(설치된 ${installed}은 휴지통으로 가고 이 ${app.getVersion()}이 들어갑니다)` : ''}`,
    buttons: newer ? ['설치된 새 버전 켜기', '이 설치 파일로 그냥 쓰기', '끝내기'] : ['응용 프로그램 폴더로 옮기기', '이번만 그대로 쓰기', '끝내기'],
  });
  if (response === 2){ app.quit(); return true; }
  if (response === 1) return false;
  if (newer){ await shell.openPath(`/Applications/${orphanName()}.app`); app.quit(); return true; }
  try { return app.moveToApplicationsFolder({ conflictHandler: type => type === 'exists' }); }   // 옮기면 그곳에서 다시 켜진다
  catch (e){ dialog.showErrorBox('수업 사이드바', `옮기지 못했습니다: ${e.message}\n설치 파일 창에서 응용 프로그램 폴더로 끌어 옮겨 주세요.`); return false; }
}

app.on('window-all-closed', () => app.quit());
let restoringOnQuit = false;
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('before-quit', e => {
  clearInterval(asideTimer);
  if (rec) finishRecording({ sync: true });   // 끝낼 때 녹화 중이면 그때까지 저장 (마지막 2초 조각은 빠질 수 있음)
  // 끝낼 때 옆으로 옮겼던 창을 먼저 돌려놓는다 (오래 걸려도 5초까지만 기다림)
  if (session?.aside?.length && !restoringOnQuit){
    e.preventDefault();
    restoringOnQuit = true;
    Promise.race([session.restoreAside(), new Promise(r => setTimeout(r, 5000))]).finally(() => app.quit());
    return;
  }
  for (const root of new Set([doc?.root, session?.lesson?.root].filter(Boolean))) clearLock(root, DEVICE);
  helper?.stop(); files?.close(); liveSrv.closeAll(); clearInterval(cursorTimer); clearInterval(thumbTimer);
});
