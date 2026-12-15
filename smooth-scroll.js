// Smooth, inertial page scrolling (Lenis 1.3.30, MIT, vendored as lenis.min.js).
// Native scroll position is kept, so the sticky masthead and the scroll-driven
// shrink in masthead.js keep working. Off for prefers-reduced-motion and touch-only
// devices (touch scrolling keeps the platform's own momentum).
(function () {
  if (!window.Lenis) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var lenis = new Lenis({
    lerp: 0.18,              // higher = more damping, settles sooner (heavier); lower = floatier
    wheelMultiplier: 0.5,     // lower = less distance per wheel notch (slower)
    smoothWheel: true,
    anchors: true            // honours scroll-padding-top (136px) in style.css
  });
  function raf(t) { lenis.raf(t); requestAnimationFrame(raf); }
  requestAnimationFrame(raf);
  window.genesisLenis = lenis;
})();
