/**
 * Small spring engine ported from OpenCode's UI motion core
 * (`packages/ui/src/motion/spring.ts`): exact closed-form damped-harmonic
 * step, unit mass. Used by panel collapse/expand animations so retargeting
 * mid-flight preserves velocity and the motion settles without overshoot.
 */

export interface SpringOptions {
  omega?: number;
  zeta?: number;
}

const matrix = new Float64Array(7);

function coefficients(w: number, z: number, t: number): void {
  matrix[0] = w;
  matrix[1] = z;
  matrix[2] = t;
  const zw = z * w;
  const e = Math.exp(-zw * t);
  const near = Math.abs(z - 1) < 1e-7;
  const wd = near ? 0 : w * Math.sqrt(Math.abs(1 - z * z));
  const wdt = wd * t;
  const c = near ? 1 : z < 1 ? Math.cos(wdt) : Math.cosh(wdt);
  const s = near ? t : (z < 1 ? Math.sin(wdt) : Math.sinh(wdt)) / wd;
  matrix[3] = e * (c + zw * s);
  matrix[4] = e * s;
  matrix[5] = -e * w * w * s;
  matrix[6] = e * (c - zw * s);
}

/** Unit-mass spring with an exact analytic damped-harmonic step. */
export class Spring {
  value: number;
  target: number;
  velocity = 0;
  omega: number;
  zeta: number;

  constructor(value = 0, { omega = 26, zeta = 0.86 }: SpringOptions = {}) {
    this.value = value;
    this.target = value;
    this.omega = omega;
    this.zeta = zeta;
  }

  /** SwiftUI-style parameterisation: omega = 2π / duration; zeta = 1 − bounce. */
  static fromDuration(value: number, duration: number, bounce = 0): Spring {
    return new Spring(value, { omega: (2 * Math.PI) / duration, zeta: 1 - bounce });
  }

  set(target: number, velocity?: number): this {
    this.target = target;
    if (velocity !== undefined) this.velocity = velocity;
    return this;
  }

  snap(value: number): this {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    return this;
  }

  step(dt: number): number {
    const target = this.target;
    const x0 = this.value - target;
    const v0 = this.velocity;
    if (x0 === 0 && v0 === 0) return target;
    const t = Number.isFinite(dt) ? Math.min(0.1, Math.max(0, dt)) : 0;
    if (t === 0) return this.value;
    const w = this.omega;
    const z = this.zeta;
    if (w !== matrix[0] || z !== matrix[1] || t !== matrix[2]) coefficients(w, z, t);
    const d = matrix[3] * x0 + matrix[4] * v0;
    const velocity = matrix[5] * x0 + matrix[6] * v0;
    if (Math.abs(d) < 0.005 && Math.abs(velocity) < 0.02) {
      this.value = target;
      this.velocity = 0;
      return target;
    }
    const value = target + d;
    this.value = value;
    this.velocity = velocity;
    return value;
  }

  get resting(): boolean {
    return Math.abs(this.value - this.target) < 0.005 && Math.abs(this.velocity) < 0.02;
  }
}

/** Docked panel collapse/expand curve (OpenCode `SIDE_SPRING`: 0.3 s, critically damped). */
export const PANEL_SPRING_DURATION = 0.3;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
