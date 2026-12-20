# Ролик ZGrant Guard — план и текст (v3)

> **Актуальная версия плана: [`docs/video/README.ru.md`](video/README.ru.md)** (слайды, озвучка, монтаж). Ниже — прежний вариант v3.

Длительность **2:30–2:50**, жёсткий предел 3:00. Закадровый текст на английском (~310 слов), режиссёрские пометки на русском. Интерфейс в кадре — **английский** (переключатель EN). Сценарий соответствует `jury-integration` после ревью R6–R7 (подписи правил, `ZGG2`, шкала шагов).

**Сюжет — один спор (по совету анализа конкурентов):** начинаем с memo, которое увидел получатель, и вопроса «почему этот платёж вообще можно было сделать?». Дальше показываем, как Guard отвечает: кто имел право голоса, кто был исключён, что одобрено, и что подделка не проходит.

**Нельзя в кадре:** сид-фразы, ключи, баланс и история личного кошелька, имя пользователя в терминале, личные вкладки. Только testnet и DEMO-ключи из `fixtures/demo`.

## Подготовка (~10 мин)

1. Запуск:
   ```sh
   git checkout jury-integration
   corepack pnpm install
   corepack pnpm --filter @zgg/web dev --port 5174     # http://127.0.0.1:5174
   ```
2. Браузер ~1280×800, масштаб 110–125 %, язык **EN**. Перед дублем — **Reset demo** → **Confirm reset**: шкала шагов на «Votes», плашка «3 of 3 members endorsed · 2 required».
3. Терминал: шрифт 18–20 pt, `PROMPT='$ '`, корень репозитория.
4. Кошелёк: сцены 0:00 и 1:35 — из этапа 2 (W1) в `owner-todo.ru.md`, **memo с экрана кошелька-получателя**. Без W1 — см. «Запасные варианты».
5. Записывать по сценам, склеить в монтаже.

## Раскадровка

| Время | Сцена | Что на экране | Действие |
|---|---|---|---|
| 0:00–0:15 | Вопрос | Кошелёк **получателя**: входящие 0.01 TAZ, memo `ZGG2;g=…;m=m1;d=…` крупно. Титр «Why was this payment allowed?» | Статика, зум на memo |
| 0:15–0:30 | Правила | Guard: шапка с `rulesHash`, Members (Aliya — «Recused on m1»), шкала шагов, «3 of 3 members endorsed · 2 required» | Курсор по плашке Recused и надписи подписей |
| 0:30–0:45 | Самоотвод | **Sign as Aliya**, **Sign as Boris** → Aliya «Recused — not counted», «1 of 2», строка «Next step: …» | Пауза на «not counted» |
| 0:45–0:55 | Кворум | **Sign as Dana** → «Quorum reached», шкала переходит на «Payment request» | Клик |
| 0:55–1:10 | Подмена | **Edit a copy** → другой адрес → **Add modified copy**: у копии 0 голосов, diff по `recipient` → вернуться к оригиналу | Diff крупно |
| 1:10–1:35 | Запрос | **Open payment request** → QR, «All checks passed» (6 проверок), memo `ZGG2;…;d=<64 hex>` | Навести на чек-лист и memo |
| 1:35–1:50 | Кошелёк | Zingo PC (отправитель): Pay URI → Send: 0.01 TAZ, тот же memo → отправить | Без баланса в кадре |
| 1:50–2:05 | Без двойной оплаты | F5 → сверка: сводка открытого запроса (сумма, получатель, хеш), «a new request is not possible». Ввести **реальный txid** → **Mark as sent** → **Close milestone** | |
| 2:05–2:15 | Проверка memo | Вставить memo **из кошелька получателя** в «Check Wallet Memo Fingerprint» → «Memo matches the approved decision» | Не копировать memo со страницы Guard |
| 2:15–2:38 | Аудит офлайн | **Export bundle.json** → терминал: `node cli/zgg.ts verify bundle.json --expect-rules <hash>; echo "exit $?"` → `exit 0`; `node cli/zgg.ts verify fixtures/demo/bundle.tampered.json; echo "exit $?"` → `exit 1` | Крупный шрифт |
| 2:38–2:50 | Финал | Титр: ссылка на репозиторий, «Zcash testnet · MIT · 200+ tests · EN/RU/KZ», три строки ограничений | Статика |

## Закадровый текст (English)

**[0:00 — вопрос]**
This testnet payment arrived with a memo. The recipient's question is simple: who authorized paying exactly this amount, to exactly this address? ZGrant Guard answers it.

**[0:15 — правила]**
A two-of-three grant committee. Members, keys, threshold and conflicts of interest are hashed into rules, and the committee signs those rules before any vote counts. Aliya has declared a conflict on this milestone.

**[0:30 — самоотвод]**
Aliya and Boris sign. Aliya's vote is recorded, but not counted. One of two — payout stopped. The threshold is never lowered.

**[0:45 — кворум]**
Dana signs. Two eligible members approved the exact amount, recipient and memo. Quorum reached.

**[0:55 — подмена]**
Swap the recipient, and it becomes a new version with zero votes. The diff shows exactly what changed.

**[1:10 — запрос]**
Guard builds a ZIP-321 payment request, parses it back with an independent strict parser and checks every field. The shielded memo carries the full hash of the approved decision.

**[1:35 — кошелёк]**
The treasurer opens it in a testnet wallet: the same amount, the same memo. Send.

**[1:50 — без двойной оплаты]**
The request was journaled before the link appeared. Reload, and Guard asks for reconciliation instead of a second payment. Record the transaction ID and close the milestone.

**[2:05 — проверка memo]**
Back to the recipient: paste the memo from their wallet. It matches the approved decision. That proves which decision authorized the payment — not that funds arrived; the wallet shows that.

**[2:15 — аудит]**
Export the bundle, and anyone verifies it offline against the published rules hash: exit zero. Point the request at another address: exit one.

**[2:38 — финал]**
ZGrant Guard. A Zcash payment that carries its own authorization.

## Финальный титр (текст)

- ZGrant Guard · Zcash Build Weekend · Governance & Coordination
- Testnet only · DEMO keys · MIT
- Limits: checks the payment request, not the built transaction · local journal · memo match ≠ proof of receipt

## Запасные варианты

- **Нет W1 (реального платежа):** сцену 0:00 заменить титром с memo со страницы запроса и подписью «demo: memo from the request»; сцену 1:35 — только экран Send без отправки (W0); в 1:50 — галочка **demo txid**; в 2:05 — подпись «demo». Текст 0:00 начать с «Imagine a payment arrives with this memo…».
- **Нет и W0:** вырезать 1:35–1:50, ролик ≈ 2:35.
- Переводы RU/KZ можно показать 2–3 секундами в финале (клик по переключателю), если укладываемся по времени.
