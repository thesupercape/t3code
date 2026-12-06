/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in rewardBurst.css. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import babyDragon from "./assets/baby-dragon.webp";
import type { TodayReward } from "./rewardPolicy";
import "./rewardBurst.css";

// Adapted from Dragon Review's review-celebration.js canvas palette.
const glitterColors = ["#f1defe", "#ffffff", "#e4c2ff", "#ffe9b4"];
const canvasWidth = 300;
const canvasHeight = 108;

function drawGlitter(canvas: HTMLCanvasElement, duration: number, milestone: boolean) {
  const context = canvas.getContext("2d");
  if (!context) return;

  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvasWidth * scale;
  canvas.height = canvasHeight * scale;
  context.scale(scale, scale);
  const count = milestone ? 38 : 25;
  const stars = Array.from({ length: count }, (_, index) => {
    const angle = ((index + Math.random()) / count) * 2 * Math.PI;
    const distance = 0.35 + Math.random() * 0.65;
    return {
      x: Math.cos(angle) * distance * (milestone ? 114 : 86),
      y: Math.sin(angle) * distance * 44,
      radius: 2 + Math.random() * 3.5,
      color: glitterColors[index % glitterColors.length]!,
    };
  });

  let animation = 0;
  let start: number | undefined;
  const paint = (time: number) => {
    start ??= time;
    const progress = Math.min((time - start) / duration, 1);
    const spread = 1 - (1 - progress) ** 3;
    context.clearRect(0, 0, canvasWidth, canvasHeight);

    for (const star of stars) {
      const x = 102 + star.x * spread;
      const y = 52 + star.y * spread + 20 * progress ** 2;
      const radius = star.radius * (1 - progress * 0.48);
      context.globalAlpha = Math.min(progress * 12, 1) * (1 - progress) ** 1.4;
      context.fillStyle = star.color;
      context.beginPath();
      context.moveTo(x, y - radius);
      context.quadraticCurveTo(x + 1, y - 1, x + radius, y);
      context.quadraticCurveTo(x + 1, y + 1, x, y + radius);
      context.quadraticCurveTo(x - 1, y + 1, x - radius, y);
      context.quadraticCurveTo(x - 1, y - 1, x, y - radius);
      context.fill();
    }
    if (progress < 1) animation = window.requestAnimationFrame(paint);
  };
  animation = window.requestAnimationFrame(paint);
  return () => window.cancelAnimationFrame(animation);
}

export function TodayRewardBurst({ reward }: { reward: TodayReward }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(true);
  const duration = reward.milestone ? 1850 : 1450;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start and clean up the canvas frame loop and the dismissal timer for this burst.
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const canvas = canvasRef.current;
    const stop =
      canvas && !motion.matches ? drawGlitter(canvas, duration, reward.milestone) : undefined;
    const timeout = window.setTimeout(() => {
      stop?.();
      setVisible(false);
    }, duration);
    return () => {
      window.clearTimeout(timeout);
      stop?.();
    };
  }, [duration, reward.milestone]);

  if (!visible) return null;

  return (
    <div
      className="today-reward"
      data-milestone={reward.milestone || undefined}
      style={{ "--today-reward-time": `${duration}ms` } as CSSProperties}
      role="status"
    >
      <img className="today-reward-dragon" src={babyDragon} alt="" />
      <canvas aria-hidden className="today-reward-glitter" ref={canvasRef} />
      <span aria-hidden className="today-reward-static">
        ✦
      </span>
      <div className="today-reward-message">
        {reward.messages.map((message) => (
          <p key={message}>{message}</p>
        ))}
      </div>
    </div>
  );
}
