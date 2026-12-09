#!/usr/bin/env node
// 웹 보관함 1단계 시험 (설계: docs/PLAN.md 9.5, 안내: docs/poc/web-library.md)
// 앱과 따로 돈다. 의존성 없음 (Node 20 이상의 fetch).
//
//   맥:     node drive/drive-poc.mjs --client=<구글에서 받은 JSON> --big=50
//   윈도우: node drive/drive-poc.mjs --client=<같은 JSON> --mode=download
//
// upload(기본): 평소 브라우저로 구글 로그인 → 드라이브에 시험 폴더를 만들고 예시 수업(app/sample-lesson)을 폴더째 올림
//               → 다시 받아 SHA-256 비교 → (--big=MB) 큰 파일 이어 올리기 → 로그인 열쇠 새로 받기
// download:     다른 PC가 올린 가장 최근 시험 수업을 찾아 받아서 비교 (맥 → 윈도우 왕복 확인)
// --trash:      끝나면 시험 폴더를 드라이브 휴지통으로 (되살릴 수 있음)
// --no-open:    브라우저를 저절로 열지 않고 주소만 보여 줌
//
// 안전: 권한은 drive.file 하나(이 시험이 만든 파일만 보임). 열쇠는 메모리에만 두고 파일에 쓰지 않는다.
//       계정 메일·열쇠·파일 ID는 화면과 기록에 남기지 않는다. 올리는 것은 예시 수업뿐이다.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync, openSync, readSync, writeSync, closeSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LESSON = path.join(HERE, '..', '..', 'app', 'sample-lesson');
const OUT = path.join(HERE, '..', 'out');
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const ROOT_NAME = '수업 사이드바 웹 보관함 시험 (지워도 됨)';
const SMALL = 5 * 1024 * 1024;                 // 이보다 크면 이어 올리기
const CHUNK = 8 * 1024 * 1024;                 // 이어 올리기 한 조각 (256KiB의 배수여야 함)
const SKIP = new Set(['.sidebar', '.DS_Store', 'Thumbs.db', 'desktop.ini', '_녹화']);   // 녹화는 기본으로 올리지 않는다 (9.5)
const MIME = { pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', hwp: 'application/x-hwp', hwpx: 'application/hwp+zip', pdf: 'application/pdf', html: 'text/html', md: 'text/markdown', json: 'application/json', txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', mp4: 'video/mp4', mp3: 'audio/mpeg' };

const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const MODE = args.mode || 'upload';
const BIG_MB = Math.max(0, Math.min(2048, Number(args.big) || 0));
const OSNAME = { darwin: '맥', win32: '윈도우' }[process.platform] || process.platform;

const say = s => console.log(s);
const fail = s => { console.error(`\n✗ ${s}`); process.exit(1); };
const b64u = buf => buf.toString('base64url');
const mb = n => (n / 1024 / 1024).toFixed(1);
const secs = ms => (ms / 1000).toFixed(1);
const mime = name => MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const esc = v => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const sleep = ms => new Promise(r => setTimeout(r, ms));

function sha256File(file){
  const h = createHash('sha256'), buf = Buffer.alloc(1 << 20), fd = openSync(file, 'r');
  try { let n; while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); }
  finally { closeSync(fd); }
  return h.digest('hex');
}

// ── 로그인 ────────────────────────────────────────────────
function readClient(){
  const file = args.client || process.env.SIDEBAR_GOOGLE_CLIENT;
  if (!file || file === true) fail('구글 클라이언트 파일이 필요합니다: --client=<내려받은 JSON 경로> (안내: docs/poc/web-library.md)');
  let j;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { fail(`클라이언트 파일을 읽지 못했습니다: ${e.code || e.message}`); }
  const c = j.installed;
  if (!c?.client_id || !c?.client_secret) fail('"데스크톱 앱" 종류의 클라이언트 JSON이 아닙니다 (installed.client_id가 없음). 안내서 7번을 다시 봐 주세요.');
  return { id: c.client_id, secret: c.client_secret };
}

function openBrowser(url){
  const [cmd, a] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]   // cmd start는 주소 안의 &를 명령 구분으로 읽어서 쓰지 않음
    : ['xdg-open', [url]];
  try { spawn(cmd, a, { stdio: 'ignore', detached: true }).unref(); } catch { /* 주소를 보여 주었으니 손으로 열면 됨 */ }
}

