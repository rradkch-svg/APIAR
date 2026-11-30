"use client";

import React, { useEffect, useState } from "react";
import { useRealtime } from "./RealtimeProvider";
import { getCampusClockSnapshot } from "@/lib/time/campus-clock";

/**
 * Authentic iPhone-style top status bar showing the live Campus Clock (HH:MM)
 * that the entire simulation (slots, online/sleeping personas, posts, DMs) obeys.
 */
export function IosStatusBar() {
  const { me } = useRealtime();
  const offsetMinutes = me?.user?.clock_offset_minutes ?? 0;
  const currentDay = me?.user?.current_day ?? 1;

  const [nowMs, setNowMs] = useState<number | null>(null);

  useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 5_000);
    return () => clearInterval(id);
  }, []);

  const snap = nowMs !== null ? getCampusClockSnapshot(offsetMinutes, currentDay, nowMs) : null;

  return (
    <div
      aria-label="Status bar"
      className="sticky top-0 z-40 flex h-[38px] w-full shrink-0 select-none items-center justify-between bg-[#0D0E12]/95 px-5 backdrop-blur-md"
    >
      {/* Left: iPhone Clock + subtle Day badge */}
      <div className="flex min-w-[92px] items-center gap-1.5">
        <span
          data-testid="ios-clock"
          className="text-[14px] font-semibold tracking-[-0.02em] tabular-nums text-white"
        >
          {snap ? snap.hhmm : "--:--"}
        </span>
        {me?.user && snap && (
          <span
            title={`Day ${snap.day} · ${snap.slotMeta.label}`}
            className="rounded-full bg-white/[0.08] px-1.5 py-[1px] text-[10px] font-medium text-[#A1A1AA]"
          >
            D{snap.day}
          </span>
        )}
      </div>

      {/* Center: Subtle Dynamic Island */}
      <div
        aria-hidden="true"
        className="h-[22px] w-[88px] rounded-full border border-white/[0.06] bg-black shadow-inner"
      />

      {/* Right: Cellular signal, Wi-Fi, Battery */}
      <div className="flex min-w-[92px] items-center justify-end gap-1.5 text-white" aria-hidden="true">
        {/* Signal bars */}
        <svg width="16" height="11" viewBox="0 0 16 11" fill="currentColor">
          <rect x="0" y="7" width="2.5" height="4" rx="0.8" />
          <rect x="4" y="5" width="2.5" height="6" rx="0.8" />
          <rect x="8" y="2.5" width="2.5" height="8.5" rx="0.8" />
          <rect x="12" y="0" width="2.5" height="11" rx="0.8" />
        </svg>

        {/* Wi-Fi */}
        <svg width="14" height="11" viewBox="0 0 16 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M1.5 4.2C5.2 0.9 10.8 0.9 14.5 4.2" />
          <path d="M4.2 7.1C6.4 5.1 9.6 5.1 11.8 7.1" />
          <circle cx="8" cy="10.2" r="1.2" fill="currentColor" stroke="none" />
        </svg>

        {/* Battery */}
        <div className="flex items-center gap-[1.5px]">
          <div className="flex h-[11px] w-[22px] items-center rounded-[3.5px] border border-white/50 p-[1.5px]">
            <div className="h-full w-[82%] rounded-[1.5px] bg-white" />
          </div>
          <div className="h-[4px] w-[1.5px] rounded-r-full bg-white/50" />
        </div>
      </div>
    </div>
  );
}
