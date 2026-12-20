# Ролик ZGrant Guard — план и текст (v2)

Длительность **2:30–2:50**, жёсткий предел 3:00. Закадровый текст на английском (жюри международное), ~300 слов ≈ 2:15 речи + паузы на действия ≈ 2:40. Режиссёрские пометки на русском. Сценарий соответствует `main` после ревью R3–R5 (`e506d25`); сцены 0:20–1:55 прогнаны в браузере 20.12.

**Главная мысль ролика (первые 20 секунд):** платёж Zcash сам несёт отпечаток решения комиссии в зашифрованном memo — и Guard не даёт подготовить выплату без кворума ровно за эту версию решения.

**Нельзя в кадре:** реальные ключи и кошельки с деньгами, имя пользователя в приглашении терминала, личные вкладки. Только testnet и DEMO-ключи из `fixtures/demo`.

## Подготовка (~10 мин)

1. Запуск (порт 5173 может быть занят Inspector):
   ```sh
   corepack pnpm install
   corepack pnpm --filter @zgg/web dev --port 5174     # http://127.0.0.1:5174
   ```
2. Браузер: окно ~1280×800, масштаб 110–125 %, без закладок и расширений. Перед дублем — **Reset demo**; на экране «0 of 2 — payout stopped», журнал «1 entry».
3. Терминал: шрифт 18–20 pt, `PROMPT='$ '`, открыт в корне репозитория.
4. Кошелёк (сцена 1:30–1:45) — **только если W0 пройден**: Zingo PC 3.1.1-210, testnet-кошелёк открыт заранее. Иначе сцену вырезаем.
5. Записывать кусками по сценам, склеивать в монтаже — так проще уложиться в время.

## Раскадровка

| Время | Сцена | Что на экране | Действие |
|---|---|---|---|
| 0:00–0:15 | Вопрос | Титр «ZGrant Guard» + «Who authorized paying exactly this?» | Статика |
| 0:15–0:30 | Правила | Шапка: `RULESHASH`, блок Members (Aliya — «Recused on m1»), «DEMO keys» | Курсор по `rulesHash` и плашке Recused |
| 0:30–0:45 | Самоотвод | **Sign as Aliya**, **Sign as Boris** → в таблице «Recused — not counted: conflict of interest» и «Counted», плашка «1 of 2 — payout stopped» | Два клика, пауза на плашке |
| 0:45–0:55 | Кворум | **Sign as Dana** → «Quorum reached», «Approved» | Клик |
| 0:55–1:10 | Подмена | **Edit a copy** → другой адрес → сохранить: у копии 0 голосов, diff по `recipient` → **Back to original** | Показать diff крупно |
| 1:10–1:30 | Запрос | **Open payment request** → QR, «Open in Zcash wallet (zcash:)», блок «ZIP-321 independent reconciliation — All checks passed», memo `ZGG1;g=demo-grant;m=m1;d=…` | Навести на чек-лист и memo |
| 1:30–1:45 | Кошелёк (опц.) | Zingo PC: Ctrl+Shift+P → вставить ссылку → экран Send: 0.01 TAZ и memo `ZGG1;…` | **Не отправлять**, если нет TAZ |
| 1:45–2:00 | Без двойной оплаты | F5 → «Needs reconciliation — enter the txid or cancel with a reason; a new request is not possible». Ввести txid, галочка **demo txid**, **Mark as sent (paid-claimed)** → **Close milestone** | |
| 2:00–2:10 | Проверка memo | Вставить в «Check Wallet Memo Fingerprint» memo **из кошелька получателя** (W1) → «Memo matches the approved decision». Без W1 — **Copy memo**, но в кадре подписать «demo: memo copied from the request» | Жюри замечает, если memo копируется со своей же страницы |
| 2:10–2:35 | Аудит офлайн | **Export bundle.json** → терминал: `node cli/zgg.ts verify ~/Downloads/<файл>; echo "exit $?"` → `exit 0`; `node cli/zgg.ts verify fixtures/demo/bundle.tampered.json; echo "exit $?"` → `exit 1` | Крупный шрифт |
| 2:35–2:50 | Финал | Титр: репозиторий, «Zcash testnet · MIT · 136 tests», три строки ограничений | Статика |

## Закадровый текст (English)

**[0:00 — вопрос]**
A grant committee approves a payout, and a treasurer sends it. But who actually authorized paying exactly this amount, to exactly this recipient? ZGrant Guard puts the answer inside the Zcash payment itself.

**[0:15 — правила]**
Here's a two-of-three committee. Members, keys, threshold and conflicts of interest are hashed and fixed in an append-only journal before anyone votes. Aliya has declared a conflict on this milestone.

**[0:30 — самоотвод]**
Aliya and Boris sign. Aliya's vote is shown, but not counted. One of two — payout stopped. The threshold is never lowered.

**[0:45 — кворум]**
Dana signs. Two eligible members have now approved the exact amount, recipient and memo. Quorum reached.

**[0:55 — подмена]**
If anyone edits the decision — say, swaps the recipient — it becomes a new version with zero votes, and the diff shows exactly what changed.

**[1:10 — запрос]**
Now the payment request. Guard builds a ZIP-321 link, parses it back with an independent strict parser, and checks every field: one payment, exact address, exact zatoshi, exact memo. The shielded memo carries a fingerprint of the approved decision.

**[1:30 — кошелёк, опционально]**
In a testnet wallet, the treasurer sees exactly what was approved: the amount, and the decision fingerprint in the memo.

**[1:45 — без двойной оплаты]**
The request is written to the journal before the link is shown. Reload the page, and Guard asks for reconciliation instead of letting you pay twice. Enter the transaction ID and close the milestone.

**[2:00 — проверка memo]**
The recipient, or an auditor with a viewing key, pastes the memo, and Guard confirms which decision authorized this payment. It doesn't claim the funds arrived — only what was authorized.

**[2:10 — аудит]**
Export the bundle, and anyone can verify it offline: exit zero. Point the payment at another address, and verification fails. Under the hood: strict ed25519 keys, votes that reset when the rules change, and a hash-chained journal — reviewed in three rounds.

**[2:35 — финал]**
ZGrant Guard. Encrypted memos let a Zcash payment carry its own authorization.

## Финальный титр (текст)

- ZGrant Guard · Zcash Build Weekend · Governance & Coordination
- Testnet only · DEMO keys · MIT
- Limits: checks the payment request, not the built transaction · local journal · memo match ≠ proof of receipt

## Запасные варианты

- **W0 не проверен** — вырезать сцену 1:30–1:45 и её текст; ролик ≈ 2:35.
- **Не влезаем в 3:00** — сократить «Подмену» до одной фразы, затем убрать `bundle.tampered.json` из аудита.
- **Остались данные прошлого прогона** — **Reset demo**. Если этап закрыт, импорт заблокирован намеренно. Если появился баннер «legacy» (данные из старой версии) — **Reset demo**; это ожидаемо после обновления.
- **`corepack pnpm zgg …` даёт неожиданный код** — pnpm может подменять код выхода; в кадре используем `node cli/zgg.ts …`.
- **Кнопки подписи неактивны** — значит правила сменились после создания решения; **Reset demo**.
