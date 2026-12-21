import { createScene } from './hero-gl.js';

function draggable(element) {
  let drag;
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag || event.target.closest('button')) return;
    element.setPointerCapture(event.pointerId);
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      velocity: 0,
    };
    element.classList.add('dragging');
  });
  element.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    drag.velocity = drag.velocity * 0.7 + (event.clientX - drag.lastX) * 0.3;
    drag.lastX = event.clientX;
    element.style.translate =
      event.clientX - drag.x + 'px ' + (event.clientY - drag.y) + 'px';
    element.style.rotate =
      Math.max(-8, Math.min(8, drag.velocity * 0.6)) + 'deg';
  });
  function reset(event) {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    element.classList.remove('dragging');
    element.style.removeProperty('translate');
    element.style.removeProperty('rotate');
  }
  element.addEventListener('pointerup', reset);
  element.addEventListener('pointercancel', reset);
  element.addEventListener('lostpointercapture', reset);
}

function setupPreview(region, toggle) {
  const messages = [...region.querySelectorAll('p')].map((line) => ({
    line,
    text: line.textContent,
    prefix: line.firstElementChild,
    pending: line.lastElementChild,
  }));
  let index = 0;
  let offset = 0;
  let paused = false;
  let active = false;
  let timer;

  function type() {
    if (offset === messages[index].text.length) {
      messages[index].line.removeAttribute('data-current');
      index = (index + 1) % messages.length;
      offset = 0;
    }
    const { line, text, prefix, pending } = messages[index];
    if (!offset) line.setAttribute('data-current', '');
    offset += 1;
    prefix.textContent = text.slice(0, offset);
    pending.textContent = text.slice(offset);
    const delay = /[.?!]/.test(text[offset - 1]) ? 170 : 34;
    timer = setTimeout(type, offset === text.length ? 3600 : delay);
  }

  function update() {
    const playing = active && !paused;
    if (playing === (timer !== undefined)) return;
    region.toggleAttribute('data-typing', playing);
    if (playing) type();
    else {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  toggle.addEventListener('click', () => {
    paused = !paused;
    toggle.toggleAttribute('data-paused', paused);
    toggle.setAttribute(
      'aria-label',
      paused ? 'Play preview' : 'Pause preview',
    );
    update();
  });

  return (visible, reduced) => {
    active = visible;
    toggle.hidden = reduced;
    if (reduced) {
      const { prefix, pending, text } = messages[index];
      prefix.textContent = text;
      pending.textContent = '';
      offset = 0;
    }
    update();
  };
}

function setupHero(hero) {
  const stage = hero.querySelector('.stage');
  const region = hero.querySelector('#pv');
  hero.querySelectorAll('.drag').forEach(draggable);
  hero.dataset.interactive = '';

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const preview = setupPreview(region, hero.querySelector('.preview-toggle'));
  const visible = new Set();
  let scene;
  let request;

  function frame(now) {
    scene.draw(now);
    request = requestAnimationFrame(frame);
  }
  function update() {
    const motion = !document.hidden && !reduced.matches;
    preview(motion && visible.has(region), reduced.matches);
    if (motion && visible.has(stage)) {
      if (scene === undefined) scene = createScene(hero);
      if (scene && request === undefined)
        request = requestAnimationFrame(frame);
    } else if (request !== undefined) {
      cancelAnimationFrame(request);
      request = undefined;
    }
    if (reduced.matches) scene?.reset();
  }

  document.addEventListener('visibilitychange', update);
  reduced.addEventListener('change', update);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) visible.add(target);
        else visible.delete(target);
      }
      update();
    });
    observer.observe(stage);
    observer.observe(region);
  } else {
    visible.add(stage);
    visible.add(region);
    update();
  }
}

document.querySelectorAll('.hero').forEach(setupHero);
