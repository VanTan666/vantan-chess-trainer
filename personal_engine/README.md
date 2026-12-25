# Public personal progress pipeline
This pipeline is independent of the legacy trainer archive. It scans the public Chess.com archives for vantanww and only publishes completed, standard, rated rapid games. Pegasonik is excluded. No account keys, cookies, credentials, private progress, raw PGNs, or full move analyses are stored in the published file. Batch game URLs are public identifiers, retained solely so retries and late archive entries cannot count a game twice.

The immutable baseline is the Dec 25, 2026 study: 100 clean rated rapid games ending at game 190739256484, end timestamp 1798186933 UTC. 812 rating, 3765 own moves, ACPL 56.16, 269 large errors (7.14 per 100 own moves), 48 wins from 74 games with an engine position at +3 or better from ply 21 onward (64.86%). The archive snapshot contains only the baseline URL at the exact cutoff timestamp.

A normal GitHub Actions run (Ubuntu x86_64):
```sh
python3 -m pip install chess==1.11.2
python3 -m unittest -v personal_analysis_test
python3 personal_analysis.py --install-engine "$RUNNER_TEMP/personal-stockfish" --workers 2
```
The installer runs only when a full batch is available. It downloads the official Debian Stockfish package by exact URL, checks the package and extracted binary SHA-256, and asserts the exact UCI engine name. Ubuntu 24.04's newer libc/libstdc++ meet the package binary's requirements; actual CI execution should be verified before trusting publication. The Debian package is named 17-1 but its executable identifies as Stockfish 17.1 and is identical by SHA-256 to the engine used in the original baseline. The package can also be installed separately, then passed as `--stockfish PATH`. No silent fallback to a newer/different version is permitted.

Default one 50-game batch per invocation; `--max-batches 2` etc. can be used if the runner has time. `--check-only` performs a read-only API fetch and plan without generating exercises or writing state. All months since the baseline month are scanned sequentially to safely accept late data, including duplicate end timestamps. A failure in a relevant archive aborts rather than guessing or skipping the month. Stable batch identity derives from the exact game URL list. A newly backfilled game later than the baseline but older than an already published batch is considered in the next available batch; each new batch itself is chronological within currently known games. State is replaced atomically only after each full successful batch; a retry after failure can pick up remaining games.

Research metrics: before/after each own move, separate 40,000-node searches, 1 thread/16 MB hash per game, scores clipped ±1000 cp, mate mapped ±1000. ACPL is the mean of max(0,before−after). Gross blunder is ≥200 cp. Conversion is a game-level win after any own position with pre-move score ≥300 at ply ≥21, not a Chess.com accuracy statistic. If no qualifying positions exist, conversion is null. The exercise validator is separate (120,000 nodes, up to 4 principal variations); includes near-equal verified first moves (within 50cp of leading candidate) and forced mating alternatives where supported, and omits the played move and ambiguous solutions. Search is finite, not proof of all equally strong moves.

Refs: https://www.chess.com/news/view/published-data-api · https://stockfishchess.org/blog/2025/stockfish-17-1/
