// 업데이트 바꿔 깔기: 받기(진행·크기 확인), 맥 앱 위치, 남은 옛 앱 찾기, 갈아 끼우기 스크립트
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { download, currentMacApp, leftovers, MAC_SWAP } from '../src/core/selfupdate.js';

const fakeFetch = (chunks, { status = 200, length } = {}) => async () => new Response(new ReadableStream({
  start(c){ for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); },
}), { status, headers: length != null ? { 'content-length': String(length) } : {} });

test('받기: 파일로 쓰고 진행을 알리며, 크기가 다르면 오류', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const seen = [];
  const n = await download('https://x/a.dmg', path.join(dir, 'a.dmg'), { fetchFn: fakeFetch(['ab', 'cd', 'ef'], { length: 6 }), onProgress: p => seen.push(p) });
  assert.equal(n, 6);
  assert.equal(readFileSync(path.join(dir, 'a.dmg'), 'utf8'), 'abcdef');
  assert.deepEqual(seen, [33, 66, 100]);
  await assert.rejects(download('https://x/b', path.join(dir, 'b'), { fetchFn: fakeFetch(['abc']), expected: 10, waits: [] }), /크기가 맞지 않습니다/);
  await assert.rejects(download('https://x/c', path.join(dir, 'c'), { fetchFn: fakeFetch([], { status: 404 }), waits: [] }), /HTTP 404/);
  rmSync(dir, { recursive: true, force: true });
});

test('받기: 실패하면 잠시 기다렸다가 다시 받고, 끝내 안 되면 오류', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  let n = 0;
  const flaky = async (...a) => (++n <= 2 ? new Response('잠깐', { status: 400 }) : fakeFetch(['ok'], { length: 2 })(...a));
  const tries = [];
  assert.equal(await download('https://x/a', path.join(dir, 'a'), { fetchFn: flaky, sleep: async () => {}, onRetry: (k, e) => tries.push([k, e.message]) }), 2);
  assert.deepEqual(tries, [[1, 'HTTP 400'], [2, 'HTTP 400']]);
  await assert.rejects(download('https://x/b', path.join(dir, 'b'), { fetchFn: async () => new Response('', { status: 400 }), sleep: async () => {} }), e => e.message === 'HTTP 400' && 'detail' in e);
  rmSync(dir, { recursive: true, force: true });
});

test('받기 실패 기록: 거절한 서버와 주소를 남기되 주소의 서명(? 뒤)은 빼고', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ls-dl-'));
  const res = new Response('HTTP Error 400. The request is badly formed.', { status: 400, headers: { server: 'Microsoft-HTTPAPI/2.0', 'x-cache': 'MISS, MISS' } });
  Object.defineProperty(res, 'url', { value: 'https://release-assets.example/a.dmg?sig=SECRET&se=1' });
  await assert.rejects(download('https://x/a.dmg', path.join(dir, 'a'), { fetchFn: async () => res, waits: [] }), e =>
    e.message === 'HTTP 400' && /^https:\/\/release-assets\.example\/a\.dmg server=Microsoft-HTTPAPI\/2\.0 x-cache=MISS, MISS HTTP Error 400/.test(e.detail) && !e.detail.includes('SECRET'));
  rmSync(dir, { recursive: true, force: true });
});

