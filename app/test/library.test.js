// 수업 보관함: 화면에 보일 짧은 위치, 구글 드라이브 알아보기, 보관함 옮기기
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, readdirSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shortPath, maskEmail, suggestRoots, localRoots, writeProblem, writeProblemText, searchStarts, findLibraries, libraryProblem, moveLesson, listLessons } from '../src/core/library.js';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'lib-'));

test('화면에 보일 위치에는 사용자 이름·이메일이 없다', () => {
  const mac = { platform: 'darwin', home: '/Users/t' };
  assert.equal(shortPath('/Users/t/Library/CloudStorage/GoogleDrive-a@b.c/내 드라이브/수업 사이드바', mac), '구글 드라이브 › 내 드라이브 › 수업 사이드바');
  assert.equal(shortPath('/Users/t/Library/CloudStorage/OneDrive-개인/문서', mac), 'OneDrive › 문서');
  assert.equal(shortPath('/Users/t/Library/Mobile Documents/com~apple~CloudDocs/수업', mac), 'iCloud Drive › 수업');
  assert.equal(shortPath('/Users/t/Downloads/1_포트폴리오', mac), '다운로드 › 1_포트폴리오');
  assert.equal(shortPath('/Users/t/Documents/수업 사이드바', mac), '문서 › 수업 사이드바');
  assert.equal(shortPath('/Users/t/수업', mac), '홈 › 수업');
  assert.equal(shortPath('/Users/t', mac), '홈');
  assert.equal(shortPath('/Users/tt/수업', mac), 'Users › tt › 수업');   // 이름이 비슷한 다른 폴더를 홈으로 보지 않는다
  assert.equal(shortPath('/Volumes/USB/수업', mac), 'USB › 수업');
  const win = { platform: 'win32', home: 'C:\\Users\\kim' };
  assert.equal(shortPath('C:\\Users\\Kim\\Desktop\\수업', win), '바탕 화면 › 수업');
  assert.equal(shortPath('C:\\Users\\kim\\OneDrive - 학교\\문서\\수업', win), 'OneDrive › 문서 › 수업');
  assert.equal(shortPath('G:\\내 드라이브\\수업 사이드바', win), '구글 드라이브 (G:) › 내 드라이브 › 수업 사이드바');
  assert.equal(shortPath('g:\\공유 드라이브\\우리 학교', win), '구글 드라이브 (G:) › 공유 드라이브 › 우리 학교');
  assert.equal(shortPath('d:\\자료', win), 'D: › 자료');
  assert.equal(shortPath('', win), '');
});

test('이메일은 앞 두 글자만 보인다', () => {
  assert.equal(maskEmail('teacher@example.com'), 'te•••@example.com');
  assert.equal(maskEmail('ab'), 'ab•••');
});

test('맥: 구글 드라이브 계정이 하나면 이메일 없이, 여럿이면 가린 이메일로 나눈다', () => {
  const dirs = { '/Users/t/Library/CloudStorage': ['GoogleDrive-one@x.kr', 'Dropbox'] };
  const has = new Set(['/Users/t/Library/CloudStorage/GoogleDrive-one@x.kr/내 드라이브']);
  const o = { platform: 'darwin', home: '/Users/t', env: {}, exists: p => has.has(p), readdir: p => { if (!dirs[p]) throw new Error('없음'); return dirs[p]; } };
  let r = suggestRoots(o);
  assert.equal(r[0].label, '구글 드라이브');
  assert.ok(!r.some(s => s.label.includes('one@')));
  dirs['/Users/t/Library/CloudStorage'].push('GoogleDrive-two@y.kr');
  has.add('/Users/t/Library/CloudStorage/GoogleDrive-two@y.kr/My Drive');
  r = suggestRoots(o);
  assert.deepEqual(r.filter(s => s.kind === 'drive').map(s => s.label), ['구글 드라이브 (on•••@x.kr)', '구글 드라이브 (tw•••@y.kr)']);
  assert.equal(r.at(-1).kind, 'documents');
});

