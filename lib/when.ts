const format = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

/**
 * "12/16 13:05" in Taipei time. Node's ICU puts a thin space (U+2009)
 * between the date and the time where Chromium puts a plain one, and that
 * one character fails hydration (React error 418), so every space becomes plain.
 */
export function formatWhen(iso: string) {
  return format.format(new Date(iso)).replace(/\s/g, " ")
}
