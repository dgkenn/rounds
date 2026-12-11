// "Rounds to claim" order (docs/superpowers/specs/2026-12-11-claim-ranking-design.md).
// First come, first served, with a bounded head start for VIPs and big tippers: the list is sorted as if those guests had
// ordered a few minutes earlier. The head start is capped, so anyone who has waited longer than that beyond a VIP is still
// ahead of them, and nobody is skipped forever. Ranking orders the list only; it never changes who may claim what.

export const rankingDefaults = Object.freeze({ claimRanking: 'smart', vipHeadStart: 5, tipHeadStart: 2, bigTipBps: 2500 });
export const rankingLimits = Object.freeze({ vipHeadStart: 15, tipHeadStart: 10, bigTipBps: [1500, 5000] });
const minute = 60 * 1000;

// orders: [{ id, createdAt, tipBps, vip }]. Returns Map id → { position, headStartMinutes, reasons }.
export function rankWaiting(orders, settings = rankingDefaults) {
  const smart = settings.claimRanking !== 'fifo';
  const scored = orders.map((order) => {
    const reasons = [];
    let headStartMinutes = 0;
    if (smart && order.vip && settings.vipHeadStart > 0) { reasons.push('vip'); headStartMinutes += settings.vipHeadStart; }
    if (smart && order.tipBps >= settings.bigTipBps && settings.tipHeadStart > 0) { reasons.push('big-tip'); headStartMinutes += settings.tipHeadStart; }
    return { id: order.id, createdAt: order.createdAt, score: order.createdAt - headStartMinutes * minute, headStartMinutes, reasons };
  });
  scored.sort((a, b) => a.score - b.score || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return new Map(scored.map((entry, index) => [entry.id, { position: index + 1, headStartMinutes: entry.headStartMinutes, reasons: entry.reasons }]));
}