test('윈도우: 구글 드라이브 데스크톱이 깔려 있고, 그 드라이브 맨 위에 구글 폴더만 있어야 구글 드라이브로 붙인다', () => {
  const tops = {
    'G:\\': ['내 드라이브', '공유 드라이브', '$RECYCLE.BIN', 'desktop.ini'],
    'H:\\': ['공유 드라이브', '내 드라이브', '다른 컴퓨터', '.shortcut-targets-by-id', '$RECYCLE.BIN', '.Encrypted'],   // 2026-11-23 윈도우 선생님 PC의 실제 구글 드라이브 모양
    'D:\\': ['내 드라이브', '사진', '게임'],          // 다른 디스크에 같은 이름 폴더만 있는 경우
    'Z:\\': ['My Drive', '백업'],                      // NAS 등
  };
  const base = { platform: 'win32', home: 'C:\\Users\\kim', readdir: p => { if (!tops[p]) throw new Error('없음'); return tops[p]; } };
  const drives = o => suggestRoots({ ...base, ...o }).filter(s => s.kind === 'drive');
  const installed = { env: { LOCALAPPDATA: 'C:\\Users\\kim\\AppData\\Local' }, exists: p => p === 'C:\\Users\\kim\\AppData\\Local\\Google\\DriveFS' };
  assert.deepEqual(drives(installed).map(s => [s.label, s.path]), [['구글 드라이브 (G:)', 'G:\\내 드라이브\\수업 사이드바'], ['구글 드라이브 (H:)', 'H:\\내 드라이브\\수업 사이드바']]);
  assert.deepEqual(drives({ env: { LOCALAPPDATA: 'C:\\Users\\kim\\AppData\\Local' }, exists: () => false }), []);   // 구글 드라이브 데스크톱이 없음
  const docs = suggestRoots({ ...installed, ...base }).at(-1);
  assert.equal(docs.label, '이 PC의 문서 폴더');
  assert.equal(docs.path, 'C:\\Users\\kim\\Documents\\수업 사이드바');
});

test('윈도우: 구글 드라이브를 미러링으로 쓰면 사용자 폴더 안의 My Drive를 추천한다', () => {
  const o = { platform: 'win32', home: 'C:\\Users\\kim', readdir: () => { throw new Error('없음'); }, env: { LOCALAPPDATA: 'C:\\Users\\kim\\AppData\\Local' },
    exists: p => ['C:\\Users\\kim\\AppData\\Local\\Google\\DriveFS', 'C:\\Users\\kim\\My Drive'].includes(p) };
  assert.deepEqual(suggestRoots(o).filter(s => s.kind === 'drive').map(s => [s.label, s.path]), [['구글 드라이브', 'C:\\Users\\kim\\My Drive\\수업 사이드바']]);
  assert.deepEqual(suggestRoots({ ...o, exists: p => p === 'C:\\Users\\kim\\My Drive' }).filter(s => s.kind === 'drive'), []);   // 구글 드라이브 데스크톱이 없으면 이름만 같은 폴더
});

test('이미 쓰던 보관함은 구글 드라이브의 내 드라이브와 공유 드라이브에서 찾는다', () => {
  const win = [{ kind: 'drive', path: 'G:\\내 드라이브\\수업 사이드바' }, { kind: 'documents', path: 'C:\\Users\\kim\\Documents\\수업 사이드바' }];
  assert.deepEqual(searchStarts(win, { platform: 'win32', exists: p => p === 'G:\\공유 드라이브' }), ['G:\\내 드라이브', 'G:\\공유 드라이브']);
  const mac = [{ kind: 'drive', path: '/Users/t/Library/CloudStorage/GoogleDrive-a@b.c/내 드라이브/수업 사이드바' }];
  assert.deepEqual(searchStarts(mac, { platform: 'darwin', exists: () => false }), ['/Users/t/Library/CloudStorage/GoogleDrive-a@b.c/내 드라이브']);
  assert.deepEqual(searchStarts([{ kind: 'documents', path: '/Users/t/Documents/수업 사이드바' }], { platform: 'darwin' }), []);   // 구글 드라이브가 없으면 찾지 않는다
});

test('구글 드라이브 깊은 곳의 보관함(다른 PC가 만든 것)을 찾는다', async () => {
  const root = tmp(), my = path.join(root, '내 드라이브');
  const deep = path.join(my, '자료', '강의', '2026 보관함');
  lesson(deep, '1차 연수'); lesson(deep, '2차 연수', { 'lesson.json': '{}', '자료/안쪽/lesson.json': '{}' });   // 수업 폴더 안은 들어가지 않는다
  lesson(path.join(my, '수업 사이드바'), '예전 수업');
  lesson(my, '맨 위 수업');                                   // 내 드라이브 바로 아래 수업 → 내 드라이브가 보관함
  lesson(path.join(my, '.숨김'), '숨은 수업');                 // 숨은 폴더는 보지 않는다
  lesson(path.join(my, '1차 연수 자료', '_녹화'), '녹화 안');   // 녹화 폴더는 보지 않는다
  mkdirSync(path.join(my, '사진', '2026'), { recursive: true });
  const r = await findLibraries([my]);
  assert.equal(r.done, true);
  assert.deepEqual(r.list.map(f => [path.relative(root, f.path), f.count]),
    [[path.join('내 드라이브', '자료', '강의', '2026 보관함'), 2], ['내 드라이브', 1], [path.join('내 드라이브', '수업 사이드바'), 1]]);
  rmSync(root, { recursive: true, force: true });
});

