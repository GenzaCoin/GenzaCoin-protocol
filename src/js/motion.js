/* Depth and movement only. No data, no copy. One animation-frame loop drives everything continuous. */
(function () {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
  const root = document.documentElement;
  const $$ = (s) => [...document.querySelectorAll(s)];
  if (!('IntersectionObserver' in window)) return;

  /* Sections outside the viewport get their CSS animations paused. */
  const pauser = new IntersectionObserver((list) => list.forEach((e) => e.target.classList.toggle('off', !e.isIntersecting)));
  $$('.hero, .ticker, .bands, main section, .footer').forEach((n) => pauser.observe(n));

  if (still.matches) return;

  /* ---------- the loop: a task stays while it returns true ---------- */
  const tasks = new Set();
  let frameId = 0;
  function loop(now) {
    for (const task of tasks) if (still.matches || !task(now)) tasks.delete(task);
    frameId = tasks.size ? requestAnimationFrame(loop) : 0;
  }
  function run(task) {
    tasks.add(task);
    if (!frameId) frameId = requestAnimationFrame(loop);
  }

  /* ---------- word-by-word titles ---------- */
  function split(title) {
    let i = 0;
    const walk = (node) => [...node.childNodes].forEach((child) => {
      if (child.nodeType === 1) { if (child.tagName !== 'BR') walk(child); return; }
      if (child.nodeType !== 3) return;
      const parts = child.textContent.split(/(\s+)/).map((part) => {
        if (!part.trim()) return document.createTextNode(part);
        const word = document.createElement('span');
        word.className = 'word';
        word.style.setProperty('--i', i++);
        word.textContent = part;
        return word;
      });
      child.replaceWith(...parts);
    });
    walk(title);
    title.classList.add('is-split');
  }
  const titles = new IntersectionObserver((list) => list.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in');
    titles.unobserve(e.target);
  }), { rootMargin: '0px 0px -10% 0px' });
  $$('h1, h2').forEach((title) => { split(title); if (title.tagName === 'H2') titles.observe(title); });

  /* Any input ends the intro at once. */
  const endIntro = () => root.classList.remove('intro');
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((type) => addEventListener(type, endIntro, { once: true, passive: true }));

  /* ---------- constellation behind the hero ---------- */
  const canvas = document.getElementById('field');
  const ctx = canvas.getContext('2d');
  const hero = document.getElementById('hero');
  const pointer = { x: -1e4, y: -1e4 };
  let dots = [];
  let width = 0;
  let height = 0;
  let heroSeen = true;
  let ink = '';
  const budget = () => (innerWidth < 640 ? 28 : innerWidth < 1024 ? 46 : 80);
  function size() {
    const ratio = Math.min(devicePixelRatio || 1, 1.5);
    width = hero.clientWidth;
    height = hero.clientHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ink = getComputedStyle(root).getPropertyValue('--ice').trim();
    dots = Array.from({ length: budget() }, () => ({
      x: Math.random() * width, y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.22, vy: (Math.random() - 0.5) * 0.22,
      r: 0.8 + Math.random() * 1.8,
    }));
  }
  let last = 0;
  function sky(now) {
    if (!heroSeen || document.hidden) return false;
    const step = Math.min(3, (now - last) / 16.7 || 1);
    last = now;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i];
      const dx = pointer.x - d.x;
      const dy = pointer.y - d.y;
      const near = Math.hypot(dx, dy);
      if (near < 170 && near > 24) { d.x += (dx / near) * 0.45 * step; d.y += (dy / near) * 0.45 * step; }
      d.x = (d.x + d.vx * step + width) % width;
      d.y = (d.y + d.vy * step + height) % height;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, 6.2832);
      ctx.fill();
      for (let j = i + 1; j < dots.length; j++) {
        const gap = Math.hypot(d.x - dots[j].x, d.y - dots[j].y);
        if (gap > 118) continue;
        ctx.globalAlpha = 0.28 * (1 - gap / 118);
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(dots[j].x, dots[j].y);
        ctx.stroke();
      }
    }
    return true;
  }
  const wake = () => { if (heroSeen && !document.hidden) run(sky); };
  new IntersectionObserver(([e]) => { heroSeen = e.isIntersecting; wake(); }).observe(hero);
  document.addEventListener('visibilitychange', wake);
  let lastWidth = 0;
  new ResizeObserver(() => {
    if (hero.clientWidth === lastWidth && Math.abs(hero.clientHeight - height) < 60) return;
    lastWidth = hero.clientWidth;
    size();
    wake();
  }).observe(hero);

  /* ---------- pointer effects: desktop only ---------- */
  /* A damped follower: eases toward its goal, then leaves the loop. */
  function follower(apply) {
    const at = [0, 0];
    const goal = [0, 0];
    const task = () => {
      let moving = false;
      for (let k = 0; k < 2; k++) {
        at[k] += (goal[k] - at[k]) * 0.16;
        if (Math.abs(goal[k] - at[k]) > 0.05) moving = true;
        else at[k] = goal[k];
      }
      apply(at[0], at[1]);
      return moving;
    };
    return (x, y) => { goal[0] = x; goal[1] = y; run(task); };
  }
  if (fine.matches) {
    const glow = document.querySelector('.cursor-glow');
    const moveGlow = follower((x, y) => { glow.style.transform = `translate3d(${x}px, ${y}px, 0)`; });
    addEventListener('pointermove', (e) => {
      glow.classList.add('on');
      moveGlow(e.clientX, e.clientY);
      const box = hero.getBoundingClientRect();
      pointer.x = e.clientX - box.left;
      pointer.y = e.clientY - box.top;
    }, { passive: true });
    document.addEventListener('pointerleave', () => { glow.classList.remove('on'); pointer.x = pointer.y = -1e4; });

    const hover = (node, apply, goalFor) => {
      const move = follower(apply);
      node.addEventListener('pointermove', (e) => move(...goalFor(e, node.getBoundingClientRect())), { passive: true });
      node.addEventListener('pointerleave', () => move(0, 0));
    };
    $$('a.btn-solid').forEach((button) => hover(button,
      (x, y) => { button.style.translate = `${x}px ${y}px`; },
      (e, box) => [(e.clientX - box.left - box.width / 2) * 0.12, (e.clientY - box.top - box.height / 2) * 0.22]));
    $$('.tilt').forEach((card) => hover(card,
      (x, y) => { card.style.transform = x || y ? `perspective(700px) rotateX(${x}deg) rotateY(${y}deg)` : ''; },
      (e, box) => [(0.5 - (e.clientY - box.top) / box.height) * 10, ((e.clientX - box.left) / box.width - 0.5) * 10]));
  }

  /* ---------- scroll-linked: rail, drawn path, drifting layers ---------- */
  const rail = document.querySelector('.rail');
  const steps = $$('.step');
  const paths = $$('[data-draw]');
  const drifters = $$('[data-drift]');
  const wide = window.matchMedia('(min-width: 1024px)');
  const clamp = (v) => Math.max(0, Math.min(1, v));
  function onScroll() {
    const view = innerHeight;
    /* read everything first, then write */
    const track = rail.parentElement.getBoundingClientRect();
    const drawn = paths.map((p) => p.closest('section').getBoundingClientRect());
    const moved = drifters.map((n) => n.closest('section').getBoundingClientRect());
    const p = clamp((view * 0.82 - track.top) / (wide.matches ? view * 0.45 : track.height));
    rail.firstElementChild.style.transform = wide.matches ? `scaleX(${p})` : `scaleY(${p})`;
    steps.forEach((li, i) => li.classList.toggle('lit', p > i / steps.length + 0.02));
    paths.forEach((path, i) => { path.style.strokeDashoffset = 1 - clamp((view - drawn[i].top) / (view * 0.9)); });
    drifters.forEach((node, i) => {
      const off = (moved[i].top + moved[i].height / 2 - view / 2) / view;
      node.style.translate = `0 ${(off * +node.dataset.drift).toFixed(1)}px`;
    });
    return false;
  }
  addEventListener('scroll', () => run(onScroll), { passive: true });
  addEventListener('resize', () => run(onScroll));
  run(onScroll);
})();
