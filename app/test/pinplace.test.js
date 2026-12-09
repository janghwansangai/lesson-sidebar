// 캡처 핀과 듀얼 모니터 (선생님 요청 2026-12-09: 왼쪽에서 만든 핀을 오른쪽 모니터로)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampPick, nextDisplay, placeOn, offScreen } from '../src/core/pinplace.js';

// 왼쪽: 노트북 1512×982 (메뉴 막대 아래 작업 영역), 오른쪽: 외부 모니터 1920×1080
const left = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 25, width: 1512, height: 957 } };
const right = { id: 2, bounds: { x: 1512, y: 0, width: 1920, height: 1080 }, workArea: { x: 1512, y: 0, width: 1920, height: 1040 } };

test('끌어서 고른 영역: 화면 안으로 자르고, 너무 작으면 취소', () => {
  const size = { width: 1512, height: 982 };
  assert.deepEqual(clampPick({ x: 100, y: 50, width: 300, height: 200 }, size), { x: 100, y: 50, width: 300, height: 200 });
  // 오른쪽 화면 쪽으로 넘어가게 끌었다 → 이 화면 끝까지만
  assert.deepEqual(clampPick({ x: 1400, y: 50, width: 400, height: 100 }, size), { x: 1400, y: 50, width: 112, height: 100 });
  // 왼쪽 위 밖에서 시작한 것처럼 음수 → 0부터
  assert.deepEqual(clampPick({ x: -50, y: -20, width: 150, height: 120 }, size), { x: 0, y: 0, width: 100, height: 100 });
  assert.equal(clampPick({ x: 10, y: 10, width: 3, height: 300 }, size), null);
  assert.equal(clampPick({ x: 1600, y: 10, width: 100, height: 100 }, size), null);   // 통째로 화면 밖
  assert.equal(clampPick({ x: 'a', y: null }, size), null);
});

test('다음 화면: 학생 화면이 정해져 있으면 교사 화면 ↔ 학생 화면', () => {
  assert.equal(nextDisplay([left, right], 1, { studentId: 2, teacherId: 1 }).id, 2);
  assert.equal(nextDisplay([left, right], 2, { studentId: 2, teacherId: 1 }).id, 1);
  // 학생 화면이 왼쪽이어도
  assert.equal(nextDisplay([left, right], 2, { studentId: 1, teacherId: 2 }).id, 1);
  assert.equal(nextDisplay([left, right], 1, { studentId: 1, teacherId: 2 }).id, 2);
});

test('다음 화면: 학생 화면을 모르면 왼쪽부터 차례로, 화면이 하나면 없음', () => {
  const third = { id: 3, bounds: { x: -1280, y: 0, width: 1280, height: 1024 }, workArea: { x: -1280, y: 0, width: 1280, height: 1024 } };
  assert.equal(nextDisplay([left, right], 1).id, 2);
  assert.equal(nextDisplay([left, right], 2).id, 1);
  assert.equal(nextDisplay([right, left, third], 3).id, 1);   // 왼쪽 → 가운데 → 오른쪽 → 처음으로
  assert.equal(nextDisplay([right, left, third], 2).id, 3);
  assert.equal(nextDisplay([left], 1), null);
  assert.equal(nextDisplay([], 1), null);
  // 학생 화면이 있는데 교사 화면을 모르면(사이드바 창이 없음) 차례대로
  assert.equal(nextDisplay([left, right], 2, { studentId: 2 }).id, 1);
});

test('옮긴 자리: 크기는 그대로, 있던 비율 자리에, 화면 안에', () => {
  // 왼쪽 화면 오른쪽 아래 구석의 핀 → 오른쪽 화면 오른쪽 아래 구석
  const b = { x: 1512 - 300, y: 982 - 200, width: 300, height: 200 };
  const r = placeOn(b, left.workArea, right.workArea);
  assert.deepEqual(r, { x: 1512 + 1920 - 300, y: 1040 - 200, width: 300, height: 200 });
  // 가운데 → 가운데
  const c = placeOn({ x: 606, y: 403, width: 300, height: 200 }, left.workArea, right.workArea);
  assert.ok(Math.abs(c.x + c.width / 2 - (1512 + 960)) <= 2 && Math.abs(c.y + c.height / 2 - 520) <= 2, JSON.stringify(c));
  // 왼쪽 위 → 왼쪽 위 (작업 영역 시작)
  assert.deepEqual(placeOn({ x: 0, y: 25, width: 300, height: 200 }, left.workArea, right.workArea), { x: 1512, y: 0, width: 300, height: 200 });
});

test('옮긴 자리: 옮길 화면보다 크면 비율대로 줄여 화면 안에', () => {
  const big = { x: 1512, y: 0, width: 1800, height: 1000 };   // 큰 화면에서 크게 만든 핀
  const small = { x: 0, y: 25, width: 1280, height: 700 };
  const r = placeOn(big, right.workArea, small);
  assert.ok(r.width <= 1280 * 0.9 + 1 && r.height <= 700 * 0.9 + 1, JSON.stringify(r));
  assert.ok(Math.abs(r.width / r.height - 1.8) < 0.01, '가로세로 비율 그대로');
  assert.ok(r.x >= 0 && r.y >= 25 && r.x + r.width <= 1280 && r.y + r.height <= 725, JSON.stringify(r));
});

test('뺀 모니터에 있던 핀 찾기', () => {
  assert.equal(offScreen({ x: 1600, y: 100, width: 300, height: 200 }, [left, right]), false);
  assert.equal(offScreen({ x: 1600, y: 100, width: 300, height: 200 }, [left]), true);
  assert.equal(offScreen({ x: 1400, y: 100, width: 300, height: 200 }, [left]), true);   // 가운데가 화면 밖
  assert.equal(offScreen({ x: 1300, y: 100, width: 300, height: 200 }, [left]), false);
  // 주 화면으로 옮기면 가운데에
  const b = { x: 1600, y: 100, width: 300, height: 200 };
  const r = placeOn(b, b, left.workArea);
  assert.equal(offScreen(r, [left]), false);
  assert.deepEqual({ w: r.width, h: r.height }, { w: 300, h: 200 });
});