test('드라이브가 아주 커도 정한 만큼만 찾고 멈춘다', async () => {
  const dirent = (name, dir = true) => ({ name, isDirectory: () => dir });
  let calls = 0;
  const readdir = async p => { calls++; return p.endsWith('/x3') ? [dirent('lesson.json', false)] : ['x1', 'x2', 'x3'].map(n => dirent(n)); };
  const px = { join: path.posix.join, dirname: path.posix.dirname };   // 윈도우 자동 검사에서도 같은 모양으로
  const r = await findLibraries(['/d'], { ...px, readdir, dirs: 40 });
  assert.equal(r.done, false);
  assert.ok(calls <= 40, `폴더 ${calls}개를 읽음`);
  assert.ok(r.list.length > 0);   // 멈추기 전에 찾은 것은 돌려준다
  let t = 0;
  const slow = await findLibraries(['/d'], { ...px, readdir, now: () => (t += 1000), ms: 3000 });
  assert.equal(slow.done, false);
  // 한 폴더에 하위 폴더가 아주 많아도 정한 수만큼만 쌓는다 (메모리·시간)
  let wideCalls = 0;
  const wide = async p => { wideCalls++; return p === '/w' ? Array.from({ length: 20000 }, (_, i) => dirent('f' + i)) : []; };
  const w = await findLibraries(['/w'], { ...px, readdir: wide, dirs: 100 });
  assert.equal(w.done, false);
  assert.ok(wideCalls <= 100, `폴더 ${wideCalls}개를 읽음`);
  // 목록을 받느라 오래 걸리는 폴더가 있어도 정한 시간에 멈추고, 그동안 찾은 것은 돌려준다 (찾는 대로 onFound로도 알림)
  const seen = [];
  const stuck = async p => p === '/d/x1' ? new Promise(() => {}) : readdir(p);
  const t1 = Date.now();
  const r2 = await findLibraries(['/d'], { ...px, readdir: stuck, ms: 300, depth: 2, onFound: l => seen.push(l.length) });
  assert.ok(Date.now() - t1 < 1500);
  assert.equal(r2.done, false);
  assert.ok(r2.list.length > 0 && seen.length > 0);
});

function lesson(root, name, files = { 'lesson.json': JSON.stringify({ title: name, date: '2026-11-23', sections: [] }) }){
  const dir = path.join(root, name);
  for (const [f, c] of Object.entries(files)){ mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), c); }
  return dir;
}

