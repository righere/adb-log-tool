/**
 * Lightweight canvas particle background. Replaces the old Three.js CDN
 * dependency (removed for a strict offline CSP). The animation can be paused to
 * save CPU while a live stream is active, and disabled entirely via a toggle.
 */
export function createParticles(canvas) {
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(devicePixelRatio || 1, 2);
  let w = 0;
  let h = 0;
  let dots = [];
  let raf = 0;
  let enabled = true;
  let paused = false;

  function resize() {
    w = canvas.width = innerWidth * dpr;
    h = canvas.height = innerHeight * dpr;
    const n = Math.round((innerWidth * innerHeight) / 14000);
    dots = Array.from({ length: n }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.25 * dpr,
      vy: (Math.random() - 0.5) * 0.25 * dpr,
      r: (Math.random() * 1.6 + 0.6) * dpr,
    }));
  }

  function frame() {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = getComputedStyle(document.body).color;
    for (const d of dots) {
      d.x += d.vx;
      d.y += d.vy;
      if (d.x < 0 || d.x > w) d.vx *= -1;
      if (d.y < 0 || d.y > h) d.vy *= -1;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    raf = requestAnimationFrame(frame);
  }

  function run() {
    if (raf || !enabled || paused) return;
    raf = requestAnimationFrame(frame);
  }

  function halt() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  addEventListener("resize", resize);
  resize();

  return {
    start() {
      run();
    },
    /** Pause rAF (e.g. while a live stream is active) without clearing state. */
    pause() {
      paused = true;
      halt();
    },
    resume() {
      paused = false;
      run();
    },
    /** Enable/disable the effect entirely (user toggle). */
    setEnabled(v) {
      enabled = v;
      if (v) {
        run();
      } else {
        halt();
        ctx.clearRect(0, 0, w, h);
      }
    },
    isEnabled() {
      return enabled;
    },
  };
}
