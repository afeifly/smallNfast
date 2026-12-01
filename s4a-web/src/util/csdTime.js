// CSD timestamps encode local clock fields as if they were UTC.
export function rtcLongToTime(rawMs) {
  return rawMs + new Date(rawMs).getTimezoneOffset() * 60000;
}

export function timeToRtcLong(timeMs) {
  const dayMs = 86400000;
  const offsets = new Set([timeMs, timeMs - dayMs, timeMs + dayMs]
    .map(ms => new Date(ms).getTimezoneOffset()));
  for (const offset of offsets) {
    const rawMs = timeMs - offset * 60000;
    if (rtcLongToTime(rawMs) === timeMs) return rawMs;
  }
  throw new RangeError('Time cannot be represented as a CSD RTC timestamp in the current time zone');
}
