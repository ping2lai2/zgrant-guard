# Задачи

Статусы: `todo` · `ready` · `in-progress` · `review` · `done` · `cut`. Orca Run: `run_3c48ee397f94`.
Каждая задача выполняется в своём дочернем worktree от указанного базового SHA. Пути не пересекаются.

| ID | Задача | Исполнитель | Пути (только эти) | База / зависит от | Приёмка | Статус |
|---|---|---|---|---|---|---|
| R1 | Исследование: кошельки testnet, ZIP-321, краны, библиотеки, аналоги | Codex | только чтение | — | Отчёт с источниками | done (`task_0a6cfd69c0d9`) |
| R2 | Критика плана | Codex | только чтение | R1 | 4 High и 2 Medium учтены, см. DECISIONS D-19…D-24 | done (`task_e8a62a880205`) |
| W0 | Ссылка ZIP-321 с memo в Zingo PC 3.1.1-210 (testnet) | Евгений | — | R1 | Экран Send показывает 0.01 и memo `ZGG1;…` | ready (ссылка собрана) |
| T0 | Каркас: pnpm, `zip321` + ESM-декодер, зависимости, Vitest, `types.ts` с сигнатурами, `canon.ts`, `validate.ts`, фикстуры | Opus | весь репозиторий | утверждение | Тесты `zip321` (27, `node:test`) и `canon`/`validate` зелёные; Orchard UA распознаётся в Node, `vite dev` и `vite build` | done |
| T1 | `sign`, `quorum`, `diff` | dsh | `packages/core/src/{sign,quorum,diff}.ts`, `packages/core/test/{sign,quorum,diff}.test.ts` | T0 | Тесты 1–7; плюс: ключ не того участника, подпись hex-строки отклонена, поздний самоотвод → новые правила обнуляют голоса, два самоотвода → `unreachable`, правка memo → 0 голосов, `equivocation` + `conflict` | done (`e4c4f16` + правки `a17a4d4`) |
| T2 | `paymentMemo`, `buildRequest`, `reconcile`, `checkWalletMemo` | antigravity | `packages/core/src/payment.ts`, `packages/core/test/payment.test.ts` | T0 | Тесты 8, 9, 16. `reconcile` требует ноль issues, ровно один платёж с индексом 0, только `address`/`amount`/`memo`, точный адрес, сумму BigInt и полный memo. Отказ: пустой сегмент, дубль `amount`, `label`/`message`/`req-`, сумма ±1 zat, 9-й знак после запятой, переполнение, другая сеть, нет Orchard, изменён текст memo при том же отпечатке. Граница memo: 511/512 байт с многобайтовыми символами | done (`d941fd1` + правки `c1e136c`) |
| T5a | Ревью T1 + T2 | Codex | только чтение | T1, T2 | Нет открытых Critical/High | done (`ctx_d65f2989f97c`: 0 Critical/High, 2 Medium, 2 Low → авторам) |
| M1 | Слияние T1 + T2, SHA для этапа 3 | Opus | — | T5a | `pnpm test` зелёный | done (`c615959`, 27 + 48 тестов зелёные) |
| T3 | `journal`, `bundle`, `cli/zgg.ts` (`verify`, `sign`, `demo-keys`) | dsh | `packages/core/src/{journal,bundle}.ts`, их тесты, `cli/**` | M1 | Тесты 11–15; инварианты ARCHITECTURE §5; код 2 на порчу последней записи; код 1 на структурно целый пакет с чужим URI; `--expect-rules` | done (`8696807` + правки `980dba8`) |
| T4 | Одностраничный веб: комиссия, казначей, проверка memo, QR, разница, статусы, баннер | antigravity | `apps/web/**` | M1; заглушки по `types.ts`, приёмка после слияния T3 | Сценарий ТЗ §9 руками; перезагрузка после `request-opened` → «требуется сверка»; запись в журнал до показа QR | done (`a390a39` + правки `a0cf5f3`) |
| I1 | Слияние T3, T4, генерация пакетов-фикстур, `pnpm test`, `zgg verify` 0/1/2 | Opus | корень, `fixtures/demo/bundle.*` | T3, T4 | Всё зелёное на объединённом SHA | done (`a8d246d`, verify 0/0/1/2) |
| T5b | Ревью объединённого диффа | Codex | только чтение | I1 | Нет открытых Critical/High | done (2 раунда: T3 — 1 High исправлен; веб — 2 High исправлены, перепроверка без новых High; остаточная гонка вкладок описана в README) |
| R3 | Полное ревью приложения после заморозки | Codex | только чтение | `6e1ab13` | Нет открытых Critical/High | done (Run `run_3f3458384556`, `task_fa55a741dd3a`: 3 High, 5 Medium, 2 Low) |
| F1 | Исправления R3/R4 в ядре и CLI: строгие ключи ed25519 (без ZIP-215), голоса только текущего периода правил, `reconcile` при воспроизведении запроса, строгий UTF-8, вывод при порче, ссылки на отсутствующие версии | dsh | `packages/core/**`, `cli/**` | `6e1ab13` | Тесты, verify 0/0/1/2 | done (`205ff36`, `2a073d4`) |
| F2 | Исправления R3/R4/R5 в вебе: импорт только как продолжение журнала, head в хранилище, CAS-запись по снимку, сверка до QR, подпись только при текущих правилах, старый формат и резервная копия | antigravity | `apps/web/**` | `6e1ab13` | Тесты, `check:web` | done (`309d5f6`, `26ee947`, `92c26c5`) |
| R4/R5 | Повторное и финальное ревью | Codex | только чтение | `bb27dac`, `8a73a03` | Нет открытых Critical/High/Medium | done (R4: все R3 закрыты, 3 Medium + 2 Low; R5: все R4 закрыты, 1 Low исправлен) |
| W1 | Платёж 0,01 TAZ и проверка memo | Евгений | — | I1, TAZ | «memo соответствует решению» на реальном memo | todo (по желанию) |
| I2 | README, `docs/manual-test-plan.ru.md`, чистый клон, SHA | Opus | `README.md`, `docs/` | T5b | Запуск одной командой из чистого клона | done (README, LICENSE, ручной план; чистый клон зелёный) |
| V1 | Ролик и подача | Евгений | — | I2 | Ролик ≤ 3 мин, подтверждение подачи | todo |

## Общие правила (вставляются в каждое задание)

- Менять только назначенные пути и только в назначенном worktree. `types.ts`, `canon.ts`, `validate.ts`, `package.json` и lockfile не трогать; изменения — через Opus.
- Новые зависимости не добавлять.
- `core` без API Node, без `window` и без `Date.now()` внутри функций. Импорты с явным `.ts`, типы — через `import type`.
- Только testnet и выдуманные данные.
- Запустить `pnpm test` и `pnpm typecheck`, указать в отчёте точные команды и результат. Закоммитить в своём worktree; не сливать и не пушить.
- Отчёт на английском, 50–150 слов, в формате `AGENTS.md`. Затем отправить сигнал Orca `worker_done`.
