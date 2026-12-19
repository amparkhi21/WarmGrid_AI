export const SNOW_INTERACTION_RADIUS = 150;
export const DESKTOP_SNOW_COUNT = 1000;
export const MOBILE_SNOW_COUNT = 320;

export interface SnowParticle {
  x: number; y: number; radius: number; opacity: number;
  speed: number; drift: number; phase: number;
  vx: number; vy: number; soft: boolean; color: string;
}
export interface SnowAirflow {
  x: number; y: number; vx: number; vy: number; active: boolean;
}

export function createSnowParticles(count: number, width: number, height: number, random = Math.random): SnowParticle[] {
  return Array.from({length: count}, (_, index) => {
    const depth = random() ** 3;
    return {
      x: random() * width, y: random() * height,
      radius: (1 + depth * 2) / 2, opacity: 0.45 + random() * 0.4,
      speed: 19 + depth * 23 + random() * 13, drift: random() * 8 - 4,
      phase: random() * Math.PI * 2, vx: 0, vy: 0,
      soft: index % 32 === 0, color: '#ffffff',
    };
  });
}

/** Frame-rate independent local airflow; all positions and speeds use CSS pixels. */
export function stepSnowfall(particles: SnowParticle[], air: SnowAirflow, delta: number, elapsed: number, width: number, height: number) {
  const dt = Math.min(Math.max(delta, 0), 0.05);
  const damping = Math.exp(-2.4 * dt);
  const windSpeed = Math.hypot(air.vx, air.vy);
  const windScale = windSpeed > 1600 ? 1600 / windSpeed : 1;
  const strength = Math.min(windSpeed / 900, 1);
  const radiusSquared = SNOW_INTERACTION_RADIUS ** 2;

  for (const particle of particles) {
    if (air.active && windSpeed > 1) {
      const dx = particle.x - air.x, dy = particle.y - air.y;
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared < radiusSquared) {
        const distance = Math.sqrt(distanceSquared);
        const influence = (1 - distance / SNOW_INTERACTION_RADIUS) ** 2;
        const nx = dx / Math.max(distance, 1), ny = dy / Math.max(distance, 1);
        const swirl = Math.sin(particle.phase) >= 0 ? 38 : -38;
        particle.vx += (air.vx * windScale * 0.42 + (nx * 65 - ny * swirl) * strength) * influence * dt;
        particle.vy += (air.vy * windScale * 0.3 + (ny * 44 + nx * swirl) * strength) * influence * dt;
      }
    }
    particle.vx *= damping;
    particle.vy *= damping;
    const speed = Math.hypot(particle.vx, particle.vy);
    if (speed > 100) {particle.vx *= 100 / speed; particle.vy *= 100 / speed;}
    particle.x += (particle.drift + Math.sin(elapsed * 0.45 + particle.phase) * 3 + particle.vx) * dt;
    particle.y += (particle.speed + particle.vy) * dt;
    if (particle.y > height + particle.radius) {particle.y = -particle.radius; particle.x = Math.random() * width;}
    if (particle.y < -SNOW_INTERACTION_RADIUS) particle.y = height + particle.radius;
    if (particle.x < -particle.radius) particle.x = width + particle.radius;
    if (particle.x > width + particle.radius) particle.x = -particle.radius;
  }
  const fade = Math.exp(-4 * dt);
  air.vx *= fade;
  air.vy *= fade;
}
