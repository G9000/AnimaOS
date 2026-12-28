function setupExamples(section) {
  const list = section.querySelector('.example-tabs');
  const tabs = [...list.querySelectorAll('button')];
  const panels = [...section.querySelectorAll('.preview')];
  const controls = section.querySelector('.example-controls');
  const counter = controls.querySelector('#position');
  let selected = 0;

  function activate(index, focus = false) {
    selected = (index + tabs.length) % tabs.length;
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === selected));
      tab.tabIndex = i === selected ? 0 : -1;
      panels[i].hidden = i !== selected;
    });
    const active = tabs[selected];
    counter.textContent =
      String(selected + 1).padStart(2, '0') +
      ' / ' +
      String(tabs.length).padStart(2, '0');
    if (focus) active.focus();
    if (list.scrollWidth > list.clientWidth) {
      list.scrollLeft =
        active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2;
    }
  }

  list.setAttribute('role', 'tablist');
  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    panels[i].tabIndex = 0;
    tab.addEventListener('click', () => activate(i));
  });

  const mobile = matchMedia('(max-width: 820px)');
  const orient = () => {
    list.setAttribute(
      'aria-orientation',
      mobile.matches ? 'horizontal' : 'vertical',
    );
    activate(selected);
  };
  list.addEventListener('keydown', (event) => {
    const target = {
      ArrowRight: selected + 1,
      ArrowDown: selected + 1,
      ArrowLeft: selected - 1,
      ArrowUp: selected - 1,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (
      typeof target !== 'number' ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    event.preventDefault();
    activate(target, true);
  });
  for (const step of controls.querySelectorAll('[data-step]')) {
    step.addEventListener('click', () =>
      activate(selected + Number(step.dataset.step)),
    );
  }
  const track = section.querySelector('.previews');
  let swipe;
  track.addEventListener('pointerdown', (event) => {
    if (
      event.pointerType !== 'touch' ||
      !event.isPrimary ||
      event.target.closest('button, input, label, select, textarea, summary')
    )
      return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  track.addEventListener('pointerup', (event) => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (Math.abs(dx) > Math.max(46, Math.abs(dy) * 2))
      activate(selected + (dx < 0 ? 1 : -1));
    swipe = undefined;
  });
  track.addEventListener('pointercancel', () => {
    swipe = undefined;
  });

  mobile.addEventListener('change', orient);
  list.hidden = controls.hidden = false;
  orient();
}

document.querySelectorAll('.examples').forEach(setupExamples);

for (const demo of document.querySelectorAll('.approval-demo')) {
  for (const stage of demo.querySelectorAll('[data-stage]')) {
    stage.querySelector('.decision-buttons').hidden = false;
    for (const button of stage.querySelectorAll('[data-next]')) {
      button.addEventListener('click', () => {
        const next = demo.querySelector(
          `[data-stage="${button.dataset.next}"]`,
        );
        stage.hidden = true;
        next.hidden = false;
        next.querySelector('p').focus();
      });
    }
  }
}

for (const demo of document.querySelectorAll('.file-demo')) {
  const stops = [...demo.querySelectorAll('input[type="checkbox"]')];
  const result = demo.querySelector('output');
  const names = new Intl.ListFormat('en');

  function compare() {
    const missing = stops
      .filter((stop) => !stop.checked)
      .map((stop) => stop.value);
    result.textContent = missing.length
      ? `${names.format(missing)} ${missing.length === 1 ? 'is' : 'are'} missing from route.txt.`
      : 'Every stop in trail.csv is in route.txt.';
  }

  for (const stop of stops) {
    stop.disabled = false;
    stop.addEventListener('change', compare);
  }
  demo.querySelector('button').addEventListener('click', () => {
    for (const stop of stops) stop.checked = stop.defaultChecked;
    compare();
  });
  demo.querySelector('.file-controls').hidden = false;
  compare();
}

for (const demo of document.querySelectorAll('.browser-demo')) {
  const picker = demo.querySelector('select');
  const schedules = [...demo.querySelectorAll('.sailings')];
  const result = demo.querySelector('output');

  function checkTimetable() {
    schedules.forEach((schedule, i) => {
      schedule.hidden = i !== picker.selectedIndex;
    });
    const next = schedules[picker.selectedIndex].querySelector('.next');
    result.textContent = `On ${picker.value.toLowerCase()}, the first sailing after 09:00 leaves at ${next.dateTime}.`;
  }

  picker.addEventListener('change', checkTimetable);
  demo.querySelector('.sailing-picker').hidden = false;
  checkTimetable();
}
