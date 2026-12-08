// 수업 보관함: 수업 폴더들이 들어 있는 상위 폴더 (처음에는 이 PC의 문서 폴더 "수업 사이드바", 맥·윈도우에서 함께 쓰려면 구글 드라이브).
import { readdirSync, readFileSync, existsSync, statSync, renameSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { cp, rm, readdir as readdirP } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { otherLock } from './lock.js';
import { searchText, findConflicts } from './reuse.js';
import { cloudOf } from './precheck.js';

export const LIB_NAME = '수업 사이드바';

/** 이메일은 앞 두 글자만 (화면을 학생에게 띄워도 다 보이지 않게) */
export function maskEmail(e){
  const [id, dom] = String(e).split('@');
  return dom ? `${id.slice(0, 2)}•••@${dom}` : `${String(e).slice(0, 2)}•••`;
}

// 윈도우 구글 드라이브 데스크톱이 붙이는 드라이브(G: 등)의 맨 위에는 이 폴더들만 있다
// (.Encrypted: 구글 드라이브가 만드는 숨은 폴더 — 2026-11-23 윈도우 선생님 PC의 G:에 있어 진짜 구글 드라이브가 추천에서 빠졌다)
const DRIVEFS_TOP = /^(내 드라이브|My Drive|공유 드라이브|Shared drives|다른 컴퓨터|Other computers|\.shortcut-targets-by-id|\.Encrypted|desktop\.ini|System Volume Information)$/i;

/** 이 PC 안의 보관함 자리 (구글 드라이브·OneDrive 같은 동기화 폴더가 아닌 곳). 앞에서부터 써 본다.
 *  새로 설치하면 묻지 않고 여기에 둔다 (2026-12-08 선생님 결정: 윈도우에서 구글 드라이브를 고르니
 *  드라이브가 꺼져 있거나 쓸 권한이 없을 때 꾸러미 가져오기가 실패했다 — 맥·윈도우 모두 오류 없는 기본 폴더로).
 *  documents: 운영체제가 아는 '문서' 폴더 (윈도우는 OneDrive로 옮겨져 있을 수 있음 → 그러면 사용자 폴더) */
export function localRoots({ platform = process.platform, home = os.homedir(), documents = null } = {}){
  const P = platform === 'win32' ? path.win32 : path.posix;
  const docs = documents || P.join(home, 'Documents');
  const out = [];
  if (!cloudOf(docs + P.sep)) out.push({ kind: 'documents', label: platform === 'win32' ? '이 PC의 문서 폴더' : '이 맥의 문서 폴더', path: P.join(docs, LIB_NAME) });
  out.push({ kind: 'home', label: platform === 'win32' ? '이 PC의 사용자 폴더' : '이 맥의 홈 폴더', path: P.join(home, LIB_NAME) });
  return out;
}

/** 그 폴더에 수업을 저장할 수 있는지. 아직 없는 폴더는 있는 데까지 올라가 거기서 본다 (폴더를 미리 만들지 않음).
 *  작은 파일을 하나 썼다가 바로 지운다. 되면 null, 안 되면 'missing'(드라이브·폴더가 없음 — 구글 드라이브가 꺼짐 등) | 'readonly'(쓸 권한 없음) */
export function writeProblem(dir){
  if (!dir) return 'missing';
  let d = path.resolve(String(dir));
  for (;;){
    let st = null;
    try { st = statSync(d); } catch { /* 없음 → 위로 */ }
    if (st){ if (!st.isDirectory()) return 'missing'; break; }
    const up = path.dirname(d);
    if (up === d) return 'missing';   // 드라이브(G: 등)부터 없음
    d = up;
  }
  const f = path.join(d, `.수업 사이드바 쓰기 확인-${randomBytes(4).toString('hex')}`);
  try { writeFileSync(f, ''); }
  catch (e){ return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'missing' : 'readonly'; }
  try { rmSync(f, { force: true }); } catch { /* 지우기만 실패해도 쓸 수는 있음 */ }
  return null;
}

/** 보관함에 쓸 수 없을 때 선생님께 보일 말 */
export function writeProblemText(problem, dir){
  const drive = cloudOf(String(dir ?? '') + path.sep) === '구글 드라이브';
  if (problem === 'missing') return drive
    ? '수업 보관함 위치를 찾을 수 없습니다. 구글 드라이브가 꺼져 있거나 로그인이 풀렸을 수 있습니다 · 구글 드라이브를 켜거나 "위치 바꾸기"로 이 PC 폴더를 골라 주세요'
    : '수업 보관함 위치를 찾을 수 없습니다 (USB·네트워크 드라이브가 빠졌거나 폴더가 옮겨졌을 수 있습니다) · "위치 바꾸기"로 다시 골라 주세요';
  return drive
    ? '이 구글 드라이브 폴더에는 쓸 권한이 없습니다 (보기 권한만 있는 공유 드라이브 등) · "위치 바꾸기"로 이 PC 폴더나 쓸 수 있는 폴더를 골라 주세요'
    : '이 폴더에는 쓸 권한이 없습니다 · "위치 바꾸기"로 쓸 수 있는 폴더(이 PC의 문서 폴더 등)를 골라 주세요';
}

/** 보관함으로 쓸 만한 위치. 구글 드라이브 데스크톱이 있으면 먼저, 끝에 이 PC 안의 자리.
 *  o: 시험용으로 바꿔 넣는 값 (platform, home, env, exists, readdir, documents) */
export function suggestRoots(o = {}){
  const { platform = process.platform, home = os.homedir(), env = process.env, exists = existsSync, readdir = readdirSync, documents = null } = o;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  const cs = P.join(home, 'Library', 'CloudStorage');
  try {
    const accounts = readdir(cs).filter(d => d.startsWith('GoogleDrive-'));
    for (const d of accounts){
      for (const my of ['내 드라이브', 'My Drive']){
        const p = P.join(cs, d, my);
        if (exists(p)) out.push({ kind: 'drive', label: accounts.length > 1 ? `구글 드라이브 (${maskEmail(d.replace('GoogleDrive-', ''))})` : '구글 드라이브', path: P.join(p, LIB_NAME) });
      }
    }
  } catch { /* 구글 드라이브 없음 */ }
  if (platform === 'win32'){
    // 윈도우의 구글 드라이브 데스크톱은 드라이브 문자(보통 G:)로 붙는다.
    // 다른 디스크·NAS에 '내 드라이브' 폴더가 있어도 구글 드라이브로 붙이지 않게 두 가지를 본다:
    // ① 구글 드라이브 데스크톱이 깔려 있다 (%LOCALAPPDATA%\Google\DriveFS)  ② 그 드라이브 맨 위에 구글 드라이브 폴더만 있다
    const installed = env.LOCALAPPDATA && exists(P.join(env.LOCALAPPDATA, 'Google', 'DriveFS'));
    for (const letter of installed ? 'GHIJKLMNOPQRSTUVWXYZDEF' : ''){
      const top = `${letter}:\\`;
      let names;
      try { names = readdir(top); } catch { continue; }
      if (!names.length || !names.every(n => DRIVEFS_TOP.test(n) || n.startsWith('$'))) continue;
      for (const my of ['내 드라이브', 'My Drive']){
        if (names.includes(my)) out.push({ kind: 'drive', label: `구글 드라이브 (${letter}:)`, path: P.join(top, my, LIB_NAME) });
      }
    }
    // '미러링'으로 설정하면 드라이브 문자 대신 사용자 폴더 안의 'My Drive'·'내 드라이브'에 내려받는다
    for (const my of installed ? ['내 드라이브', 'My Drive'] : []){
      const p = P.join(home, my);
      if (exists(p)) out.push({ kind: 'drive', label: '구글 드라이브', path: P.join(p, LIB_NAME) });
    }
  }
  out.push(localRoots({ platform, home, documents })[0]);
  return out;
}

/** 이미 쓰던 보관함을 찾을 곳: 추천에 나온 구글 드라이브의 '내 드라이브'와 그 옆 '공유 드라이브' */
export function searchStarts(sug, { platform = process.platform, exists = existsSync } = {}){
  const P = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  for (const s of sug.filter(s => s.kind === 'drive')){
    const my = P.dirname(s.path);
    out.push(my);
    for (const shared of ['공유 드라이브', 'Shared drives']){
      const p = P.join(P.dirname(my), shared);
      if (exists(p)) out.push(p);
    }
  }
  return [...new Set(out)];
}

// 구글 드라이브 안에서 이미 쓰던 수업 보관함 찾기 (2026-12-05 선생님 요청: 맥에서 준비한 수업을 윈도우 사이드바에서 불러오기 —
// 맥 보관함이 '내 드라이브 › 폴더 › 폴더 › 보관함'처럼 깊이 있으면 윈도우에서 찾아 들어가기 어렵다).
// 보관함 = 수업 폴더(lesson.json이 든 폴더)가 들어 있는 폴더. 가까운 곳부터 넓게 훑고(폴더 목록만 읽음, 파일 내용은 받지 않음),
// 드라이브가 커도 오래 걸리지 않게 깊이·폴더 수·시간을 제한한다. 수업 폴더 안, 숨은 폴더(.으로 시작), 녹화·캡처 폴더는 들어가지 않는다.
// 맥 구글 드라이브는 처음 여는 폴더의 목록을 받느라 한 폴더에 10초 넘게 걸리기도 해서(2026-12-05 이 맥에서 잼),
// 8개를 동시에 읽되 느린 폴더 하나가 나머지를 막지 않게 하고, 찾는 대로 onFound로 알린다.
const SKIP_DIR = /^[.$]|^(_녹화|_캡처|node_modules|System Volume Information)$/i;
export async function findLibraries(starts, o = {}){
  const { depth = 6, dirs = 5000, ms = 8000, now = Date.now, join = path.join, dirname = path.dirname, onFound = null, at = 8,
    readdir = p => readdirP(p, { withFileTypes: true }) } = o;
  // queue는 앞에서 꺼낼 때 shift() 대신 번호(qi)로 읽는다 (폴더가 많으면 shift가 매번 배열 전체를 당겨 느림).
  // 어차피 dirs개까지만 읽으므로 그 넘게는 쌓지 않는다 (메모리)
  const t0 = now(), found = new Map(), queue = [...new Set(starts)].map(p => [p, 0]);
  let qi = 0, active = 0, done = true, stopped = false, timer;
  const list = () => [...found].map(([p, count]) => ({ path: p, count })).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  const visit = (dir, d, ents) => {
    if (stopped) return;
    if (d > 0 && ents.some(e => e.name === 'lesson.json' && !e.isDirectory())){
      const lib = dirname(dir);
      found.set(lib, (found.get(lib) ?? 0) + 1);
      try { onFound?.(list()); } catch { /* 알리기가 실패해도 찾기는 계속 */ }
      return;
    }
    if (d >= depth) return;
    for (const e of ents){
      if (!e.isDirectory() || SKIP_DIR.test(e.name)) continue;   // 바로 가기·링크(isDirectory 아님)는 따라가지 않는다 → 같은 폴더를 돌고 돌지 않음
      if (queue.length >= dirs){ done = false; break; }
      queue.push([join(dir, e.name), d + 1]);
    }
  };
  await new Promise(resolve => {
    const pump = () => {
      if (stopped) return;
      while (active < at && qi < queue.length){
        if (now() - t0 > ms){ done = false; break; }
        const [dir, d] = queue[qi++];
        active++;
        Promise.resolve().then(() => readdir(dir)).then(ents => visit(dir, d, ents)).catch(() => {}).finally(() => { active--; pump(); });
      }
      if (!active) resolve();
    };
    timer = setTimeout(() => { if (active || qi < queue.length) done = false; stopped = true; resolve(); }, ms);
    pump();
  });
  clearTimeout(timer);
  stopped = true;
  return { list: list(), done };
}

/** 화면에 보일 짧은 위치. 사용자 이름·구글 계정 이메일이 든 앞부분은 빼고 바꿔 부른다.
 *  예) /Users/<이름>/Library/CloudStorage/GoogleDrive-<이메일>/내 드라이브/수업 사이드바 → 구글 드라이브 › 내 드라이브 › 수업 사이드바 */
/** 윈도우 짧은 이름(8.3, 예: C:\Users\KIMCHU~1)을 긴 이름으로. 아직 없는 폴더면 있는 데까지만 바꾼다 */
function longName(s){
  if (process.platform !== 'win32' || !s.includes('~')) return s;
  let head = s; const rest = [];
  for (let i = 0; i < 64; i++){
    try { return path.win32.join(realpathSync.native(head), ...rest); } catch { /* 위로 */ }
    const up = path.win32.dirname(head);
    if (up === head) return s;
    rest.unshift(path.win32.basename(head)); head = up;
  }
  return s;
}

export function shortPath(p, { platform = process.platform, home = os.homedir() } = {}){
  if (!p) return '';
  const P = platform === 'win32' ? path.win32 : path.posix;
  // 윈도우 TEMP 같은 경로는 사용자 이름이 짧은 이름(예: KIMCHU~1)으로 들어 있어 홈으로 알아보지 못하고 그대로 보였다 (2026-11-23)
  const s = (platform === 'win32' ? longName(String(p)) : String(p)).normalize('NFC');
  const parts = rest => rest.split(/[\\/]+/).filter(Boolean);
  const join = a => a.join(' › ');
  const cs = s.match(/[\\/]Library[\\/]CloudStorage[\\/]([^\\/]+)(.*)$/);
  if (cs){
    const kind = cs[1].split('-')[0];
    const name = { GoogleDrive: '구글 드라이브', OneDrive: 'OneDrive', Dropbox: 'Dropbox', Box: 'Box' }[kind] ?? kind;
    return join([name, ...parts(cs[2])]);
  }
  const icloud = s.match(/[\\/]Library[\\/]Mobile Documents[\\/]com~apple~CloudDocs(.*)$/);
  if (icloud) return join(['iCloud Drive', ...parts(icloud[1])]);
  const h = String(home).normalize('NFC');
  const same = platform === 'win32' ? (a, b) => a.toLowerCase() === b.toLowerCase() : (a, b) => a === b;
  if (h && (same(s, h) || same(s.slice(0, h.length + 1), h + P.sep))){
    const [first, ...more] = parts(s.slice(h.length));
    if (!first) return '홈';
    const NAMES = { Desktop: platform === 'win32' ? '바탕 화면' : '데스크탑', Documents: '문서', Downloads: '다운로드' };
    if (/^OneDrive( - .+)?$/i.test(first)) return join(['OneDrive', ...more]);
    return join(NAMES[first] ? [NAMES[first], ...more] : ['홈', first, ...more]);
  }
  if (platform === 'win32'){
    const m = s.match(/^([a-z]:)(.*)$/i);
    if (m){
      // 윈도우 구글 드라이브(G: 등)는 맨 위가 '내 드라이브'·'공유 드라이브'다 → "구글 드라이브 (G:) › 내 드라이브 › …"
      const [first, ...more] = parts(m[2]);
      if (first && /^(내 드라이브|My Drive|공유 드라이브|Shared drives|다른 컴퓨터|Other computers)$/i.test(first)) return join([`구글 드라이브 (${m[1].toUpperCase()})`, first, ...more]);
      return join([m[1].toUpperCase(), ...parts(m[2])]);
    }
  }
  const vol = s.match(/^\/Volumes\/(.*)$/);
  return join(parts(vol ? vol[1] : s));
}

// "목록에서만 빼기"로 숨긴 수업 폴더 이름 (보관함/.sidebar/hidden.json). 폴더와 자료는 그대로 있다.
// 보관함 안에 두어 구글 드라이브로 함께 쓰는 다른 PC에서도 똑같이 숨겨진다.
const hiddenFile = root => path.join(root, '.sidebar', 'hidden.json');
export function hiddenLessons(root){
  try {
    const d = JSON.parse(readFileSync(hiddenFile(root), 'utf8'));
    return new Set((Array.isArray(d?.names) ? d.names : []).filter(n => typeof n === 'string').map(n => n.normalize('NFC')));
  } catch { return new Set(); }
}
export function setHidden(root, name, hidden){
  const s = hiddenLessons(root), n = String(name).normalize('NFC');
  if (hidden === s.has(n)) return;
  if (hidden) s.add(n); else s.delete(n);
  mkdirSync(path.dirname(hiddenFile(root)), { recursive: true });
  writeFileSync(hiddenFile(root), JSON.stringify({ names: [...s] }, null, 2));
}
/** 이 수업 폴더가 보관함 바로 아래에 있는지 (보관함 목록에 나오는 수업인지) */
export const inLibrary = (folder, root) => !!root && path.resolve(path.dirname(folder)).normalize('NFC') === path.resolve(root).normalize('NFC');

/** 보관함 안의 수업 목록 (lesson.json이 있는 폴더). 최근 날짜 순. 목록에서 뺀(숨긴) 수업은 all일 때만. */
export function listLessons(root, { all = false } = {}){
  if (!root || !existsSync(root)) return [];
  const out = [];
  let names = [];
  try { names = readdirSync(root); } catch { return []; }
  const hidden = all ? new Set() : hiddenLessons(root);
  for (const name of names){
    if (name.startsWith('.') || hidden.has(name.normalize('NFC'))) continue;
    const dir = path.join(root, name);
    const f = path.join(dir, 'lesson.json');
    try {
      if (!statSync(dir).isDirectory() || !existsSync(f)) continue;
      const d = JSON.parse(readFileSync(f, 'utf8'));
      const count = (d.sections ?? []).reduce((a, s) => a + (s.items?.length ?? 0), 0);
      const lock = otherLock(dir);
      out.push({ folder: dir, name: name.normalize('NFC'), title: String(d.title ?? name).normalize('NFC'), date: String(d.date ?? ''),
        count, updatedAt: d.updatedAt ?? null, device: d.device ?? null, lockedBy: lock?.device ?? null,
        search: searchText(d), conflicts: Math.max(0, findConflicts(dir).length - 1) });
    } catch {
      out.push({ folder: dir, name: name.normalize('NFC'), title: name.normalize('NFC'), date: '', count: 0, broken: true });
    }
  }
  return out.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name));
}

