# Vantan Chess
Тренажёр с несколькими открытыми профилями Chess.com. Рапид и блиц разбираются отдельно по запросу в браузере. Результаты хранятся в IndexedDB. Для vantanww также доступен готовый архив рапида 10+0 и блица без Pegasonik, обновляемый через GitHub Actions каждые три часа.

Личные ссылки подключают отдельное хранилище решённых задач в Cloudflare Worker. Ник определяет набор партий, ключ ссылки определяет владельца прогресса. Не передавайте личные ссылки другим людям. Удаление профиля из списка сохраняет его прогресс.

В проекте используются Lila Puzzle (адаптация moveTest, control, path и настроек доски), Chessground, Stockfish.js 19 Lite, chess.js, фигуры Cburnett и звук хода Lichess Standard. Ссылки и лицензии в index.html. Исходники [Lila](https://github.com/lichess-org/lila/tree/f2f1da8929), [Stockfish.js](https://github.com/nmrugg/stockfish.js), [Chessground](https://github.com/lichess-org/chessground).
