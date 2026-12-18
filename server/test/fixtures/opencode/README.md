# OpenCode usage fixture captures

Captured on 2026-12-19 from the live local OpenCode server.

URLs:

1. `GET /api/session?limit=2`
2. `GET /api/model`
3. `GET /api/session/{id}/message?limit=5`

The three files are trimmed copies of the real responses: nesting and keys
verbatim, content trimmed. Message text and parts are dropped, ids, paths,
titles and cursors are shortened, and the paging cursors are set to null so
each file is one page. Token counts and model prices are the captured concrete
values.

Confirmed field paths:

- Session item: `id`, `agent`, `model.id` (nested `{ id, providerID, variant }`
  when present), `tokens.{input,output,reasoning,cache.read,cache.write}`,
  `location.directory`, `time.updated` (epoch ms), `outcome`.
- Model item: `id` and `cost` (an array of tier objects; this fixture has one
  tier per model). The base tier carries `input`, `output` and `cache.read`
  prices per 1M tokens: muse-ember-1.1 is 0.07 / 0.35 / 0.002 and
  deepseek-v4.1-flash is 0.15 / 0.6 / 0.003.
- Session message item: assistant messages carry `tokens`, `model.id` and
  `time.created` (epoch ms); user messages carry `time.created` only and no
  `tokens` or `model`.
