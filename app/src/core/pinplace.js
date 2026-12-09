// 캡처 핀과 듀얼 모니터: 영역 자르기, 다른 화면으로 옮길 자리 계산 (main.js에서 씀, 단위 테스트 있음).
// 선생님 요청 (2026-12-09): "왼쪽 모니터에서 핀을 만들어 오른쪽 모니터로 옮기고 싶었는데 안 된다."
// 화면(display)은 Electron 모양 { id, bounds: {x,y,width,height}, workArea: {…} }.

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * 끌어서 고른 영역을 그 화면 안으로 자른다 (화면 밖까지 끌면 겹침 창 좌표가 음수이거나 화면보다 커진다).
 * @param size 그 화면의 크기 { width, height }
 * @returns 잘린 영역, 너무 작으면 null (클릭만 한 것 → 취소)
 */
export function clampPick(rect, size, min = 8){
  const x0 = clamp(num(rect?.x), 0, size.width), y0 = clamp(num(rect?.y), 0, size.height);
  const x1 = clamp(num(rect?.x) + num(rect?.width), 0, size.width), y1 = clamp(num(rect?.y) + num(rect?.height), 0, size.height);
  const r = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  return r.width >= min && r.height >= min ? r : null;
}

/**
 * 핀을 보낼 다음 화면. 학생 화면이 정해져 있으면 교사 화면 ↔ 학생 화면, 아니면 왼쪽부터 차례로.
 * @returns 화면, 화면이 하나뿐이면 null
 */
export function nextDisplay(displays, curId, { studentId = null, teacherId = null } = {}){
  if (!Array.isArray(displays) || displays.length < 2) return null;
  const byId = id => (id == null ? null : displays.find(d => d.id === id) ?? null);
  const student = byId(studentId), teacher = byId(teacherId);
  if (student && curId !== student.id) return student;
  if (student && teacher && teacher.id !== student.id) return teacher;
  const sorted = [...displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const i = sorted.findIndex(d => d.id === curId);
  return sorted[(i + 1) % sorted.length];   // 지금 화면을 모르면(i = -1) 맨 왼쪽
}

/**
 * 옮길 화면에서의 핀 자리. 크기는 그대로(그 화면 작업 영역의 90%보다 크면 비율대로 줄임),
 * 자리는 지금 화면 안에서 있던 비율 자리 (왼쪽 위에 있었으면 그 화면에서도 왼쪽 위).
 * @param b 핀 창 { x, y, width, height }
 * @param from 지금 화면의 작업 영역, to 옮길 화면의 작업 영역
 */
export function placeOn(b, from, to){
  const k = Math.min(1, (to.width * 0.9) / b.width, (to.height * 0.9) / b.height);
  const width = Math.max(1, Math.round(b.width * k)), height = Math.max(1, Math.round(b.height * k));
  const frac = (pos, start, span, size) => (span > size ? clamp((pos - start) / (span - size), 0, 1) : 0.5);
  const fx = frac(b.x, from.x, from.width, b.width), fy = frac(b.y, from.y, from.height, b.height);
  return { x: Math.round(to.x + fx * (to.width - width)), y: Math.round(to.y + fy * (to.height - height)), width, height };
}

/** 핀 가운데가 어느 화면에도 없으면 true (그 모니터를 뺐을 때) */
export function offScreen(b, displays){
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  return !displays.some(({ bounds: d }) => cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height);
}
