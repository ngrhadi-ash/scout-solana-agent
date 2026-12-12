# Screenshots and demo video

Captured on 12 December 2026 with **live** CoinGecko Analyst data (badge
shows “Live · CoinGecko”, no demo banner), viewport 1600×1000:

1. `screenshot-daily-brief.png` — `?ask=daily-brief`. The brief sampled 40
   long-tail pools (megafilter volume slices $5k–$100k and $100–$5k) with
   $2.09M total 24h volume; 5 new pools passed the health screen. The
   execution trace shows both `megafilter_slice` calls and
   `fetch_new_pools`, 20 records each.
2. `screenshot-due-diligence.png` — `?ask=due-diligence` (BONK). Price
   $0.00000188, $1.25M total pool liquidity, $246.8k 24h volume across 20
   pools, FDV/market cap $165.85M, and the risk-flag section reporting
   that no flags triggered. Sources cite the search/token/token-pools
   endpoints with fetch times.
3. `screenshot-new-pools.png` — `?ask=new-pools` (“Scout new pools with at
   least $5k liquidity”), with BONK on the watchlist. Of the 20 newest
   Solana pools, 2 passed the risk screen (DEPTH/SOL, $12.5k liquidity;
   ADAM/SOL, $10.6k) and 18 were rejected with reasons. The CoinGecko
   attribution footer is visible.

`demo.mp4` (1920×1080, 79 seconds) is a captioned slideshow of these
three screenshots with slow zooms and crossfades.

## How to recapture

1. Put a real `COINGECKO_API_KEY` in `.env` (never commit it), run
   `npm start`, and open http://localhost:3000.
2. Confirm the badge reads “Live · CoinGecko” and no demo banner shows.
3. At a 1600×1000 viewport, open each deep link — `?ask=daily-brief`,
   `?ask=due-diligence`, `?ask=new-pools` — wait for the memo and trace
   to render, then screenshot. A slight browser zoom-out (about
   62–66%) fits the question, memo, trace and watchlist in one frame.
4. Check before committing: text readable and not cut off mid-line,
   “Live · CoinGecko” badge visible, figures plausible, and no API key
   anywhere in frame.
5. Rebuild the video from the three screenshots (slow zoom/crossfade,
   English captions, ≤ 3 minutes, 1920×1080) as `docs/demo.mp4`, and
   update the capture notes above with the new figures.
