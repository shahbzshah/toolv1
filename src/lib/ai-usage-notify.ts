/**
 * Tell the header quota pill (QuotaIndicator) that AI usage changed. The pill
 * listens for the "tt:ai-usage" window event, so any page that just finished
 * an AI call can refresh it without a reload.
 */
export function notifyAiUsage(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event("tt:ai-usage"));
  } catch {
    /* ignore */
  }
}
