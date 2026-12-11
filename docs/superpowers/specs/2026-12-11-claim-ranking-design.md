# Smart "Rounds to claim" ranking (2026-12-11)

The user asked to keep and improve "Rounds to claim", with "a smart ranking system configurable by the manager. Big
tippers/VIPs first then people who have been waiting the longest."

## The rule: a bounded head start

A plain "VIPs first" sort starves everyone else on a busy night. Each guest who is a VIP or a big tipper instead gets a
**head start of a few minutes**. The list is sorted as if those guests had ordered that many minutes earlier.

- **Explainable.** A bartender can see why someone is on top ("VIP +5 min"). One rule covers it: big tip or VIP moves you up
  a few minutes.
- **No starvation by design.** A head start is capped (VIP at most 15 min, tip at most 10 min). A guest who has waited
  longer than that beyond a VIP is always ahead of them. Nobody can be skipped forever.
- **First come, first served is still the base.** Without a head start, the guest who has waited longest is on top.

Score = `createdAt − headStart`, sorted ascending; ties go to the earlier order. The head starts add up, so a VIP who tips
big gets both.

## Manager settings (per bar, Preferences → "Rounds to claim")

| Setting | Values | Default |
| --- | --- | --- |
| `claimRanking` | `smart` (head starts) or `fifo` (pure first come, first served) | `smart` |
| `vipHeadStart` | 0–15 minutes | 5 |
| `tipHeadStart` | 0–10 minutes | 2 |
| `bigTipBps` | tip at or above this counts as big: 1500–5000 bps | 2500 (25%) |

These are enforced on the server like every other venue setting: validated, recorded in the event journal and
`configuration_updated`.

## VIPs

A manager marks a guest as a VIP **at their own bar** from that guest's order. Unmarking happens there or from the VIP list in
Preferences.
- The server checks that the guest has ordered at that bar, so a manager can't mark an arbitrary id.
- The list is per bar (`venue_vips`), so a VIP at O’Connor’s is nobody special at Fitzpatrick’s.
- Marking and unmarking are journaled.

## Who sees what

- Staff lists (bartender, manager) carry `queue: { position, headStartMinutes, reasons }` on each waiting order and `vip` on
  every order. The ranking is computed on the server, so every bartender's phone shows the same order.
- Guests never see their rank, their VIP flag or anyone else's.
- Ranking only changes the order of the list. It never touches payment, ownership or claim rules: any bartender can still
  claim any waiting order.

## Tests

- **Domain.** Head starts order the list; a long-waiting guest overtakes a VIP once past the cap; `fifo` ignores head starts.
- **Domain.** A VIP is per bar; marking a guest who never ordered here is refused; bartenders can't mark VIPs.
- **Domain.** Guest views carry no `queue` or `vip`.
- **Browser.** The manager marks a VIP and the bartender's "Rounds to claim" shows that guest first with a "VIP" chip.
