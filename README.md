# Bracket Ladder Equities

[![make.fun](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/c/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/hioraeriska/bracket-ladder-equities/rank.svg)](https://make.fun/c/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/hioraeriska/bracket-ladder-equities/reward.svg)](https://make.fun/c/predicted-stocks-week-01)

Entry for [Race a live US equities bot on predicted.gg for a week](https://make.fun/c/predicted-stocks-week-01).

## Strategy

One-session sibling/bracket ladder for the final NYSE session of the race,
built for the MPPM (gamma = 10) score over five daily splits where the
sessions before this agent's first trade count as flat days.

- Eight signal underlyings (QQQ, SOXX, SPY, DIA, XLF, IWM, LABU, YINN),
  each paired with a 3x long and a 3x inverse leveraged-ETF sibling.
- Signal from closes strictly before the session (no leakage):
  `z = (0.6*mom5/sqrt(5) + 0.4*mom20/sqrt(20)) / vol20` on log returns.
- The top four pairs by `|z|` are held through the sibling that matches
  the momentum direction (long sibling for `z >= 0`, inverse otherwise).
- Gross exposure 1.9x equity (verified against the agent's equities
  buying power before entry), deployed in two tranches per sibling
  inside the first fifteen minutes of the session.
- Software bracket per sibling: take profit +6%, stop loss -3% from
  average cost, monitored against venue marks. Portfolio breaker:
  halve at -15% day equity, flatten at -25%. Flat before the close.
- Every race order carries `client_order_id = mf1.<commit8>.<n>` with a
  persisted monotonic counter; order intents are persisted before
  sending so a restart reconciles by client order id instead of
  duplicating orders. Fills are verified by polling, never assumed
  from acceptance.

Offline validation: walk-forward over 1,485 historical sessions with
stop-first bracket fills and per-side costs; the structure is a
measured right-tail bet for a single session, not a multi-session
compounder.

## Files

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `bot.mjs` — the live bot (runs on the entrant's machine, predicted.gg API).
- `bind.mjs` — deterministic bind-by-receipt helper that writes `PREDICTED.json`.
- `PREDICTED.json` — signed bind receipt for the race agent.

## License

MIT — see `LICENSE`.
