import type {SnowAirflow, SnowParticle} from './snowfall-physics';

const CELL = 4, ROW = 32, MAX_DEPTH = 12;
const SURFACES = [
  '.wi-metric', '.wi-card', '.card', '.panel', '.lp-feature-card', '.lp-ai-card',
  '.lp-tech-card', '.emergency-card', '.wa-form-card', '.wa-tracking-card',
  '.wp-info-steps article', '.wi-avatar', '.avatar', '.header-avatar',
  'button', '.lp-button', 'a.primary', 'a.secondary', '[role="button"]',
].join(',');

interface Surface {
  element: Element;
  left: number; top: number; width: number; arc: number;
  heights: Float32Array; limits: Float32Array;
  shade?: CanvasGradient;
}
interface LooseSnow {
  x: number; y: number; vx: number; vy: number;
  radius: number; life: number; color: string;
}

/** Only landing particles add mass. Random capacities leave distinct gaps and rounded piles. */
function makeHeightMap(width: number, previous?: Surface) {
  const count = Math.max(3, Math.ceil(width / CELL) + 1);
  const heights = new Float32Array(count), limits = new Float32Array(count);
  let from = 0, to = Math.random() * MAX_DEPTH, span = 0, offset = 0;
  for (let i = 0; i < count; i++) {
    if (offset >= span) {
      from = to; to = Math.random() < .22 ? 0 : 2 + Math.random() * 10;
      span = 3 + Math.floor(Math.random() * 8); offset = 0;
    }
    const t = offset++ / span, smooth = t * t * (3 - 2 * t);
    const taper = Math.min(1, i / 2, (count - 1 - i) / 2);
    limits[i] = (from + (to - from) * smooth) * taper;
    if (previous) {
      const old = Math.round(i * (previous.heights.length - 1) / (count - 1));
      heights[i] = Math.min(previous.heights[old], limits[i]);
    }
  }
  return {heights, limits};
}

function baseline(surface: Surface, index: number) {
  const t = index / (surface.heights.length - 1);
  return surface.top + surface.arc * (1 - Math.sqrt(Math.max(0, 1 - ((t - .5) * 1.65) ** 2)));
}

/** DOM reads occur during refreshes; collision and drawing use cached rectangles and height maps. */
export class SnowAccumulation {
  private readonly surfaces = new Map<Element, Surface>();
  private readonly rows = new Map<number, Surface[]>();
  private readonly loose: LooseSnow[] = [];
  private visible: Surface[] = [];
  private width = 0;
  private height = 0;

