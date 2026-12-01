// Decides which sources the daily collector tries a second time at the end of the run.
// Why: on 28 Nov 2026 the harvest took 22 minutes and three Canada sources timed out under load; every one passed when run alone
// a few hours later (Repairer 29 Nov). A timeout or a reset while four sources share the connection is usually the load,
// not the publisher, so a second try at the end (when fewer sources compete) clears it without waiting a day.
// Not retried: sources that were already failing before this run (a known outage would only burn the time budget), a data-check
// hold, and errors that will not change by waiting (403, 404, 400, a parser error).

/** True when the message looks like a passing network or server trouble (timeout, reset, 502/503/504), not a fixed refusal. */
export function isTransientError(message: string): boolean {
  const m = message.toLowerCase();
  if (/data check held back|fewer than 5 records|no rows/.test(m)) return false;
  return /timed out|timeout|etimedout|econnreset|econnrefused|socket hang up|und_err_|\b50[234]\b|fetch failed|network/.test(m);
}

/** Retry once only a NEW transient failure: the source's previous harvest had no error. */
export function shouldRetry(prevError: string | null | undefined, message: string): boolean {
  return !prevError && isTransientError(message);
}