const LOGIN_ERR = {
  access_denied: '로그인 화면에서 "허용"을 누르지 않았거나, 학교(Workspace) 관리자가 이 앱 연결을 막았습니다.',
  admin_policy_enforced: '학교(Workspace) 관리자가 외부 앱 연결을 막았습니다. 개인 Gmail 계정으로 해 보세요.',
  org_internal: '이 연결은 만든 사람의 조직 계정만 쓸 수 있게 되어 있습니다 (대상: 내부). 안내서 4번에서 "외부"로 만들어 주세요.',
};

async function tokenCall(client, params){
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...params }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`구글이 로그인 열쇠를 주지 않았습니다 (${r.status} ${j.error || ''}${j.error_description ? ': ' + j.error_description : ''})`);
  return j;
}

async function login(client){
  const verifier = b64u(randomBytes(32));
  const challenge = b64u(createHash('sha256').update(verifier).digest());
  const state = b64u(randomBytes(16));
  const server = http.createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));   // 이 PC 안에서만, 무작위 포트
  const redirect = `http://127.0.0.1:${server.address().port}/callback`;
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
    code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent',
  });
  let code;
  try {
    code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('5분 안에 로그인이 끝나지 않았습니다')), 5 * 60 * 1000);
      server.on('request', (req, res) => {
        const u = new URL(req.url, redirect);
        if (u.pathname !== '/callback' || u.searchParams.get('state') !== state){ res.writeHead(404).end(); return; }   // 다른 요청은 무시하고 계속 기다림
        clearTimeout(timer);
        const err = u.searchParams.get('error');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`<!doctype html><meta charset="utf-8"><title>수업 사이드바</title><p style="font:16px sans-serif;margin:40px">${err ? '로그인하지 않았습니다.' : '로그인되었습니다.'} 이 창을 닫고 터미널로 돌아가세요.</p>`);
        if (err) reject(new Error(LOGIN_ERR[err] || `로그인이 끝나지 않았습니다 (${err})`));
        else resolve(u.searchParams.get('code'));
      });
      say(`\n브라우저에서 구글 로그인을 해 주세요. 창이 안 뜨면 아래 주소를 브라우저에 붙여 넣으세요.\n${url}\n`);
      if (!args['no-open']) openBrowser(url);
    });
  } finally { server.close(); }
  const t = await tokenCall(client, { code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' });
  const scopes = String(t.scope || '').split(' ');
  if (scopes.some(s => s !== SCOPE)) say(`  참고: 요청하지 않은 권한도 함께 받음 (${scopes.filter(s => s !== SCOPE).length}개)`);
  return { client, access: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + (t.expires_in || 0) * 1000, scopeOk: scopes.includes(SCOPE) };
}

async function refresh(s){
  if (!s.refresh) throw new Error('다시 로그인 열쇠(refresh token)를 받지 못했습니다');
  const t = await tokenCall(s.client, { refresh_token: s.refresh, grant_type: 'refresh_token' });
  s.access = t.access_token; s.expiresAt = Date.now() + (t.expires_in || 0) * 1000;
}

// ── 드라이브 ──────────────────────────────────────────────
async function api(s, url, init = {}, { ok308 = false } = {}){
  for (let attempt = 0; ; attempt++){
    if (Date.now() > s.expiresAt - 60_000) await refresh(s);
    let r;
    try { r = await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${s.access}` } }); }
    catch (e) { if (attempt < 3){ await sleep(1000 * 2 ** attempt); continue; } throw new Error(`인터넷 연결 실패: ${e.cause?.code || e.message}`); }
    if (r.ok || (ok308 && r.status === 308)) return r;
    if (r.status === 401 && attempt === 0){ await refresh(s); continue; }
    if ([429, 500, 502, 503, 504].includes(r.status) && attempt < 3){ await sleep(1000 * 2 ** attempt); continue; }
    const t = await r.text().catch(() => '');
    let m = t; try { m = JSON.parse(t).error?.message || t; } catch { /* 글자 그대로 */ }
    throw new Error(`드라이브 요청 실패 ${r.status}: ${String(m).slice(0, 200)}`);
  }
}

async function list(s, q, orderBy){
  const out = [];
  let pageToken;
  do {
    const u = `${API}/files?` + new URLSearchParams({ q, spaces: 'drive', pageSize: '1000', fields: 'nextPageToken,files(id,name,mimeType,size,appProperties,createdTime)', ...(orderBy ? { orderBy } : {}), ...(pageToken ? { pageToken } : {}) });
    const j = await (await api(s, u)).json();
    out.push(...j.files);
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}

async function mkFolder(s, name, parent, appProperties){
  const r = await api(s, `${API}/files?fields=id`, { method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}), ...(appProperties ? { appProperties } : {}) }) });
  return (await r.json()).id;
}

const trash = (s, id) => api(s, `${API}/files/${id}?fields=id`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) });

async function uploadSmall(s, file, name, parent, sha){
  const boundary = 'sidebar' + randomBytes(12).toString('hex');
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent], appProperties: { sha256: sha } })}\r\n--${boundary}\r\ncontent-type: ${mime(name)}\r\n\r\n`),
    readFileSync(file),
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  return (await api(s, `${UPLOAD}/files?uploadType=multipart&fields=id,size`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body })).json();
}

/** 이어 올리기. 두 번째 조각 뒤에 일부러 "어디까지 받았나"를 물어, 끊겼다가 다시 잇는 길을 한 번 지나간다. */
async function uploadBig(s, file, name, parent, sha, size){
  const init = await api(s, `${UPLOAD}/files?uploadType=resumable&fields=id,size`, { method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime(name), 'x-upload-content-length': String(size) },
    body: JSON.stringify({ name, parents: [parent], appProperties: { sha256: sha } }) });
  const session = init.headers.get('location');
  if (!session) throw new Error('이어 올리기 주소를 받지 못했습니다');
  const fd = openSync(file, 'r');
  let start = 0, chunks = 0, resumed = false;
  try {
    while (true){
      if (chunks === 2 && !resumed){
        const st = await api(s, session, { method: 'PUT', headers: { 'content-range': `bytes */${size}` } }, { ok308: true });
        if (st.status !== 308) throw new Error(`이어 올리기 상태 확인이 예상과 다름 (${st.status})`);
        const range = st.headers.get('range');
        start = range ? Number(range.split('-')[1]) + 1 : 0;
        resumed = true;
      }
      const len = Math.min(CHUNK, size - start);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, start);
      const r = await api(s, session, { method: 'PUT', headers: { 'content-range': `bytes ${start}-${start + len - 1}/${size}` }, body: buf }, { ok308: true });
      chunks++;
      if (r.status === 308){ const range = r.headers.get('range'); start = range ? Number(range.split('-')[1]) + 1 : 0; continue; }
      return { ...(await r.json()), chunks, resumed };
    }
  } finally { closeSync(fd); }
}