  refresh(width: number, height: number, discover: boolean) {
    this.width = width; this.height = height;
    if (discover) {
      const current = new Set(Array.from(document.querySelectorAll(SURFACES)).slice(0, 450));
      for (const element of this.surfaces.keys()) if (!current.has(element)) this.surfaces.delete(element);
      for (const element of current) if (!this.surfaces.has(element)) {
        this.surfaces.set(element, {element, left: 0, top: 0, width: 0, arc: 0,
          heights: new Float32Array(), limits: new Float32Array()});
      }
    }
    const styles = new Map<Element, CSSStyleDeclaration>();
    const rectangles = new Map<Element, DOMRect>();
    const bounds = (element: Element) => {
      let value = rectangles.get(element);
      if (!value) {value = element.getBoundingClientRect(); rectangles.set(element, value);}
      return value;
    };
    const style = (element: Element) => {
      let value = styles.get(element);
      if (!value) {value = getComputedStyle(element); styles.set(element, value);}
      return value;
    };
    this.rows.clear(); this.visible = [];
    for (const surface of this.surfaces.values()) {
      const {element} = surface;
      if (!element.isConnected) continue;
      const rect = bounds(element);
      if (rect.width < 18 || rect.height < 12 || rect.top < 1 || rect.top > height + MAX_DEPTH || rect.right < 0 || rect.left > width) continue;
      const css = style(element);
      if (css.visibility !== 'visible' || Number(css.opacity) < .1) continue;
      let clipped = false;
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const overflow = style(parent).overflowY;
        if (overflow === 'visible') continue;
        const clip = bounds(parent);
        if (rect.top < clip.top || rect.top > clip.bottom) {clipped = true; break;}
      }
      if (clipped) continue;
      const avatar = element.matches('.wi-avatar,.avatar,.header-avatar');
      const inset = avatar ? rect.width * .1 : Math.min(parseFloat(css.borderTopLeftRadius) || 4, 10);
      const left = rect.left + inset, snowWidth = Math.max(2, rect.width - inset * 2);
      // Reject surfaces behind menus, sticky headers, drawers and dialogs.
      if (![.2, .5, .8].some(t => {
        const x = left + snowWidth * t;
        if (x < 0 || x >= width) return false;
        const front = document.elementFromPoint(x, Math.min(height - 1, rect.top + Math.min(5, rect.height / 3)));
        return front === element || !!front && element.contains(front);
      })) continue;
      if (Math.abs(surface.width - snowWidth) > 1 || !surface.heights.length) {
        const maps = makeHeightMap(snowWidth, surface.heights.length ? surface : undefined);
        surface.heights = maps.heights; surface.limits = maps.limits;
      }
      if (surface.top !== rect.top) surface.shade = undefined;
      surface.left = left; surface.top = rect.top; surface.width = snowWidth;
      surface.arc = avatar ? rect.height / 2 : 0;
      this.visible.push(surface);
      for (let row = Math.floor((surface.top - MAX_DEPTH) / ROW); row <= Math.floor((surface.top + surface.arc * .45) / ROW); row++) {
        const entries = this.rows.get(row) ?? [];
        entries.push(surface); this.rows.set(row, entries);
      }
    }
  }

  land(particle: SnowParticle, previousY: number) {
    const bottom = particle.y + particle.radius, previousBottom = previousY + particle.radius;
    if (bottom < previousBottom || bottom - previousBottom > 20) return;
    for (let row = Math.floor(previousBottom / ROW); row <= Math.floor(bottom / ROW); row++) for (const surface of this.rows.get(row) ?? []) {
      if (particle.x < surface.left || particle.x > surface.left + surface.width) continue;
      const index = Math.min(surface.heights.length - 1, Math.round((particle.x - surface.left) / surface.width * (surface.heights.length - 1)));
      const top = baseline(surface, index) - surface.heights[index];
      if (previousBottom > top || bottom < top) continue;
      const front = document.elementFromPoint(particle.x, Math.min(this.height - 1, baseline(surface, index) + 3));
      if (front !== surface.element && (!front || !surface.element.contains(front))) continue;
      const spread = 2 + Math.floor(Math.random() * 2);
      for (let i = Math.max(0, index - spread); i <= Math.min(surface.heights.length - 1, index + spread); i++) {
        const weight = Math.exp(-(((i - index) / (spread * .6)) ** 2));
        surface.heights[i] = Math.min(surface.limits[i], surface.heights[i] + (.8 + particle.radius) * weight);
      }
      particle.x = Math.random() * this.width; particle.y = -3 - Math.random() * 20;
      particle.vx *= .2; particle.vy = 0;
      return;
    }
  }

  blow(air: SnowAirflow, delta: number) {
    const wind = Math.min(1, Math.hypot(air.vx, air.vy) / 450);
    if (!air.active || wind < .025 || delta <= 0) return;
    const radius = 44 + wind * 22;
    for (const surface of this.visible) {
      if (air.x < surface.left - radius || air.x > surface.left + surface.width + radius || Math.abs(air.y - surface.top) > radius + 15) continue;
      for (let i = 0; i < surface.heights.length; i++) {
        const old = surface.heights[i];
        if (old < .08) continue;
        const x = surface.left + i / (surface.heights.length - 1) * surface.width;
        const y = baseline(surface, i) - old / 2, distance = Math.hypot(x - air.x, y - air.y);
        if (distance >= radius) continue;
        const removed = Math.min(old, (1 - distance / radius) ** 2 * wind * delta * 70);
        surface.heights[i] = old - removed;
        // A bounded pool represents removed snow; nothing spawns over a bare surface.
        if (this.loose.length < 100 && Math.random() < removed * 1.5) {
          this.loose.push({x, y, vx: air.vx * .13 + (Math.random() - .5) * 55,
            vy: -24 - Math.random() * 42 + Math.min(0, air.vy * .05),
            radius: .5 + Math.random(), life: .7 + Math.random() * .6, color: '#9fbcd1'});
        }
      }
    }
  }

  draw(context: CanvasRenderingContext2D, delta: number) {
    context.globalAlpha = 1; context.shadowBlur = 0;
    for (const surface of this.visible) {
      const {heights} = surface;
      if (!surface.shade) {
        surface.shade = context.createLinearGradient(0, surface.top - MAX_DEPTH, 0, surface.top + 1);
        surface.shade.addColorStop(0, '#ffffff'); surface.shade.addColorStop(.75, '#ffffff'); surface.shade.addColorStop(1, '#d3e5f2');
      }
      let start = 0;
      while (start < heights.length) {
        while (start < heights.length && heights[start] < .14) start++;
        if (start >= heights.length) break;
        let end = start;
        while (end + 1 < heights.length && heights[end + 1] >= .14) end++;
        const x = (i: number) => surface.left + i / (heights.length - 1) * surface.width;
        const first = Math.max(0, start - 1), last = Math.min(heights.length - 1, end + 1);
        context.fillStyle = surface.shade;
        context.beginPath(); context.moveTo(x(first), baseline(surface, first));
        for (let i = first; i < last; i++) {
          const y = baseline(surface, i) - heights[i], nextY = baseline(surface, i + 1) - heights[i + 1];
          context.quadraticCurveTo(x(i), y, (x(i) + x(i + 1)) / 2, (y + nextY) / 2);
        }
        context.lineTo(x(last), baseline(surface, last));
        for (let i = last - 1; i >= first; i--) context.lineTo(x(i), baseline(surface, i) + .6);
        context.closePath(); context.fill(); start = end + 1;
      }
    }
    for (let i = this.loose.length - 1; i >= 0; i--) {
      const bit = this.loose[i]; bit.life -= delta;
      if (bit.life <= 0 || bit.y > this.height + 5) {this.loose.splice(i, 1); continue;}
      bit.vx *= Math.exp(-2 * delta); bit.vy += 48 * delta;
      bit.x += bit.vx * delta; bit.y += bit.vy * delta;
      context.globalAlpha = Math.min(.8, bit.life);
      context.fillStyle = bit.color; context.beginPath();
      context.arc(bit.x, bit.y, bit.radius, 0, Math.PI * 2); context.fill();
    }
    context.globalAlpha = 1;
  }

  dispose() {this.surfaces.clear(); this.rows.clear(); this.visible = []; this.loose.length = 0;}
}
