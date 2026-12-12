import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { estimateRemaining, type CleanupStatus } from '../lib/cleanup';
import { fmtCount, fmtDuration } from '../lib/format';
import { useT } from '../lib/i18n';
import { setState, useStore } from '../state';
import { Modal } from './ui';

const keepOpen = () => {};
const dismiss = () => setState({ dialog: null });

/** A stable field of dots. Only the light moves, independently of the progress events. */
function Matrix({ fraction, result }: { fraction: number | null; result: CleanupStatus['result'] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dark = useStore((s) => s.dark);
  const reduced = useStore((s) => s.reducedMotion);
  const target = useRef(fraction);
  const seeds = useRef<number[]>([]);
  const still = reduced || !!result;
  const staticValue = still ? fraction : null;
  useLayoutEffect(() => { target.current = fraction; }, [fraction]);

  useLayoutEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Read the target color directly, even during a theme or status transition.
    const color = getComputedStyle(canvas).getPropertyValue('--accent').trim();
    let cols = 0, rows = 0, dot = 0;
    const light = seeds.current;
    let frame = 0, last = 0, fill = 0;
    const paint = (now: number) => {
      const dt = now - last;
      last = now;
      const value = target.current;
      // Never invent progress while waiting for a Windows shell operation.
      const sweep = (now % 1900) / 1900 * 1.4 - 0.2;
      fill = value == null ? 0 : still ? value : fill + (value - fill) * (1 - Math.exp(-dt / 65));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = color;
      for (let x = 0; x < cols; x++) {
        const pos = (x + 0.5) / cols;
        const px = Math.round(pos * canvas.width - dot / 2);
        const wave = still ? 0.2 : Math.max(0, 1 - Math.abs(pos - sweep) * 5);
        const active = value == null && !result ? wave : Math.min(1, Math.max(0, fill * cols - x));
        for (let y = 0; y < rows; y++) {
          const seed = light[x * rows + y];
          const glow = still ? seed : seed + 0.18 * Math.sin(seed * 80 + now * 0.004);
          ctx.globalAlpha = Math.min(1, 0.02 + seed * seed * 0.15 + active * (0.04 + glow * glow * 1.07 + wave * 0.18));
          ctx.fillRect(px, Math.round((y + 0.5) * canvas.height / rows - dot / 2), dot, dot);
        }
      }
    };
    function tick(now: number) {
      if (now - last >= 32) paint(now);
      frame = requestAnimationFrame(tick);
    }
    const resize = new ResizeObserver(() => {
      const scale = window.devicePixelRatio;
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      cols = Math.round(canvas.clientWidth / 3.6);
      rows = Math.round(canvas.clientHeight / 3.5);
      dot = Math.max(2, Math.round(2.35 * scale));
      while (light.length < cols * rows) light.push(Math.random());
      paint(performance.now());
    });
    resize.observe(canvas);
    if (!still) frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [dark, still, staticValue, result]);

  return <canvas aria-hidden ref={ref} />;
}

export function CleanupDialog({ job }: { job: CleanupStatus }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const [now, setNow] = useState(Date.now);
  const { phase, mode, processed, total, started, updated, result } = job;
  useEffect(() => {
    if (result) {
      const id = setTimeout(dismiss, result.kind === 'success' ? 850 : 2400);
      return () => clearTimeout(id);
    }
    const id = setInterval(() => setNow(Date.now()), 150);
    return () => clearInterval(id);
  }, [result]);

  const elapsed = Math.max(0, (result?.finished ?? Math.max(now, updated)) - started);
  const time = fmtDuration(elapsed, lang);
  const refreshing = !result && phase === 'refresh';
  const success = result?.kind === 'success';
  const known = processed > 0 && processed < total;
  // Keep the lit portion while refreshing. Only a confirmed success gets a 100% label.
  const atEnd = total > 0 && processed === total;
  const fraction = success || (refreshing && atEnd) ? 1 : known ? processed / total : null;
  const percent = success ? 100 : known ? Math.floor(processed * 100 / total) : undefined;
  const remaining = known && !refreshing && !result ? estimateRemaining(processed, total, elapsed, now - updated) : null;
  const title = t(`cleanup.${mode}`);
  const waiting = !total || (mode === 'trash' && total === 1) || processed >= total || now - updated > 5000;
  const status = result
    ? success ? t('cleanup.complete', { time }) : t(result.kind === 'error' ? 'cleanup.error' : 'cleanup.partial')
    : remaining != null
      ? t('cleanup.remaining', { time: fmtDuration(Math.ceil(remaining / 1000) * 1000, lang) })
      : t(refreshing ? 'cleanup.refresh' : waiting ? 'cleanup.waiting' : 'cleanup.estimating');
  const detail = result?.skipped
    ? t('cleanup.skipped', { count: fmtCount(result.skipped, lang) })
    : (known && !success) || atEnd
      ? t('cleanup.processed', { count: fmtCount(processed, lang), total: fmtCount(total, lang) })
      : null;

  return (
    <Modal width={620} title={title} onClose={result ? dismiss : keepOpen}>
      <div className="cleanup-card" data-state={result?.kind ?? 'working'}>
        <div className="cleanup-heading">
          <span>{title}</span>
          <span className="cleanup-time" role="status">{status}</span>
          {percent != null && <span>{percent}%</span>}
          {success && <Check size={17} aria-hidden />}
          {result && !success && (
            <button aria-label={t('dlg.close')} onClick={dismiss}><X size={17} /></button>
          )}
        </div>
        <div className="cleanup-track" role="progressbar" tabIndex={0}
          aria-label={title} aria-valuenow={percent} aria-description={detail ?? undefined}>
          <Matrix fraction={fraction} result={result} />
        </div>
      </div>
    </Modal>
  );
}
