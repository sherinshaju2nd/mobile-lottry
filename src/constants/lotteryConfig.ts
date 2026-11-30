/**
 * Centralized Single-Source-of-Truth Lottery & Timing Configuration for Mobile App
 * 
 * Changing values here automatically updates the entire Mobile Application:
 * - Countdown timers
 * - Hero tab default view & switch thresholds
 * - Polling start/stop windows
 * - Display badges and draw timings
 */

export interface TimingSetting {
  drawTimeDisplay: string;
  drawHour: number;
  drawMinute: number;
  switchThresholdHour: number;
  switchThresholdMinute: number;
  pollingStartHour: number;
  pollingStartMinute: number;
  pollingEndHour: number;
  pollingEndMinute: number;
}

export const LOTTERY_TIMING_CONFIG: {
  regular: TimingSetting;
  bumper: TimingSetting;
} = {
  regular: {
    drawTimeDisplay: "3:00 PM",
    drawHour: 15,
    drawMinute: 0,
    switchThresholdHour: 14,
    switchThresholdMinute: 45, // 2:45 PM IST
    // Live window: results stream 15:00-16:30 IST, plus a 5 min margin on both sides.
    pollingStartHour: 14,
    pollingStartMinute: 55, // 2:55 PM IST
    pollingEndHour: 16,
    pollingEndMinute: 35, // 4:35 PM IST
  },
  bumper: {
    drawTimeDisplay: "2:00 PM",
    drawHour: 14,
    drawMinute: 0,
    switchThresholdHour: 13,
    switchThresholdMinute: 45, // 1:45 PM IST (15 minutes before 2:00 PM draw)
    // Live window: results stream 14:00-16:30 IST, plus a 5 min margin on both sides.
    pollingStartHour: 13,
    pollingStartMinute: 55, // 1:55 PM IST
    pollingEndHour: 16,
    pollingEndMinute: 35, // 4:35 PM IST
  },
};

/** Get the timing configuration based on bumper status */
export function getLotteryTiming(isBumper: boolean): TimingSetting {
  return isBumper ? LOTTERY_TIMING_CONFIG.bumper : LOTTERY_TIMING_CONFIG.regular;
}

export interface ISTTimeParts {
  hours: number;
  minutes: number;
  seconds: number;
  totalMinutes: number;
  totalSeconds: number;
}

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

const toTimeParts = (hours: number, minutes: number, seconds: number): ISTTimeParts => ({
  hours,
  minutes,
  seconds,
  totalMinutes: hours * 60 + minutes,
  totalSeconds: hours * 3600 + minutes * 60 + seconds,
});

/** IST clock computed from the UTC epoch, so it is correct whatever the device timezone is. */
const getISTTimeFromEpoch = (date: Date): ISTTimeParts => {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return toTimeParts(ist.getUTCHours(), ist.getUTCMinutes(), ist.getUTCSeconds());
};

/**
 * Get IST current time components (hours are always 0-23).
 * Intl is used first; hourCycle "h23" avoids the "24:05" just-after-midnight output that
 * hour12: false gives on some engines. Any unusable Intl output (or an engine without Intl
 * timezone support) falls back to the fixed UTC+05:30 offset, never to device-local time.
 */
export const getISTTime = (date: Date = new Date()): ISTTimeParts => {
  try {
    const timeStr = date.toLocaleTimeString("en-GB", {
      timeZone: "Asia/Kolkata",
      hourCycle: "h23",
    });
    const [hours, minutes, seconds = 0] = timeStr.split(":").map((part) => parseInt(part, 10));
    const isValid =
      [hours, minutes, seconds].every((n) => Number.isFinite(n)) && hours <= 23 && minutes <= 59;
    return isValid ? toTimeParts(hours, minutes, seconds) : getISTTimeFromEpoch(date);
  } catch (err: unknown) {
    console.warn(
      "[getISTTime] Intl time formatting failed, using fixed UTC+05:30 offset:",
      err instanceof Error ? err.message : String(err),
    );
    return getISTTimeFromEpoch(date);
  }
};

/** Check if current time is before the hero tab switch threshold */
export function getIsBeforeSwitchTime(isBumper: boolean, date: Date = new Date()): boolean {
  const timing = getLotteryTiming(isBumper);
  const { totalMinutes } = getISTTime(date);
  const thresholdMinutes = timing.switchThresholdHour * 60 + timing.switchThresholdMinute;
  return totalMinutes < thresholdMinutes;
}

/** Check if current time is after or at the official draw commencement time */
export function getIsAfterDrawTime(isBumper: boolean, date: Date = new Date()): boolean {
  const timing = getLotteryTiming(isBumper);
  const { totalMinutes } = getISTTime(date);
  const drawMinutes = timing.drawHour * 60 + timing.drawMinute;
  return totalMinutes >= drawMinutes;
}

/** Check if current time is within the active live draw & polling window */
export function getIsPollingWindow(isBumper: boolean, date: Date = new Date()): boolean {
  const timing = getLotteryTiming(isBumper);
  const { totalMinutes } = getISTTime(date);
  const startMins = timing.pollingStartHour * 60 + timing.pollingStartMinute;
  const endMins = timing.pollingEndHour * 60 + timing.pollingEndMinute;
  return totalMinutes >= startMins && totalMinutes < endMins;
}

/** Calculate high-precision countdown to the draw */
export function calculateDrawCountdown(
  isBumper: boolean,
  date: Date = new Date()
): {
  hours: number;
  minutes: number;
  seconds: number;
  isDrawPassed: boolean;
} {
  const timing = getLotteryTiming(isBumper);
  const { totalSeconds } = getISTTime(date);
  const targetTotalSeconds = timing.drawHour * 3600 + timing.drawMinute * 60;
  const diffSeconds = targetTotalSeconds - totalSeconds;

  if (diffSeconds <= 0) {
    return { hours: 0, minutes: 0, seconds: 0, isDrawPassed: true };
  }

  return {
    hours: Math.floor(diffSeconds / 3600),
    minutes: Math.floor((diffSeconds % 3600) / 60),
    seconds: diffSeconds % 60,
    isDrawPassed: false,
  };
}

/** Get draw time display string with fallback */
export function getDrawTimeDisplay(isBumper: boolean, customTime?: string): string {
  if (customTime && customTime.trim()) return customTime.trim();
  return getLotteryTiming(isBumper).drawTimeDisplay;
}