const isInside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };

/** 고른 폴더를 보관함으로 써도 되는지. 안 되면 까닭을 돌려준다 */
export function libraryProblem(dir, lessons = []){
  if (existsSync(path.join(dir, 'lesson.json'))) return '고른 폴더는 수업 폴더입니다 · 수업들이 모일 상위 폴더를 골라 주세요';
  const inLesson = lessons.find(l => isInside(dir, l.folder));
  if (inLesson) return `'${inLesson.title}' 수업 폴더 안은 보관함으로 쓸 수 없습니다`;
  return null;
}

/** 파일 개수와 크기 합 (복사가 제대로 됐는지 견줄 때) */
function tally(dir){
  let files = 0, bytes = 0;
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })){
    if (!e.isFile()) continue;
    files++;
    try { bytes += statSync(path.join(e.parentPath ?? e.path, e.name)).size; } catch { /* 사라진 파일 */ }
  }
  return { files, bytes };
}

/** 수업 폴더 하나를 다른 보관함으로 옮긴다.
 *  같은 디스크·같은 동기화 폴더 안이면 이름만 바꾸고(바로 끝남), 아니면 복사 → 파일 수·크기 확인 → 원래 폴더는 trash(휴지통)로.
 *  구글 드라이브 ↔ 이 PC처럼 밖으로 나갈 때 이름 바꾸기를 쓰면 아직 내려받지 않은 파일이 빈 껍데기로 옮겨질 수 있어 복사한다.
 *  @returns {{ dest, how: 'rename'|'copy', kept?: boolean }} kept: 복사는 됐지만 원래 폴더를 휴지통에 넣지 못함 */
export async function moveLesson(src, destRoot, { trash }){
  const dest = path.join(destRoot, path.basename(src));
  if (existsSync(dest)) throw new Error('새 보관함에 같은 이름의 폴더가 이미 있습니다');
  const sameDisk = (() => { try { return statSync(src).dev === statSync(destRoot).dev; } catch { return false; } })();
  if (sameDisk && cloudOf(path.join(src, 'x')) === cloudOf(path.join(destRoot, 'x'))){
    try { renameSync(src, dest); return { dest, how: 'rename' }; }
    catch (e){ if (e.code !== 'EXDEV') throw e; }
  }
  await cp(src, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
  const a = tally(src), b = tally(dest);
  if (a.files !== b.files || a.bytes !== b.bytes){
    await rm(dest, { recursive: true, force: true });
    throw new Error(`복사한 내용이 원본과 다릅니다 (파일 ${a.files}개 중 ${b.files}개)`);
  }
  try { await trash(src); return { dest, how: 'copy' }; }
  catch { return { dest, how: 'copy', kept: true }; }
}
