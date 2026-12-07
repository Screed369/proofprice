// Reads the live inputs for /trust (registry, the library that ships with the deployment, the usage meter) and builds the view.
// Kept apart from lib/site/trust.ts so that file stays pure and cheap to test.

import { readMeta } from "../library/store";
import { buildToolSpecs } from "../mcp-tools";
import { SOURCE_PLUGINS } from "../registry";
import { usageReport } from "../usage";
import type { UsageReport } from "../usage";
import { buildTrustView, ERROR_WINDOW_DAYS } from "./trust";
import type { TrustInput, TrustSource, TrustView } from "./trust";

export function trustSources(): TrustSource[] {
  return SOURCE_PLUGINS.map((s) => ({
    id: s.info.id,
    collected: !!s.harvest,
    canAnswerFromCopy: !!s.harvest && !!s.historyKey,
    staleMaxDays: s.staleMaxDays,
    licence: s.info.licence,
    priceType: s.info.price_type,
    library: s.harvest ? readMeta(s.info.id) : null,
  }));
}

export function toolCount(): number | null {
  try {
    const n = buildToolSpecs().length;
    return n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** The last 7 days of usage counts, read with a time limit; null when they cannot be read. */
export async function readWeekUsage(now: Date): Promise<UsageReport | null> {
  try {
    return await Promise.race([
      usageReport(now, undefined, undefined, { days: ERROR_WINDOW_DAYS, compactBudgetMs: 3000 }),
      new Promise<null>((r) => setTimeout(() => r(null), 8000)),
    ]);
  } catch {
    return null;
  }
}

export async function liveTrustView(now: Date = new Date()): Promise<TrustView> {
  const input: TrustInput = { now, toolCount: toolCount(), sources: trustSources(), usage: await readWeekUsage(now) };
  return buildTrustView(input);
}
