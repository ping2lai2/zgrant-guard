# Ролик ZGrant Guard — план и текст

Длительность **≤ 3:00**, цель — 2:45. Закадровый текст на английском (жюри международное), около 380 слов, это примерно 2:40 при спокойном темпе. Режиссёрские пометки на русском. Сценарий повторяет шаг 3 из `docs/manual-test-plan.ru.md`.

**Нельзя в кадре:** реальные ключи и кошельки с деньгами, твоё имя пользователя в приглашении терминала, личные вкладки. Только testnet и DEMO-ключи из `fixtures/demo`.

## Подготовка (до записи, ~10 мин)

1. Порт 5173 сейчас занят dev-сервером демо-кассы Inspector (запущен из `butterflyfish/apps/demo-checkout`). Либо останови его, либо запускай Guard на другом порту (проверено):
   ```sh
   corepack pnpm install
   corepack pnpm --filter @zgg/web dev --port 5174     # http://127.0.0.1:5174
   ```
2. Браузер: окно ~1280×800, масштаб 110–125 %, без закладок и расширений в кадре. Нажать **Reset demo** дважды перед дублем.
3. Терминал: шрифт 18–20 pt, `PROMPT='$ '`. Скачанный `bundle.json` переименовать заранее не нужно — в кадре достаточно `node cli/zgg.ts verify ~/Downloads/<файл>`.
4. Кошелёк (сцена 1:35–1:55) — **только если W0 пройден**: Zingo PC 3.1.1-210, testnet-кошелёк открыт заранее. Если не проверено — сцену пропускаем (см. «Запасные варианты»).

## Раскадровка

| Время | Что на экране | Действие |
|---|---|---|
| 0:00–0:15 | Титр: «ZGrant Guard» + «Who authorized paying exactly this?» | Статичный кадр |
| 0:15–0:35 | Веб-интерфейс: правила комитета (3 участника, порог 2, отвод Aliya на `m1`) | Курсор по правилам и `rulesHash` |
| 0:35–0:55 | Веб | **Sign as Aliya**, **Sign as Boris** → «Recused — not counted», плашка «1 of 2 — payout stopped» |
| 0:55–1:05 | Веб | **Sign as Dana** → «Quorum reached», Approved |
| 1:05–1:20 | Веб | **Edit a copy** → другой адрес → сохранить: 0 голосов, diff `recipient` → **Back to original** |
| 1:20–1:35 | Веб | **Open payment request** → ссылка `zcash:`, QR, «All checks passed»; навести на memo `ZGG1;g=demo-grant;m=m1;d=…` |
| 1:35–1:55 | Zingo PC (опционально) | Ctrl+Shift+P → вставить ссылку → экран Send: 0.01 TAZ и memo `ZGG1;…`. Не отправлять, если нет TAZ |
| 1:55–2:10 | Веб | F5 → «Needs reconciliation», кнопки нового запроса нет. Ввести txid, галочка **demo txid**, «Mark as sent» → **Close milestone** |
| 2:10–2:20 | Веб | **Copy memo** → вставить в «Verify memo» → «Memo matches the approved decision» |
| 2:20–2:45 | Веб + терминал | **Export bundle.json** → `node cli/zgg.ts verify ~/Downloads/<файл>; echo "exit $?"` → `exit 0`; затем `node cli/zgg.ts verify fixtures/demo/bundle.tampered.json; echo "exit $?"` → `exit 1` |
| 2:45–3:00 | Финальный титр: репозиторий, «MIT · testnet only» | Статичный кадр |

## Закадровый текст (English)

**[0:00 — титр]**
A grant committee approves a payout. The treasurer sends it. But who actually authorized paying exactly this amount, to exactly this recipient, with these terms? ZGrant Guard answers that — inside the Zcash payment itself.

**[0:15 — правила]**
Here's a two-of-three committee. The rules — members, keys, threshold and conflicts of interest — are hashed and fixed in an append-only journal before anyone votes. Aliya has declared a conflict on this milestone.

**[0:35 — подписи]**
Aliya and Boris sign. Aliya is recused, so her vote is shown but not counted: one of two, payout stopped. The threshold is never lowered.

**[0:55 — Dana]**
Dana signs. Now two eligible members have approved the exact amount, recipient and memo. Quorum reached.

**[1:05 — копия]**
If anyone edits the decision — say, swaps the recipient — it's a new version with zero votes, and the diff shows exactly what changed.

**[1:20 — запрос]**
Now the payment request. Guard builds a ZIP-321 link, parses it back with an independent strict parser and checks every field. The shielded memo carries a fingerprint of the approved decision.

**[1:35 — кошелёк, опционально]**
In a testnet wallet, the treasurer sees exactly what was approved: the amount and the decision fingerprint in the memo.

**[1:55 — сверка]**
The request was written to the journal before the link was shown. Reload, and Guard asks for reconciliation instead of letting you pay twice. Enter the transaction ID and close the milestone.

**[2:10 — Verify memo]**
The recipient — or an auditor with a viewing key — pastes the memo, and Guard confirms it matches the approved decision. That proves which decision authorized the payment, not that funds arrived.

**[2:20 — CLI]**
Export the bundle, and anyone can verify it offline: exit zero. Change the payment address in the bundle, and verification fails.

**[2:45 — финальный титр]**
ZGrant Guard. Encrypted memos let the payment carry its own authorization.

## Запасные варианты

- **W0 (кошелёк) не проверен** — вырезать сцену 1:35–1:55 и её текст; ролик укладывается в ~2:25.
- **Не влезаем в 3:00** — сократить сцену «Edit a copy» до одной фразы, затем убрать `bundle.tampered.json`.
- **Перед дублем остались данные прошлого прогона** — **Reset demo** дважды; если этап уже закрыт, импорт заблокирован намеренно — это не ошибка.
- **`corepack pnpm zgg …` даёт неожиданный код** — pnpm может подменять код выхода; в кадре используем `node cli/zgg.ts …`.
