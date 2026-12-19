import {useEffect, useRef} from 'react';

interface Particle {
  x: number;
  y: number;
  radius: number;
  opacity: number;
  speed: number;
  drift: number;
  phase: number;
}

/** Place inside a positioned, clipped background, below its foreground content. */
export default function Snowfall() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const mobile = window.matchMedia('(max-width: 700px)');
    let particles: Particle[] = [];
    let width = 0;
    let height = 0;
    let visible = false;
    let frame: number | null = null;
    let previousTime: number | null = null;
    let elapsed = 0;

    function stop() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      previousTime = null;
    }

    function animate(time: number) {
      frame = null;
      // Limit movement after a delayed frame; resuming never causes a jump.
      const delta = previousTime === null ? 0 : Math.min((time - previousTime) / 1000, 0.05);
      previousTime = time;
      elapsed += delta;
      context!.clearRect(0, 0, width, height);
      context!.fillStyle = '#fff';
      for (const particle of particles) {
        particle.y += particle.speed * delta;
        particle.x += (particle.drift + Math.sin(elapsed * 0.45 + particle.phase) * 2) * delta;
        if (particle.y > height + particle.radius) {
          particle.y = -particle.radius;
          particle.x = Math.random() * width;
        }
        if (particle.x < -particle.radius) particle.x = width + particle.radius;
        if (particle.x > width + particle.radius) particle.x = -particle.radius;
        context!.globalAlpha = particle.opacity;
        context!.beginPath();
        context!.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
        context!.fill();
      }
      context!.globalAlpha = 1;
      frame = window.requestAnimationFrame(animate);
    }

    function synchronize() {
      if (document.hidden || !visible || reducedMotion.matches || width <= 0 || height <= 0) {
        stop();
        if (reducedMotion.matches) context!.clearRect(0, 0, width, height);
      } else if (frame === null) {
        frame = window.requestAnimationFrame(animate);
      }
    }

    function resize() {
      const bounds = canvas!.getBoundingClientRect();
      const oldWidth = width;
      const oldHeight = height;
      width = bounds.width;
      height = bounds.height;
      // Cap backing resolution to keep the effect inexpensive on dense displays.
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas!.width = Math.round(width * ratio);
      canvas!.height = Math.round(height * ratio);
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);

      const count = mobile.matches ? 48 : 125;
      if (particles.length !== count) {
        particles = Array.from({length: count}, () => {
          // Bias toward distant, tiny dots, with a few slightly closer particles.
          const depth = Math.random() ** 2;
          return {
            x: Math.random() * width,
            y: Math.random() * height,
            radius: (0.5 + depth * 1.5) / 2,
            opacity: 0.15 + depth * 0.4,
            speed: 9 + depth * 15 + Math.random() * 9,
            drift: Math.random() * 4 - 2,
            phase: Math.random() * Math.PI * 2,
          };
        });
      } else {
        for (const particle of particles) {
          particle.x = oldWidth > 0 ? particle.x * width / oldWidth : Math.random() * width;
          particle.y = oldHeight > 0 ? particle.y * height / oldHeight : Math.random() * height;
        }
      }
      synchronize();
    }

    const sizeObserver = new ResizeObserver(resize);
    const viewportObserver = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      synchronize();
    });
    sizeObserver.observe(canvas);
    viewportObserver.observe(canvas);
    document.addEventListener('visibilitychange', synchronize);
    reducedMotion.addEventListener('change', synchronize);
    mobile.addEventListener('change', resize);
    window.addEventListener('resize', resize, {passive: true});
    resize();

    return () => {
      stop();
      sizeObserver.disconnect();
      viewportObserver.disconnect();
      document.removeEventListener('visibilitychange', synchronize);
      reducedMotion.removeEventListener('change', synchronize);
      mobile.removeEventListener('change', resize);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className="snowfall" style={{
    position: 'absolute', inset: 0, width: '100%', height: '100%',
    display: 'block', pointerEvents: 'none', zIndex: 1,
  }}/>;
}
