// 화면(renderer) 파일 점검: 코드 없이 파일만 읽어 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../src/renderer/', import.meta.url));   // .pathname은 윈도우에서 /D:/… 가 되어 못 찾음

test('모든 화면 CSS가 hidden 표시를 지킨다 (display 지정에 밀려 판서 막대가 남던 오류, 2026-12-08)', () => {
  // 판서 펜에서 포인터 강조로 바꾸면 겹침 창은 그대로 보이고 막대에 hidden만 붙는데,
  // .penbar{display:flex}가 이겨서 막대가 남고 (포인터 강조는 마우스를 받지 않아) 눌리지도 않았다
  for (const f of readdirSync(DIR).filter(f => f.endsWith('.css'))){
    const css = readFileSync(path.join(DIR, f), 'utf8').replace(/\s+/g, '');
    assert.ok(css.includes('[hidden]{display:none!important}'), `${f}에 [hidden]{display:none!important}가 없습니다`);
  }
});

test('화면 HTML은 style 속성 대신 CSS를 쓴다 (화면 보안 규칙이 style 속성을 막음)', () => {
  for (const f of readdirSync(DIR).filter(f => f.endsWith('.html'))){
    const html = readFileSync(path.join(DIR, f), 'utf8');
    if (!/style-src 'self'/.test(html)) continue;
    assert.ok(!/\sstyle="/.test(html), `${f}에 style="…" 속성이 있습니다 (CSP에 막혀 적용되지 않음)`);
  }
});
