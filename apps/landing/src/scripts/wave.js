function setupWave(wave) {
  const draw = window.drawPhosphorVoice;
  if (typeof draw !== 'function' || !('IntersectionObserver' in window)) return;

  const canvas = wave.querySelector('canvas');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false;
  let elapsed = 0;
  let lastPaint;
  let frame;

  function paint(now) {
    if (now - lastPaint >= 1000 / 22) {
      elapsed += now - lastPaint;
      lastPaint = now;
      draw(canvas, elapsed);
    }
    frame = requestAnimationFrame(paint);
  }

  function update() {
    if (!visible || document.hidden || reduced.matches) {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      if (reduced.matches) wave.removeAttribute('data-live');
      return;
    }

    if (frame !== undefined || !canvas.getContext('2d')) return;
    draw(canvas, elapsed);
    wave.setAttribute('data-live', '');
    lastPaint = performance.now();
    frame = requestAnimationFrame(paint);
  }

  document.addEventListener('visibilitychange', update);
  reduced.addEventListener('change', update);
  const observer = new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    update();
  });
  observer.observe(wave);
}

document.querySelectorAll('.wave').forEach(setupWave);
