import { useEffect, useRef, useState } from "react";
import { isIntro, prefersReducedMotion } from "../lib/motion";
import type { Theme, TrafficSample } from "../App";

/** The logo is a working gauge: its needle follows live throughput (log scale). */
export function LogoGauge({ bps }: { bps: number }) {
  const load = Math.min(1, Math.log10(Math.max(1, bps)) / 8);
  return (
    <svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="var(--ink)" />
      <path
        d="M8.2 23.8a11 11 0 1 1 15.6 0"
        fill="none"
        stroke="var(--bg)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeDasharray="0.1 4.2"
      />
      <g
        style={{
          transform: `rotate(${-125 + load * 250}deg)`,
          transformOrigin: "16px 16px",
          transition: "transform 900ms var(--ease-spring)",
        }}
      >
        <path d="M16 17.5V8.5" stroke="var(--bg)" strokeWidth="2.2" strokeLinecap="round" />
      </g>
      <circle cx="16" cy="16" r="2.4" fill="var(--bg)" />
    </svg>
  );
}

const TICKS = 81;
const SWEEP = 270;

/** 270° tick dial. Sweeps up from zero when the window first opens. */
export function Dial({
  pct,
  warnAt,
  children,
}: {
  pct: number;
  warnAt: number;
  children: React.ReactNode;
}) {
  const [shown, setShown] = useState(() => (isIntro() ? 0 : pct));
  const [settled, setSettled] = useState(() => !isIntro());
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(pct));
    return () => cancelAnimationFrame(frame);
  }, [pct]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const lit = shown > 0 ? Math.max(1, Math.round((Math.min(shown, 100) / 100) * TICKS)) : 0;
  const warnTick = Math.round((warnAt / 100) * (TICKS - 1));

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[250px]">
      <svg viewBox="0 0 200 200" className="h-full w-full" aria-hidden="true">
        {Array.from({ length: TICKS }, (_, i) => {
          const major = i % 10 === 0;
          return (
            <line
              key={i}
              className="tick"
              data-on={i < lit}
              x1="100"
              x2="100"
              y1="8"
              y2={major ? 24 : 18}
              strokeWidth={major ? 2.2 : 1.6}
              strokeLinecap="round"
              transform={`rotate(${-SWEEP / 2 + (i / (TICKS - 1)) * SWEEP} 100 100)`}
              style={{ transitionDelay: settled ? "0ms" : `${i * 11}ms` }}
            />
          );
        })}
        <path
          d="M100 28l3.6 6.4h-7.2z"
          fill="var(--mute)"
          transform={`rotate(${-SWEEP / 2 + (warnTick / (TICKS - 1)) * SWEEP} 100 100)`}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

const WINDOW_MS = 60_000;
/** Draw slightly in the past so each new sample glides in from the right edge. */
const DELAY_MS = 1_200;
const FLOOR_BPS = 32 * 1024;

/** Last 60 seconds of traffic: download as a filled line, upload dashed. */
export function Waveform({ samples, theme }: { samples: TrafficSample[]; theme: Theme }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const samplesRef = useRef(samples);
  samplesRef.current = samples;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const styles = getComputedStyle(document.documentElement);
    const ink = styles.getPropertyValue("--ink").trim();
    const mute = styles.getPropertyValue("--mute").trim();
    const still = prefersReducedMotion();
    let width = 0;
    let height = 0;
    let peak = FLOOR_BPS;
    let flatDrawn = false;
    let frame = 0;

    const resize = new ResizeObserver(() => {
      const ratio = window.devicePixelRatio || 1;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      flatDrawn = false;
    });
    resize.observe(canvas);

    const draw = () => {
      const data = samplesRef.current;
      const base = height - 2;
      const right = width - 8;
      const target = data.reduce((m, s) => Math.max(m, s.down, s.up), FLOOR_BPS) * 1.12;
      const flat = data.every((s) => s.down === 0 && s.up === 0);
      peak = still ? target : peak + (target - peak) * 0.07;
      if (flat && flatDrawn) return;
      flatDrawn = flat;

      const edge = Date.now() - DELAY_MS;
      const xOf = (t: number) => right - ((edge - t) / WINDOW_MS) * right;
      const yOf = (v: number) => base - (v / peak) * (height - 14);

      const trace = (pick: (s: TrafficSample) => number) => {
        ctx.beginPath();
        if (flat || data.length === 0) {
          ctx.moveTo(0, base);
          ctx.lineTo(right, base);
          return;
        }
        ctx.moveTo(-10, base);
        // Ease up from the baseline over one tick instead of a vertical cliff.
        let px = xOf(data[0].t - 1000);
        ctx.lineTo(px, base);
        let py = base;
        for (const sample of data) {
          const x = xOf(sample.t);
          const y = yOf(pick(sample));
          const mid = (px + x) / 2;
          ctx.bezierCurveTo(mid, py, mid, y, x, y);
          px = x;
          py = y;
        }
      };

      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, right, height);
      ctx.clip();

      trace((s) => s.up);
      ctx.strokeStyle = mute;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      trace((s) => s.down);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2;
      ctx.stroke();
      if (!flat && data.length > 0) {
        ctx.lineTo(xOf(data[data.length - 1].t), base);
        ctx.closePath();
        const fill = ctx.createLinearGradient(0, 0, 0, height);
        fill.addColorStop(0, ink);
        fill.addColorStop(1, "transparent");
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      // Dot riding the leading edge of the download line.
      let headY = base;
      for (let i = 1; i < data.length; i++) {
        const a = data[i - 1];
        const b = data[i];
        if (edge >= a.t && edge <= b.t) {
          const p = (edge - a.t) / Math.max(1, b.t - a.t);
          const eased = p * p * (3 - 2 * p);
          headY = yOf(a.down + (b.down - a.down) * eased);
        }
      }
      ctx.beginPath();
      ctx.arc(right, Math.min(headY, base - 2), 4, 0, Math.PI * 2);
      ctx.fillStyle = ink;
      ctx.fill();
    };

    let timer = 0;
    if (still) {
      timer = window.setInterval(draw, 1000);
    } else {
      const loop = () => {
        draw();
        frame = requestAnimationFrame(loop);
      };
      frame = requestAnimationFrame(loop);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(timer);
      resize.disconnect();
    };
  }, [theme]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="block h-full w-full [mask-image:linear-gradient(90deg,transparent,#000_22%)]"
    />
  );
}
