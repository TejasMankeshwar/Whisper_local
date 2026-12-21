import { useEffect, useRef } from 'react';

interface WaveformProps {
  level: number;
  active: boolean;
  bars?: number;
  color?: string;
  width?: number;
  height?: number;
}

export function Waveform({
  level,
  active,
  bars = 24,
  color = 'currentColor',
  width = 112,
  height = 24,
}: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelRef = useRef(level);
  const activeRef = useRef(active);
  const historyRef = useRef<number[]>(new Array(bars).fill(0.08));

  levelRef.current = level;
  activeRef.current = active;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    let rafId = 0;
    let phase = 0;

    const draw = () => {
      phase += 0.14;
      const target = activeRef.current ? Math.max(0.12, Math.min(1, levelRef.current * 1.45)) : 0.08;
      const hist = historyRef.current;
      hist.shift();
      hist.push(target);

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;

      const gap = 2.4;
      const barWidth = Math.max(2, (width - gap * (bars - 1)) / bars);
      const center = height / 2;
      const half = (bars - 1) / 2;

      for (let i = 0; i < bars; i++) {
        const dist = Math.abs(i - half) / half;
        const envelope = Math.pow(1 - dist * 0.72, 1.35);
        const shimmer = activeRef.current
          ? 0.85 + 0.15 * Math.sin(phase + i * 0.55)
          : 1;
        const sample = hist[(i + Math.floor(phase)) % bars] * 0.45 + target * 0.55;
        const amp = Math.max(0.14, sample * envelope * shimmer);
        const barH = Math.max(3, amp * (height - 2));
        const x = i * (barWidth + gap);
        const y = center - barH / 2;
        const r = Math.min(barWidth / 2, barH / 2);

        ctx.globalAlpha = activeRef.current ? 0.55 + 0.45 * envelope : 0.35;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, r);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [bars, color, height, width]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width, height, display: 'block' }}
      aria-hidden="true"
    />
  );
}
