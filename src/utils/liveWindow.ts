import { getIsPollingWindow } from "../constants/lotteryConfig";

/**
 * Kerala lottery results only change on draw days while the draw is being published:
 * bumper days 14:00-16:30 IST, weekly days 15:00-16:30 IST. The windows (with a 5 minute
 * margin: bumper 13:55-16:35, weekly 14:55-16:35) live in LOTTERY_TIMING_CONFIG so the
 * live UI pill and the realtime connection always agree.
 *
 * Uses IST derived from the UTC epoch, so it is correct whatever the device timezone is.
 */
export const isLiveWindowNow = (isBumperDay: boolean, now: Date = new Date()): boolean =>
  getIsPollingWindow(isBumperDay, now);

/** How often screens re-check whether the live window opened or closed. */
export const LIVE_WINDOW_RECHECK_MS = 60_000;