test('맥 앱 폴더에 따로 넣는 파일은 이름이 모두 영문 (한글 이름은 Finder로 옮길 때 서명이 깨짐 → 예시 수업은 app.asar 안에)', () => {
  const b = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).build;
  const appDir = path.dirname(new URL('../package.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  assert.ok(b.files.includes('sample-lesson/**/*'), '예시 수업은 app.asar 안에');
  const extra = [...(b.extraResources ?? []), ...(b.mac?.extraResources ?? [])];
  assert.ok(!extra.some(e => /sample-lesson/.test(e.from ?? e)), '예시 수업을 extraResources로 넣지 않는다');
  const bad = [];
  const walk = (p, rel) => {
    if (/[^\x20-\x7e]/.test(rel)) bad.push(rel);
    let st; try { st = statSync(p); } catch { return; }   // 아직 만들지 않은 도우미(winctl)는 건너뜀
    if (st.isDirectory()) for (const n of readdirSync(p)) walk(path.join(p, n), `${rel}/${n}`);
  };
  for (const e of extra) walk(path.resolve(appDir, e.from ?? e), e.to ?? e.from ?? e);
  assert.deepEqual(bad, []);
});

test('맥 앱 위치: 응용 프로그램 폴더의 앱만 (설치 파일 창에서 켠 것은 아님)', () => {
  assert.equal(currentMacApp('/Applications/LessonSidebar.app/Contents/MacOS/LessonSidebar'), '/Applications/LessonSidebar.app');
  assert.equal(currentMacApp('/Volumes/수업 사이드바 0.3.1/LessonSidebar.app/Contents/MacOS/LessonSidebar'), null);
  assert.equal(currentMacApp('/usr/local/bin/node'), null);
});

test('남은 옛 앱: .<이름>.old-….app만', () => {
  const dest = '/Applications/LessonSidebar.app';
  assert.deepEqual(leftovers(dest, ['LessonSidebar.app', '.LessonSidebar.old-20261122.app', '.LessonSidebar.updating.app', '.Other.old-1.app', 'Safari.app']),
    ['/Applications/.LessonSidebar.old-20261122.app']);
});

test('갈아 끼우기: 사이드바가 끝나면 새 앱으로 바꾸고 옛 앱은 .old-로 남긴다', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'swap-'));
  const dest = path.join(dir, 'LessonSidebar.app'), staged = path.join(dir, '.LessonSidebar.updating.app');
  mkdirSync(dest); writeFileSync(path.join(dest, 'v'), '0.3.1');
  mkdirSync(staged); writeFileSync(path.join(staged, 'v'), '0.3.2');
  const gone = spawnSync('true').pid;   // 이미 끝난 프로세스 = 끝난 사이드바
  const r = spawnSync('/bin/bash', ['-c', MAC_SWAP, 'swap', String(gone), staged, dest, '0']);
  assert.equal(r.status, 0);
  assert.equal(readFileSync(path.join(dest, 'v'), 'utf8'), '0.3.2');
  assert.equal(existsSync(staged), false);
  const old = leftovers(dest, readdirSync(dir));
  assert.equal(old.length, 1);
  assert.equal(readFileSync(path.join(old[0], 'v'), 'utf8'), '0.3.1');
  rmSync(dir, { recursive: true, force: true });
});

test('받기: SHA-256 지문이 다르면 오류 (깨지거나 바뀐 설치 파일을 실행하지 않게)', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const good = 'bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721';   // sha256('abcdef')
  assert.equal(await download('https://x/a.exe', path.join(dir, 'a.exe'), { fetchFn: fakeFetch(['abc', 'def']), sha256: good }), 6);
  assert.equal(await download('https://x/b.exe', path.join(dir, 'b.exe'), { fetchFn: fakeFetch(['abcdef']), sha256: good.toUpperCase() }), 6);
  await assert.rejects(download('https://x/c.exe', path.join(dir, 'c.exe'), { fetchFn: fakeFetch(['abcdeX']), sha256: good, waits: [] }), /지문/);
  rmSync(dir, { recursive: true, force: true });
});

test('윈도우 설치 실행: cmd를 거치지 않고 설치 파일을 바로, 사이드바를 기다렸다 다시 켜게 실행한다', async () => {
  const { startWinInstaller, winUpdateDir } = await import('../src/core/selfupdate.js');
  const { EventEmitter } = await import('node:events');
  const calls = [];
  const fake = mode => (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const p = new EventEmitter(); p.unref = () => { p.unrefed = true; };
    setImmediate(() => mode === 'ok' ? p.emit('spawn') : p.emit('error', Object.assign(new Error('spawn EPERM'), { code: 'EPERM' })));
    return p;
  };
  const exe = 'C:\\Users\\kim\\AppData\\Local\\lesson-sidebar-updater\\lesson-sidebar-0.3.7-win-setup.exe';
  await startWinInstaller(exe, { spawnFn: fake('ok') });
  assert.equal(calls[0].cmd, exe);                                  // cmd.exe가 아니라 설치 파일을 바로 (V3가 cmd 방식을 막았다)
  assert.deepEqual(calls[0].args, ['--updated', '--force-run']);
  assert.equal(calls[0].opts.detached, true);
  await assert.rejects(startWinInstaller(exe, { spawnFn: fake('blocked') }), /EPERM/);   // 보안 프로그램이 막으면 알려 준다
  await assert.rejects(startWinInstaller('C:\\Temp\\setup.bat', { spawnFn: fake('ok') }), /쓸 수 없습니다/);
  await assert.rejects(startWinInstaller('C:\\Temp\\a"b\\setup.exe', { spawnFn: fake('ok') }), /쓸 수 없습니다/);
  assert.equal(calls.length, 2);
  assert.match(winUpdateDir('C:\\Users\\kim\\AppData\\Local', 'C:\\Temp'), /AppData.Local.lesson-sidebar-updater$/);
  assert.match(winUpdateDir(undefined, '/tmp'), /tmp.lesson-sidebar-updater$/);
});