async function download(s, id, dest){
  const r = await api(s, `${API}/files/${id}?alt=media`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(dest));
}

async function tree(s, folderId, rel = ''){
  const out = [];
  for (const f of await list(s, `'${esc(folderId)}' in parents and trashed=false`, 'name')){
    const r = rel ? `${rel}/${f.name}` : f.name;
    if (f.mimeType === FOLDER){ out.push({ dir: true, rel: r }); out.push(...await tree(s, f.id, r)); }
    else out.push({ rel: r, id: f.id, size: Number(f.size), sha: f.appProperties?.sha256 || null });
  }
  return out;
}

// ── 이 PC 쪽 ──────────────────────────────────────────────
function walk(root){
  const out = [];
  const rec = rel => {
    for (const ent of readdirSync(path.join(root, rel), { withFileTypes: true })){
      if (SKIP.has(ent.name.normalize('NFC')) || ent.name.startsWith('~$') || ent.name.startsWith('.~lock')) continue;
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()){ out.push({ dir: true, rel: r, name: r.normalize('NFC') }); rec(r); }
      else if (ent.isFile()) out.push({ rel: r, name: r.normalize('NFC'), size: statSync(path.join(root, r)).size });
    }
  };
  rec('');
  return out;
}

/** 드라이브에서 온 이름을 이 PC 경로로. 위험하거나 이 OS에서 못 쓰는 이름은 문제로 돌려준다. */
function localPath(base, rel){
  const parts = rel.split('/');
  for (const p of parts){
    if (!p || p === '.' || p === '..' || /[\\\u0000-\u001f]/.test(p)) return { problem: `위험한 이름: ${JSON.stringify(rel)}` };
    if (process.platform === 'win32' && (/[<>:"|?*]/.test(p) || /[. ]$/.test(p))) return { problem: `윈도우에서 쓸 수 없는 이름: ${rel}` };
  }
  return { abs: path.join(base, ...parts) };
}

async function fetchAndCompare(s, files, expect){
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'sidebar-drive-poc-'));
  const res = { ok: 0, bad: [], ms: 0, bytes: 0 };
  const t0 = Date.now();
  try {
    for (const f of files.filter(f => !f.dir)){
      const lp = localPath(tmp, f.rel);
      if (lp.problem){ res.bad.push(lp.problem); continue; }
      mkdirSync(path.dirname(lp.abs), { recursive: true });
      await download(s, f.id, lp.abs);
      const got = sha256File(lp.abs);
      const want = expect ? expect.get(f.rel) : f.sha;
      if (got === want){ res.ok++; res.bytes += statSync(lp.abs).size; }
      else res.bad.push(`${f.rel}: 지문이 다름`);
      if (f.rel.endsWith('/lesson.json') || f.rel === 'lesson.json'){
        try { if (JSON.parse(readFileSync(lp.abs, 'utf8')).schema !== 1) res.bad.push('lesson.json 형식 번호가 다름'); }
        catch { res.bad.push('lesson.json을 읽지 못함'); }
      }
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); res.ms = Date.now() - t0; }
  return res;
}

// ── 실행 ──────────────────────────────────────────────────
async function findRoot(s){
  const found = await list(s, `appProperties has { key='lessonSidebar' and value='poc-root' } and mimeType='${FOLDER}' and trashed=false`, 'createdTime');
  return found[0]?.id || null;
}

async function runUpload(s, report){
  let root = await findRoot(s);
  if (!root){ root = await mkFolder(s, ROOT_NAME, null, { lessonSidebar: 'poc-root' }); say(`  드라이브에 "${ROOT_NAME}" 폴더를 만들었습니다`); }
  const local = walk(LESSON);
  const runName = `${path.basename(LESSON)} · ${OSNAME}에서 올림 ${stamp()}`;
  const run = await mkFolder(s, runName, root, { lessonSidebar: 'poc-run', from: process.platform });
  const ids = new Map([['', run]]), shas = new Map();
  let bytes = 0;
  const t0 = Date.now();
  for (const f of local){
    const parent = ids.get(f.name.includes('/') ? f.name.slice(0, f.name.lastIndexOf('/')) : '');
    const base = f.name.slice(f.name.lastIndexOf('/') + 1);
    if (f.dir){ ids.set(f.name, await mkFolder(s, base, parent)); continue; }
    const abs = path.join(LESSON, f.rel), sha = sha256File(abs);
    shas.set(f.name, sha);
    if (f.size > SMALL) await uploadBig(s, abs, base, parent, sha, f.size); else await uploadSmall(s, abs, base, parent, sha);
    bytes += f.size;
  }
  const upMs = Date.now() - t0;
  say(`  올림: 파일 ${shas.size}개 · ${mb(bytes)}MB · ${secs(upMs)}초`);
  const remote = await tree(s, run);
  const names = remote.filter(f => !f.dir).map(f => f.rel).sort();
  const sameNames = JSON.stringify(names) === JSON.stringify([...shas.keys()].sort());
  const cmp = await fetchAndCompare(s, remote, shas);
  say(`  다시 받아 비교: ${cmp.ok}/${shas.size}개 같음 · ${secs(cmp.ms)}초${sameNames ? '' : ' · ⚠️ 파일 이름 목록이 다름'}`);
  Object.assign(report, { files: shas.size, bytes, uploadMs: upMs, downloadMs: cmp.ms, verified: cmp.ok, problems: cmp.bad, sameNames });

  if (BIG_MB){
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'sidebar-drive-big-'));
    try {
      const file = path.join(tmp, `큰파일_시험_${BIG_MB}MB.bin`), size = BIG_MB * 1024 * 1024;
      const fd = openSync(file, 'w');
      try { for (let left = size; left > 0; left -= CHUNK) writeSync(fd, randomBytes(Math.min(CHUNK, left))); } finally { closeSync(fd); }
      const sha = sha256File(file);
      const t1 = Date.now();
      const up = await uploadBig(s, file, path.basename(file), run, sha, size);
      const bigUp = Date.now() - t1;
      const back = await fetchAndCompare(s, [{ rel: path.basename(file), id: up.id }], new Map([[path.basename(file), sha]]));
      await trash(s, up.id);   // 용량만 차지하는 시험 파일이라 바로 휴지통으로
      report.big = { mb: BIG_MB, uploadMBs: +(BIG_MB / (bigUp / 1000)).toFixed(1), downloadMBs: +(BIG_MB / (back.ms / 1000)).toFixed(1), chunks: up.chunks, resumed: up.resumed, ok: back.ok === 1 };
      say(`  큰 파일 ${BIG_MB}MB: 올리기 ${report.big.uploadMBs}MB/초 (조각 ${up.chunks}개, 중간에 이어 받기 확인 ${up.resumed ? '함' : '못 함'}) · 받기 ${report.big.downloadMBs}MB/초 · ${report.big.ok ? '같음' : '⚠️ 다름'}`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  return root;
}

async function runDownload(s, report){
  const root = await findRoot(s);
  if (!root) fail('드라이브에 시험 폴더가 없습니다. 먼저 다른 PC에서 --mode=upload로 올려 주세요. (같은 구글 계정·같은 클라이언트 JSON이어야 보입니다)');
  const runs = await list(s, `'${esc(root)}' in parents and mimeType='${FOLDER}' and trashed=false`, 'createdTime desc');
  const run = runs.find(r => r.appProperties?.from && r.appProperties.from !== process.platform) || runs[0];
  if (!run) fail('시험 폴더 안에 올린 수업이 없습니다.');
  say(`  받을 수업: "${run.name}"`);
  const remote = await tree(s, run.id);
  const files = remote.filter(f => !f.dir);
  const cmp = await fetchAndCompare(s, remote, null);
  const nfc = files.every(f => f.rel === f.rel.normalize('NFC'));
  say(`  받아서 비교: ${cmp.ok}/${files.length}개 같음 · ${mb(cmp.bytes)}MB · ${secs(cmp.ms)}초 · 한글 이름 NFC ${nfc ? '맞음' : '⚠️ 아님'}`);
  Object.assign(report, { from: run.appProperties?.from || '?', files: files.length, bytes: cmp.bytes, downloadMs: cmp.ms, verified: cmp.ok, problems: cmp.bad, nfc });
  return root;
}

async function main(){
  if (!['upload', 'download'].includes(MODE)) fail('--mode는 upload 또는 download 입니다');
  const client = readClient();
  say(`웹 보관함 시험 · ${OSNAME} · ${MODE === 'upload' ? '올리고 다시 받기' : '다른 PC가 올린 것 받기'}`);
  const report = { when: new Date().toISOString(), os: process.platform, node: process.version, mode: MODE };
  const s = await login(client).catch(e => fail(e.message));
  report.scopeOk = s.scopeOk;
  say(`  로그인됨 · 권한 drive.file ${s.scopeOk ? '받음' : '⚠️ 못 받음'} · 다시 로그인 열쇠 ${s.refresh ? '받음' : '⚠️ 못 받음'}`);
  try {
    const q = (await (await api(s, `${API}/about?fields=storageQuota`)).json()).storageQuota || {};
    if (q.limit) report.freeGB = +((Number(q.limit) - Number(q.usage || 0)) / 1024 ** 3).toFixed(1);
    say(`  드라이브 남은 용량: ${report.freeGB ?? '제한 없음 또는 알 수 없음'}${report.freeGB != null ? 'GB' : ''}`);
  } catch (e) { say(`  남은 용량을 읽지 못함 (${e.message})`); }

  const root = MODE === 'upload' ? await runUpload(s, report) : await runDownload(s, report);

  s.expiresAt = 0;
  try { await refresh(s); report.refreshOk = true; } catch (e) { report.refreshOk = false; report.problems.push(e.message); }
  say(`  로그인 열쇠 새로 받기: ${report.refreshOk ? '됨' : '⚠️ 안 됨'}`);
  if (args.trash){ await trash(s, root); say('  시험 폴더를 드라이브 휴지통으로 옮겼습니다 (30일 안에 되살릴 수 있음)'); }

  mkdirSync(OUT, { recursive: true });
  const out = path.join(OUT, `drive-poc-${process.platform}-${MODE}-${stamp()}.json`);
  writeFileSync(out, JSON.stringify(report, null, 2));
  const allOk = report.scopeOk && report.refreshOk && report.problems.length === 0 && report.verified === report.files && (report.big?.ok ?? true);
  say(`\n${allOk ? '✓ 모두 통과' : '✗ 문제가 있습니다'} — 결과: ${path.relative(process.cwd(), out)}`);
  for (const p of report.problems) say(`  - ${p}`);
  process.exit(allOk ? 0 : 1);
}

main().catch(e => fail(e.message));
