window.pin.onImage(src => { document.getElementById('img').src = src; });
document.getElementById('x').addEventListener('click', () => window.pin.close());
// 모니터가 둘 이상이면 ⇄ (다른 화면으로 옮기기) — 끌어서 화면을 넘기기 어려울 때도 한 번에 (선생님 요청 2026-12-09)
window.pin.onScreens(n => { document.getElementById('mv').hidden = !(n > 1); });
document.getElementById('mv').addEventListener('click', () => window.pin.move());
