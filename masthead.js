// Masthead: sticks to the top and shrinks to a slim bar as the page scrolls;
// the tagline fades out. Layout height never changes (sticky with a negative
// top), so the page doesn't jump; only transform and opacity change.
// Where the browser supports scroll-driven animations, the shrink runs in CSS
// on the compositor, locked to the scroll position (smooth). The script only
// measures and hands CSS the numbers. Other browsers fall back to updating the
// transform here on each frame.
(function () {
  var head = document.querySelector('.masthead');
  if (!head) return;
  var name = head.querySelector('.masthead-name');
  var sub = head.querySelector('.masthead-sub');
  var scrollDriven = !!(window.CSS && CSS.supports && CSS.supports('animation-timeline: scroll()'));
  var COMPACT = 64, range = 0, shiftEnd = 0, scaleEnd = 1, ticking = false;
  if (scrollDriven) head.classList.add('is-scroll-driven');

  function update() {
    ticking = false;
    var p = range ? Math.min(1, Math.max(0, window.scrollY / range)) : 0;
    head.classList.toggle('is-compact', p >= 1);
    if (scrollDriven) return;
    name.style.transform = 'translateY(' + (p * shiftEnd).toFixed(2) + 'px) scale(' + (1 - (1 - scaleEnd) * p).toFixed(4) + ')';
    var o = Math.max(0, 1 - p * 1.8);
    sub.style.opacity = o;
    sub.style.visibility = o > 0 ? '' : 'hidden';
  }

  function measure() {
    head.style.position = 'sticky';
    var full = head.offsetHeight;
    range = Math.max(0, full - COMPACT);
    // offsetTop ignores transforms, so this is right whatever the animation is doing
    var nameCenter = name.offsetTop + name.offsetHeight / 2;
    shiftEnd = full - COMPACT / 2 - nameCenter;
    var fs = parseFloat(getComputedStyle(name).fontSize);
    scaleEnd = Math.min(1, (window.innerWidth < 600 ? 24 : 30) / fs);
    head.style.top = (-range) + 'px';
    head.style.setProperty('--shrink-range', range + 'px');
    head.style.setProperty('--fade-range', (range / 1.8).toFixed(1) + 'px');
    head.style.setProperty('--shift-end', shiftEnd.toFixed(2) + 'px');
    head.style.setProperty('--scale-end', scaleEnd.toFixed(4));
    update();
  }

  window.addEventListener('scroll', function () {
    if (!ticking) { ticking = true; requestAnimationFrame(update); }
  }, { passive: true });
  window.addEventListener('resize', measure);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
  measure();
})();
