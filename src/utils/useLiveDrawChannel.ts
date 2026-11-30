import { useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import {
  supabase,
  applyRealtimeChangeToCaches,
  refreshRecentDrawsInCache,
  isKnownBumperDrawDate,
  type RealtimeRowChange,
} from "../api/lotteryApi";
import { isLiveWindowNow, LIVE_WINDOW_RECHECK_MS } from "./liveWindow";
import { getSafeTodayISTDate } from "./formatters";

export type LiveTable = "draw_results" | "postponed_draws" | "lotteries";

export type LiveChange = RealtimeRowChange & { table: LiveTable };

export type LiveChannelStatus = "idle" | "connecting" | "connected" | "error" | "polling";

export interface UseLiveDrawChannelOptions {
  /** Short name used in the channel topic and logs, e.g. "home". */
  purpose: string;
  /** Tables to listen to (postgres_changes, all events, schema public). */
  tables: LiveTable[];
  /** Called for every change, after the shared API caches were patched / invalidated. */
  onChange: (change: LiveChange) => void;
  /**
   * Catch-up after a gap in which events may have been missed: called (at most once per
   * 10 s) when the channel (re)subscribes, and on app foreground if `resyncOnForeground`.
   */
  onResync?: () => void;
  /** Today's draw is a bumper draw (earlier live window). Defaults to the known bumper calendar. */
  isBumperDay?: boolean;
  /** Extra condition, e.g. "viewing today's draw". Defaults to true. */
  enabled?: boolean;
  /**
   * Never open a realtime socket: only poll onResync (~every 45-60 s) during the live window.
   * For screens that don't need instant updates, so the project's limited realtime connections
   * stay free for the live-result screens.
   */
  pollOnly?: boolean;
  /** Also call onResync whenever the app returns to the foreground (even when not focused). */
  resyncOnForeground?: boolean;
  onStatusChange?: (status: LiveChannelStatus) => void;
}

// A screen's own mount / foreground load counts as a sync: a resubscribe right after it is skipped.
const RESYNC_COALESCE_MS = 10_000;

// When Supabase refuses the socket (ConnectionRateLimitReached / too_many_connections at the
// draw-time peak), supabase-js keeps retrying and every retry is refused again. After this many
// failed joins the channel is removed (freeing the slot) and the screen polls instead.
const MAX_FAILED_JOINS = 2;
const REALTIME_BACKOFF_MS = 5 * 60_000;
const FALLBACK_POLL_MS = 45_000;
const FALLBACK_POLL_JITTER_MS = 15_000;

let channelSequence = 0;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Opens ONE realtime postgres_changes channel for a screen, only while it is useful:
 * the screen is focused, the app is in the foreground and the live draw window is open
 * (re-checked every minute). Otherwise the channel is removed, so idle users hold no
 * realtime connection. Each opened channel gets a unique topic.
 */
export const useLiveDrawChannel = ({
  purpose,
  tables,
  onChange,
  onResync,
  isBumperDay,
  enabled = true,
  pollOnly = false,
  resyncOnForeground = false,
  onStatusChange,
}: UseLiveDrawChannelOptions): LiveChannelStatus => {
  const isFocused = useIsFocused();
  const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === "active");
  const [status, setStatus] = useState<LiveChannelStatus>("idle");

  // Latest callbacks / inputs without re-opening the channel when they change.
  const latestRef = useRef({ onChange, onResync, onStatusChange, isBumperDay, resyncOnForeground });
  latestRef.current = { onChange, onResync, onStatusChange, isBumperDay, resyncOnForeground };

  const resolveIsBumperDay = (): boolean =>
    latestRef.current.isBumperDay ?? isKnownBumperDrawDate(getSafeTodayISTDate());

  const [isLiveWindow, setIsLiveWindow] = useState(() => isLiveWindowNow(resolveIsBumperDay()));
  const lastResyncAtRef = useRef(Date.now());
  const failedJoinsRef = useRef(0);
  // While set, realtime is skipped (quota full) and the screen polls onResync until this time.
  const [realtimeBlockedUntil, setRealtimeBlockedUntil] = useState(0);

  const updateStatus = (next: LiveChannelStatus): void => {
    setStatus(next);
    try {
      latestRef.current.onStatusChange?.(next);
    } catch (err: unknown) {
      console.warn(`[live:${purpose}] onStatusChange failed:`, errorMessage(err));
    }
  };

  const resync = async (reason: string, force = false): Promise<void> => {
    const now = Date.now();
    if (!force && now - lastResyncAtRef.current < RESYNC_COALESCE_MS) return;
    lastResyncAtRef.current = now;
    try {
      // Patch today's draws into the shared cache so the screen's reload sees missed events.
      await refreshRecentDrawsInCache(getSafeTodayISTDate());
      latestRef.current.onResync?.();
    } catch (err: unknown) {
      console.warn(`[live:${purpose}] resync (${reason}) failed:`, errorMessage(err));
    }
  };
  const resyncRef = useRef(resync);
  resyncRef.current = resync;

  // App foreground / background.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      const active = next === "active";
      setIsAppActive(active);
      if (!active) return;
      setIsLiveWindow(isLiveWindowNow(resolveIsBumperDay()));
      if (latestRef.current.resyncOnForeground) void resyncRef.current("foreground");
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live-window clock: only ticks while the screen could use a channel.
  useEffect(() => {
    if (!enabled || !isFocused || !isAppActive) return;
    const check = () => setIsLiveWindow(isLiveWindowNow(resolveIsBumperDay()));
    check();
    const timer = setInterval(check, LIVE_WINDOW_RECHECK_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, isFocused, isAppActive, isBumperDay]);

  const isLiveUseful = enabled && isFocused && isAppActive && isLiveWindow;
  const isRealtimeBlocked = realtimeBlockedUntil > 0;
  const shouldConnect = isLiveUseful && !isRealtimeBlocked && !pollOnly;
  const shouldPoll = isLiveUseful && (pollOnly || isRealtimeBlocked);

  // A refused socket that is no longer needed: the next live session tries realtime afresh.
  useEffect(() => {
    if (isRealtimeBlocked && !isLiveUseful) setRealtimeBlockedUntil(0);
  }, [isRealtimeBlocked, isLiveUseful]);

  // Polling: always for pollOnly screens, otherwise while realtime is refused (then the socket is
  // tried again after the backoff).
  useEffect(() => {
    if (!shouldPoll) return;
    updateStatus("polling");
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = (): void => {
      timer = setTimeout(() => {
        if (!pollOnly && Date.now() >= realtimeBlockedUntil) {
          setRealtimeBlockedUntil(0);
          return;
        }
        void resyncRef.current("poll", true);
        tick();
      }, FALLBACK_POLL_MS + Math.random() * FALLBACK_POLL_JITTER_MS);
    };
    // A refused socket may have missed changes: catch up now. Poll-only screens just loaded.
    if (!pollOnly) void resyncRef.current("poll", true);
    tick();
    return () => {
      if (timer) clearTimeout(timer);
      updateStatus("idle");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPoll, pollOnly, realtimeBlockedUntil]);
  const tablesKey = [...tables].sort().join(",");

  useEffect(() => {
    if (!shouldConnect) return;

    let disposed = false;
    channelSequence += 1;
    const topic = `live-${purpose}-${channelSequence}-${Date.now()}`;
    let channel = supabase.channel(topic);

    for (const table of tablesKey.split(",") as LiveTable[]) {
      channel = channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        (payload: RealtimePostgresChangesPayload<Record<string, any>>) => {
          if (disposed) return;
          const change: LiveChange = {
            eventType: payload.eventType,
            table,
            new: payload.new,
            old: payload.old,
            errors: payload.errors,
          };
          applyRealtimeChangeToCaches(change);
          try {
            latestRef.current.onChange(change);
          } catch (err: unknown) {
            console.warn(`[live:${purpose}] ${table} handler failed:`, errorMessage(err));
          }
        },
      );
    }

    updateStatus("connecting");
    channel.subscribe((state, err) => {
      if (disposed) return;
      if (state === "SUBSCRIBED") {
        failedJoinsRef.current = 0;
        updateStatus("connected");
        // (Re)joined after a gap (tab switch, background, reconnect): catch up once.
        void resyncRef.current("subscribed");
      } else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT") {
        console.warn(`[live:${purpose}] channel ${state}:`, err ? errorMessage(err) : "no details");
        failedJoinsRef.current += 1;
        if (failedJoinsRef.current >= MAX_FAILED_JOINS) {
          failedJoinsRef.current = 0;
          console.warn(`[live:${purpose}] realtime unavailable (likely connection quota); polling instead`);
          // Turning shouldConnect off runs the cleanup below, which removes the channel.
          setRealtimeBlockedUntil(Date.now() + REALTIME_BACKOFF_MS);
          return;
        }
        updateStatus("error");
      } else if (state === "CLOSED") {
        updateStatus("idle");
      }
    });

    return () => {
      disposed = true;
      updateStatus("idle");
      const remove = async (): Promise<void> => {
        try {
          await supabase.removeChannel(channel);
        } catch (err: unknown) {
          console.warn(`[live:${purpose}] removeChannel failed:`, errorMessage(err));
        }
      };
      void remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldConnect, purpose, tablesKey]);

  return status;
};
