"use client";

import { useEffect, useState } from "react";

/**
 * The "you are here" line down the board. Only rendered when the board is
 * showing today, and re-read once a minute — a second-accurate line would
 * repaint sixty times more often for no benefit anyone can see.
 */
export function NowLine({
  windowStart,
  windowEnd,
  pxPerMinute,
  leftOffsetPx,
  timeZone,
}: {
  windowStart: number;
  windowEnd: number;
  pxPerMinute: number;
  leftOffsetPx: number;
  /** The board's minutes are in this zone, not the browser's. */
  timeZone: string;
}) {
  const [minute, setMinute] = useState<number | null>(null);

  useEffect(() => {
    const read = () => setMinute(minuteOfDay(new Date(), timeZone));
    read();
    const timer = setInterval(read, 60_000);
    return () => clearInterval(timer);
  }, [timeZone]);

  // Rendered on the client only, so the server and client cannot disagree about
  // what time it is during hydration.
  if (minute === null || minute < windowStart || minute > windowEnd) return null;

  return (
    <div
      className="board-now"
      style={{ left: leftOffsetPx + (minute - windowStart) * pxPerMinute }}
      aria-hidden="true"
    />
  );
}

/** Minutes since midnight in the given zone, which may not be the browser's. */
function minuteOfDay(moment: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(moment);
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? NaN);
    const minute = Number(parts.find((p) => p.type === "minute")?.value ?? NaN);
    if (Number.isFinite(hour) && Number.isFinite(minute)) return hour * 60 + minute;
  } catch {
    // An unknown zone name falls through to local time.
  }
  return moment.getHours() * 60 + moment.getMinutes();
}