test('수업 폴더나 수업 폴더 안은 보관함으로 쓰지 않는다', () => {
  const lib = tmp();
  const a = lesson(lib, 'A수업');
  const lessons = listLessons(lib);
  assert.match(libraryProblem(a, lessons), /수업 폴더입니다/);
  mkdirSync(path.join(a, '하위'));
  assert.match(libraryProblem(path.join(a, '하위'), lessons), /A수업' 수업 폴더 안/);
  assert.equal(libraryProblem(path.join(lib, '새 보관함'), lessons), null);
});

test('같은 디스크면 이름만 바꿔 옮긴다', async () => {
  const from = tmp(), to = tmp();
  const src = lesson(from, '수업1', { 'lesson.json': '{"title":"수업1"}', '1_도입/자료.pdf': 'pdf' });
  let trashed = 0;
  const r = await moveLesson(src, to, { trash: async () => { trashed++; } });
  assert.equal(r.how, 'rename');
  assert.equal(trashed, 0);
  assert.ok(!existsSync(src));
  assert.equal(readFileSync(path.join(to, '수업1', '1_도입', '자료.pdf'), 'utf8'), 'pdf');
});

test('동기화 폴더 밖으로 옮길 때는 복사·확인 뒤 원래 폴더를 휴지통으로', async () => {
  const from = path.join(tmp(), 'Google Drive', '수업 사이드바'); mkdirSync(from, { recursive: true });
  const to = tmp();
  const src = lesson(from, '수업2', { 'lesson.json': '{"title":"수업2"}', '_녹화/녹화.mp4': 'x'.repeat(5000), '2_전개/활동지.hwp': 'hwp' });
  const trashed = [];
  const r = await moveLesson(src, to, { trash: async f => { trashed.push(f); rmSync(f, { recursive: true }); } });
  assert.equal(r.how, 'copy');
  assert.deepEqual(trashed, [src]);
  assert.equal(readFileSync(path.join(to, '수업2', '_녹화', '녹화.mp4'), 'utf8').length, 5000);
  assert.equal(readFileSync(path.join(to, '수업2', '2_전개', '활동지.hwp'), 'utf8'), 'hwp');
});

test('휴지통에 넣지 못하면 원래 폴더를 남기고 알려 준다', async () => {
  const from = path.join(tmp(), 'Google Drive'); mkdirSync(from);
  const to = tmp();
  const src = lesson(from, '수업3');
  const r = await moveLesson(src, to, { trash: async () => { throw new Error('휴지통 없음'); } });
  assert.equal(r.kept, true);
  assert.ok(existsSync(src) && existsSync(path.join(to, '수업3', 'lesson.json')));
});

test('새 보관함에 같은 이름이 있으면 옮기지 않는다', async () => {
  const from = tmp(), to = tmp();
  const src = lesson(from, '수업4'); lesson(to, '수업4');
  await assert.rejects(moveLesson(src, to, { trash: async () => {} }), /같은 이름/);
  assert.ok(existsSync(path.join(src, 'lesson.json')));
});

// 2026-12-08 선생님 결정: 새로 설치하면 이 PC 안의 폴더를 묻지 않고 보관함으로 (구글 드라이브가 꺼져 있거나 쓸 권한이 없으면 꾸러미 가져오기가 실패했다)
test('처음 보관함 자리: 문서 폴더 → 사용자 폴더. 문서 폴더가 OneDrive로 옮겨져 있으면 사용자 폴더', () => {
  assert.deepEqual(localRoots({ platform: 'darwin', home: '/Users/t' }).map(r => [r.kind, r.label, r.path]),
    [['documents', '이 맥의 문서 폴더', '/Users/t/Documents/수업 사이드바'], ['home', '이 맥의 홈 폴더', '/Users/t/수업 사이드바']]);
  const win = { platform: 'win32', home: 'C:\\Users\\kim' };
  assert.deepEqual(localRoots({ ...win, documents: 'D:\\문서' }).map(r => r.path), ['D:\\문서\\수업 사이드바', 'C:\\Users\\kim\\수업 사이드바']);
  for (const od of ['C:\\Users\\kim\\OneDrive\\문서', 'C:\\Users\\kim\\OneDrive - 학교\\Documents']){
    assert.deepEqual(localRoots({ ...win, documents: od }).map(r => [r.kind, r.label]), [['home', '이 PC의 사용자 폴더']], od);
  }
  // 위치 바꾸기의 '새로 만들 곳' 끝에도 같은 자리
  const sug = suggestRoots({ ...win, documents: 'C:\\Users\\kim\\OneDrive\\문서', env: {}, exists: () => false, readdir: () => { throw new Error('없음'); } });
  assert.deepEqual(sug.map(s => s.path), ['C:\\Users\\kim\\수업 사이드바']);
});

test('보관함에 쓸 수 있는지: 쓸 수 있으면 null(폴더를 미리 만들지 않음), 파일이면 missing, 쓰기 금지면 readonly', () => {
  const d = tmp();
  assert.equal(writeProblem(d), null);
  const notYet = path.join(d, '아직 없음', '수업 사이드바');
  assert.equal(writeProblem(notYet), null);
  assert.ok(!existsSync(path.join(d, '아직 없음')));                       // 고르기만 하고 취소하면 빈 폴더가 남지 않게
  assert.deepEqual(readdirSync(d), [], '확인용 파일이 남지 않는다');
  writeFileSync(path.join(d, '파일'), 'x');
  assert.equal(writeProblem(path.join(d, '파일')), 'missing');
  assert.equal(writeProblem(''), 'missing');
  if (process.platform !== 'win32' && process.getuid?.() !== 0){          // 윈도우는 chmod로 쓰기를 막지 못함, 관리자는 다 씀
    const ro = path.join(d, '읽기만');
    mkdirSync(ro); chmodSync(ro, 0o500);
    try { assert.equal(writeProblem(path.join(ro, '수업 사이드바')), 'readonly'); }
    finally { chmodSync(ro, 0o700); }
  }
});

test('보관함을 못 쓸 때의 말: 구글 드라이브면 드라이브를 켜라고, 아니면 다시 고르라고', () => {
  assert.match(writeProblemText('missing', 'G:\\내 드라이브\\수업 사이드바'.replaceAll('\\', path.sep)), /구글 드라이브가 꺼져/);
  assert.match(writeProblemText('readonly', '/x/공유 드라이브/학교/수업 사이드바'.replaceAll('/', path.sep)), /권한이 없습니다/);
  assert.match(writeProblemText('missing', path.join(os.tmpdir(), '수업 사이드바')), /USB/);
  for (const k of ['missing', 'readonly']) assert.match(writeProblemText(k, '/x'), /위치 바꾸기/);
});
