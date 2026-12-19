import {useEffect, useRef} from 'react';

import {createSnowParticles, DESKTOP_SNOW_COUNT, MOBILE_SNOW_COUNT, stepSnowfall, type SnowAirflow, type SnowParticle} from './snowfall-physics';
import {SnowAccumulation} from './snowfall-accumulation';

/** One persistent viewport overlay, mounted outside the application router. */
export default function Snowfall() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const mobile = window.matchMedia('(max-width: 700px)');
    let particles: SnowParticle[] = [];
    let width = 0;
    let height = 0;
    let frame: number | null = null;
    let previousTime: number | null = null;
    let elapsed = 0;
    let paletteDirty = true;
    let lastPaletteTime = -Infinity;
    let pointerTime = 0;
    let paletteCursor = 0;
    const paletteBackgrounds = new Map<Element, number[]>();
    const paletteCells = new Map<string, string>();
    let layoutDirty = true;
    let discoveryDirty = true;
    let lastLayoutTime = -Infinity;
    let layoutSettlesAt = 0;
    let previousY = new Float32Array();
    const accumulation = new SnowAccumulation();
    const drawBuckets: SnowParticle[][] = Array.from({length: 32}, () => []);
    const air: SnowAirflow = {x: 0, y: 0, vx: 0, vy: 0, active: false};

    function resetPointer() {air.active = false; air.vx = 0; air.vy = 0; pointerTime = 0;}

    function stop() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      previousTime = null;
      resetPointer();
    }

    function markPaletteDirty() {paletteDirty = true;}
    function markLayoutDirty() {layoutDirty = true; paletteDirty = true;}
    function discoverSurfaces() {discoveryDirty = true; markLayoutDirty();}
    function onHover() {layoutSettlesAt = performance.now() + 350; markLayoutDirty();}

    function refreshPalette() {
      // Spread hit testing across frames; scrolling must not trigger a thousand DOM reads at once.
      if (paletteCursor === 0) {paletteBackgrounds.clear(); paletteCells.clear();}
      const deadline = performance.now() + 1.5;
      let probes = 0, processed = 0;
      while (paletteCursor < particles.length && probes < 20 && processed++ < 80 && performance.now() < deadline) {
        const particle = particles[paletteCursor++];
        const cell = Math.floor(particle.x / 48) + ':' + Math.floor(particle.y / 48);
        const cached = paletteCells.get(cell);
        if (cached) {particle.color = cached; continue;}
        probes++;
        let element = document.elementFromPoint(Math.max(0, Math.min(width - 1, particle.x)), Math.max(0, Math.min(height - 1, particle.y)));
        let red = 0, green = 0, blue = 0, remaining = 1;
        while (element && remaining > 0.02) {
          let color = paletteBackgrounds.get(element);
          if (!color) {
            const value = getComputedStyle(element).backgroundColor;
            const values = value.match(/^rgba?\(([^)]+)\)$/)?.[1].split(/[,\s/]+/).map(Number);
            color = values && values.length >= 3 ? [values[0], values[1], values[2], values[3] ?? 1] : [0, 0, 0, 0];
            paletteBackgrounds.set(element, color);
          }
          const alpha = color[3] * remaining;
          red += color[0] * alpha; green += color[1] * alpha; blue += color[2] * alpha;
          remaining *= 1 - color[3];
          element = element.parentElement;
        }
        const luminance = (red * 0.2126 + green * 0.7152 + blue * 0.0722 + 255 * remaining) / 255;
        particle.color = luminance < 0.5 ? '#ffffff' : '#7893ab';
        paletteCells.set(cell, particle.color);
      }
      if (paletteCursor >= particles.length) {
        paletteCursor = 0; paletteDirty = false; lastPaletteTime = performance.now();
      }
    }

    function animate(time: number) {
      frame = null;
      // Limit movement after a delayed frame; resuming never causes a jump.
      const delta = previousTime === null ? 0 : Math.min((time - previousTime) / 1000, 0.05);
      previousTime = time;
      elapsed += delta;
      if (layoutDirty || discoveryDirty || time - lastLayoutTime > 900 || time < layoutSettlesAt) {
        accumulation.refresh(width, height, discoveryDirty);
        lastLayoutTime = time;
        layoutDirty = false; discoveryDirty = false;
      }
      if (paletteCursor > 0 || (paletteDirty && time - lastPaletteTime > 150) || time - lastPaletteTime > 700) {
        refreshPalette();
      }
      for (let i = 0; i < particles.length; i++) previousY[i] = particles[i].y;
      accumulation.blow(air, delta);
      stepSnowfall(particles, air, delta, elapsed, width, height);
      for (let i = 0; i < particles.length; i++) accumulation.land(particles[i], previousY[i]);
      context!.clearRect(0, 0, width, height);
      for (const bucket of drawBuckets) bucket.length = 0;
      for (const particle of particles) {
        const opacityBand = Math.min(7, Math.floor((particle.opacity - .45) * 20));
        drawBuckets[(particle.color === '#ffffff' ? 0 : 16) + (particle.soft ? 8 : 0) + opacityBand].push(particle);
      }
      // Batch equal paint styles instead of issuing a thousand fills and shadow changes.
      for (let i = 0; i < drawBuckets.length; i++) {
        const bucket = drawBuckets[i];
        if (!bucket.length) continue;
        context!.fillStyle = i < 16 ? '#ffffff' : '#7893ab';
        context!.shadowBlur = 0;
        // A faint subpixel halo adds depth without filtering a viewport-sized path.
        if (i % 16 >= 8) {
          context!.globalAlpha = .1;
          context!.beginPath();
          for (const particle of bucket) {
            context!.moveTo(particle.x + particle.radius + .25, particle.y);
            context!.arc(particle.x, particle.y, particle.radius + .25, 0, Math.PI * 2);
          }
          context!.fill();
        }
        context!.globalAlpha = Math.min(.85, .45 + i % 8 * .4 / 7);
        context!.beginPath();
        for (const particle of bucket) {
          context!.moveTo(particle.x + particle.radius, particle.y);
          context!.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
        }
        context!.fill();
      }
      context!.globalAlpha = 1;
      context!.shadowBlur = 0;
      accumulation.draw(context!, delta);
      frame = window.requestAnimationFrame(animate);
    }

    function synchronize() {
      if (document.hidden || reducedMotion.matches || width <= 0 || height <= 0) {
        stop();
        if (reducedMotion.matches) context!.clearRect(0, 0, width, height);
      } else if (frame === null) {
        paletteDirty = true;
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

      const count = mobile.matches ? MOBILE_SNOW_COUNT : DESKTOP_SNOW_COUNT;
      if (particles.length !== count) {
        particles = createSnowParticles(count, width, height);
        previousY = new Float32Array(count);
      } else {
        for (const particle of particles) {
          particle.x = oldWidth > 0 ? particle.x * width / oldWidth : Math.random() * width;
          particle.y = oldHeight > 0 ? particle.y * height / oldHeight : Math.random() * height;
        }
      }
      markLayoutDirty();
      paletteCursor = 0;
      synchronize();
    }

    function onPointerMove(event: PointerEvent) {
      if (event.pointerType === 'touch' || document.hidden || reducedMotion.matches) return;
      const time = performance.now();
      if (air.active && time - pointerTime < 180) {
        const dt = Math.max((time - pointerTime) / 1000, 0.008);
        const vx = (event.clientX - air.x) / dt, vy = (event.clientY - air.y) / dt;
        const scale = Math.min(1, 1600 / Math.max(Math.hypot(vx, vy), 1));
        air.vx += (vx * scale - air.vx) * 0.55;
        air.vy += (vy * scale - air.vy) * 0.55;
      }
      air.x = event.clientX; air.y = event.clientY; air.active = true; pointerTime = time;
    }

    const sizeObserver = new ResizeObserver(resize);
    sizeObserver.observe(canvas);
    const layoutObserver = new ResizeObserver(markLayoutDirty);
    layoutObserver.observe(document.body);
    const mutationObserver = new MutationObserver(records => {
      if (records.some(record => !(record.target instanceof Element) || !record.target.closest('svg,canvas'))) discoverSurfaces();
    });
    mutationObserver.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open']});

    document.addEventListener('visibilitychange', synchronize);
    reducedMotion.addEventListener('change', synchronize);
    mobile.addEventListener('change', resize);
    window.addEventListener('resize', resize, {passive: true});
    window.addEventListener('pointermove', onPointerMove, {passive: true});
    document.addEventListener('pointerleave', resetPointer, {passive: true});
    window.addEventListener('blur', resetPointer);
    window.addEventListener('scroll', markLayoutDirty, {passive: true, capture: true});
    window.addEventListener('hashchange', discoverSurfaces);
    window.addEventListener('popstate', discoverSurfaces);
    document.addEventListener('pointerover', onHover, {passive: true});
    document.addEventListener('click', markPaletteDirty, {passive: true});
    resize();

    return () => {
      stop();
      sizeObserver.disconnect();
      layoutObserver.disconnect();
      mutationObserver.disconnect();
      accumulation.dispose();
      paletteBackgrounds.clear(); paletteCells.clear();

      document.removeEventListener('visibilitychange', synchronize);
      reducedMotion.removeEventListener('change', synchronize);
      mobile.removeEventListener('change', resize);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', resetPointer);
      window.removeEventListener('blur', resetPointer);
      window.removeEventListener('scroll', markLayoutDirty, true);
      window.removeEventListener('hashchange', discoverSurfaces);
      window.removeEventListener('popstate', discoverSurfaces);
      document.removeEventListener('pointerover', onHover);
      document.removeEventListener('click', markPaletteDirty);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className="snowfall" style={{
    position: 'fixed', inset: 0, width: '100%', height: '100%',
    display: 'block', pointerEvents: 'none', zIndex: 10000, contain: 'strict',
  }}/>;
}
