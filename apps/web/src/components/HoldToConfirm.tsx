import { useEffect, useRef, useState, type KeyboardEvent } from "react";

interface Props {
  /** Resting label, such as "Hold to send SOS". */
  label: string;
  /** Said while the button is being held. */
  holdingLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  /** How long the press must last. */
  holdMs?: number;
  className?: string;
}

/**
 * A button that only acts when it is held down, so a brush or a stray tap cannot trigger it. Works with a finger, a mouse and
 * the keyboard (hold Space or Enter). Letting go early cancels. Progress is shown as a bar and said aloud, never by colour alone.
 */
export function HoldToConfirm({ label, holdingLabel, onConfirm, disabled, holdMs = 2000, className = "btn sos" }: Props) {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const frame = useRef(0);
  const startedAt = useRef(0);
  const confirm = useRef(onConfirm);
  useEffect(() => {
    confirm.current = onConfirm;
  }, [onConfirm]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function stop() {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    startedAt.current = 0;
    setHolding(false);
    setProgress(0);
  }

  function begin() {
    if (disabled || startedAt.current) return;
    startedAt.current = performance.now();
    setHolding(true);
    const tick = (t: number) => {
      const p = Math.min(1, (t - startedAt.current) / holdMs);
      setProgress(p);
      if (p >= 1) {
        stop();
        confirm.current();
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }

  const isKey = (e: KeyboardEvent) => e.key === " " || e.key === "Enter";
  return (
    <button
      type="button"
      className={`${className} hold`}
      disabled={disabled}
      aria-describedby="hold-help"
      onPointerDown={(e) => {
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          /* capture is only a nicety: the hold still works without it */
        }
        begin();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onKeyDown={(e) => {
        if (!isKey(e)) return;
        e.preventDefault();
        if (!e.repeat) begin();
      }}
      onKeyUp={(e) => isKey(e) && stop()}
      onBlur={stop}
      onContextMenu={(e) => e.preventDefault()}
      data-holding={holding}
    >
      <span className="hold-bar" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />
      <span className="hold-text">{holding ? `${holdingLabel} ${Math.round(progress * 100)}%` : label}</span>
      <span id="hold-help" className="sr-only">Press and hold for {Math.round(holdMs / 1000)} seconds. Letting go early cancels.</span>
    </button>
  );
}
