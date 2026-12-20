# Новый грант от начала до конца: пошагово для каждой роли

## Основной сценарий (с сервером гранта): 10 минут

Грант живёт на сервере-ретрансляторе. Каждый открывает его по своей ссылке, а страницы у всех обновляются сами. Секретные ключи на сервер не уходят никогда.

**Запуск** (два терминала):
```sh
cd ~/orca/projects/zgrant-guard && git pull && corepack pnpm install
corepack pnpm server     # терминал 1: сервер http://127.0.0.1:8787
corepack pnpm dev        # терминал 2: веб, адрес покажет Vite (обычно http://127.0.0.1:5173)
```
Для теста хватит **окон инкогнито или вкладок**: ключ живёт в памяти вкладки. Одна вкладка = один человек. Вкладку члена комиссии не перезагружай, иначе придётся загружать файл ключа.

| # | Кто | Что сделать | Что увидеть |
|---|---|---|---|
| 1 | Координатор (вкладка 1) | Главная → **Create a grant**. Grant ID `zcg-2026-01`; участники `boris/Boris`, `dana/Dana`, `aliya/Aliya`; порог 2; **+ Add recusal** → `m1` / `aliya`; получатель — тестнет-UA, сумма `0.01`, memo `Milestone 1 payout` → **Create grant & get invite links** | Три личные ссылки-приглашения, ссылка координатора, общая ссылка на грант, «0 of 3 keys registered» |
| 2 | Борис (вкладка 2) | Открыть свою ссылку-приглашение → **Create my key** | «Done. You will sign here…», скачан `boris.zgg-key.json`. У координатора через ~3 с: Boris — **Key set** |
| 3 | Дана (вкладка 3), Алия (вкладка 4) | То же самое по своим ссылкам | У координатора «3 of 3 keys registered» |
| 4 | Координатор | **Fix rules & start voting** | «Rules fixed and voting started. The grant is now active.» |
| 5 | Борис | **Open grant page** → **Endorse rules as boris** | «Endorsed current rules…», у всех: Rules endorsed 1 of 3 |
| 6 | Дана | **Open grant page** → **Endorse rules as dana** → **Approve this decision as dana** | Правила одобрены (2 of 3) → голос 1 of 2 |
| 7 | Борис | (страница обновилась сама) **Approve this decision as boris** | **Votes 2 of 2, Quorum reached** |
| 8 | Алия (по желанию) | **Approve this decision as aliya** | «Member is recused on m1 (recorded, not counted)»: счёт не меняется |
| 9 | Казначей (любая вкладка) | Общая ссылка на грант → карточка **Treasurer** → **Open payment request** | ZIP-321-ссылка + QR. Оплатить в Zingo (или отметить **demo txid**) |
| 10 | Казначей | Вставить txid → **Mark as sent** → **Close milestone** | Статус **Closed** |
| 11 | Аудитор | **Export bundle.json** → `node cli/zgg.ts verify ~/Downloads/<файл>.json; echo $?` | `0` и три зелёные причины |

Проверено 20.12 22:30 в браузере: шаги 1–10 + `zgg verify` дали exit 0.

---

## Офлайн-вариант без сервера (ссылки «Send to next person»)

Версия интерфейса: `main` после 21:15 (экран «What do you want to do?», ключи в браузере). Терминал нужен только аудитору.

---

## Кто участвует и где «сидит» в тесте

| Роль | Человек | Профиль Chrome | Карточка на первом экране |
|---|---|---|---|
| Координатор | секретарь фонда | **«Фонд»** | **Create a grant — I'm the coordinator** |
| Член комиссии | Борис | **«Борис»** | **I'm a committee member** |
| Член комиссии | Дана | **«Дана»** | **I'm a committee member** |
| Член комиссии с конфликтом интересов | Алия | **«Алия»** (по желанию) | **I'm a committee member** |
| Казначей | кошелёк фонда | **«Фонд»** + Zingo (отправитель) | **I'm the treasurer** |
| Получатель | грантополучатель | любой + Zingo (второй кошелёк) | **I'm the recipient or auditor** |
| Аудитор | ревизор | терминал | (или та же карточка в вебе) |

- **Профиль Chrome = отдельный компьютер:** у каждого своё хранилище. Создать: значок профиля справа сверху → «Добавить» → «Продолжить без аккаунта».
- **Сменить роль внутри профиля:** кнопка **Switch role** в шапке.
- **Передача между людьми — ссылкой.** Кнопка **Send to next person** → выбери, кому (Committee member…, Treasurer, Recipient / auditor, Coordinator) → ссылка скопирована. В жизни её отправляют в Telegram, в тесте **вставь ссылку в адресную строку профиля этого человека**. Guard сам откроет грант, проверит его и покажет экран нужной роли. Грант едет внутри ссылки (после `#`), на сервер ничего не уходит.
- **Запасной вариант** — файл: Export bundle.json → Open the grant file you received. Файл нужен и аудитору для `zgg verify`.
- **Запуск** (адрес во всех профилях один, http://127.0.0.1:5174):
  ```sh
  cd ~/orca/projects/zgrant-guard && git pull && corepack pnpm install && corepack pnpm --filter @zgg/web dev --port 5174
  mkdir -p ~/zgg-roles/mail
  ```

### Порядок передачи файла

```
Члены комиссии создают ключи → публичные ключи координатору
Фонд (создал грант) → Борис (подписал правила) → Дана (правила + одобрила)
  → Борис (одобрил) → [Алия: голос не засчитается] → Фонд/казначей (оплата)
  → получатель (проверка memo) → аудитор (verify)
```

Почему Борис участвует дважды: голоса засчитываются только после того, как **правила подписали минимум двое**. Пока правила подписал один Борис, одобрять выплату рано.

---

## Шаг 0. Члены комиссии создают ключи (профили «Борис», «Дана», «Алия»)

В каждом профиле:
1. Открой Guard → **I'm a committee member**.
2. Блок **My committee key** → в поле **Your member ID** введи своё имя: `boris` (`dana`, `aliya`) → **Create my key**.
3. **Download key file**: скачается `boris.zgg-key.json`. Это **личный ключ**, его никому не отдают («Keep this file private»).
4. По желанию поставь галочку **Remember on this device**, чтобы не загружать файл каждый раз.
5. Нажми **Copy** у **Public key** и «отправь» координатору, например в `~/zgg-roles/mail/pubkeys.txt` в виде `boris: <ключ>`. Только публичный ключ.

---

## Шаг 1. Координатор создаёт грант (профиль «Фонд»)

1. Открой Guard → **Create a grant — I'm the coordinator**.
2. Форма **Start a new grant**:
   - **Grant ID**: `my-grant`, **Initial Milestone ID**: `m1`, **Quorum threshold**: `2`.
   - **Committee members** (+ Add member): `aliya` / `boris` / `dana`, имена и **публичные ключи** из `pubkeys.txt`.
   - *Проверка защиты:* вставь в поле ключа содержимое чьего-нибудь `.zgg-key.json`. Guard откажет: «Secret key refused», координатор не должен получать секретные ключи.
   - **Declared recusals** → **+ Add recusal** → `aliya`. Это её конфликт интересов на `m1`.
   - **Create grant & fix rules**.
3. Форма **Create the first decision for my-grant**: **Recipient** — адрес твоего второго кошелька `utest1…`, **Amount (TAZ)** — `0.01`, **Memo** — `Milestone 1 payout` → **Add first decision**.
4. Скопируй **rules hash** (Technical details у правил) в `~/zgg-roles/rules-hash.txt`. Это «публикация правил на сайте фонда».
5. **Send to next person** → **Committee member… → boris** → открой ссылку в профиле «Борис».

---

## Шаг 2. Борис подписывает правила (профиль «Борис»)

1. **I'm a committee member** (или Switch role).
2. Если ключ не запомнен: **Load my key file** → `boris.zgg-key.json`. Появится «Signed in as boris».
3. Открой ссылку от координатора (или **Open the grant file you received** → файл). Борис видит грант, комиссию и решение.
4. **Endorse rules as boris**. Первая подпись правил из двух нужных.
5. **Send to next person** → **Committee member… → dana** → открой ссылку в профиле «Дана».

## Шаг 3. Дана подписывает правила и одобряет (профиль «Дана»)

1. **I'm a committee member** → ключ загружен → открой полученную ссылку.
2. **Endorse rules as dana**. Правила одобрены, голоса теперь считаются.
3. **Approve this decision as dana**. 1 из 2.
4. **Send to next person** → **Committee member… → boris** → открой ссылку в профиле «Борис».

## Шаг 4. Борис одобряет (профиль «Борис»)

1. Открой полученную ссылку. Файл принимается, потому что продолжает журнал Бориса.
2. **Approve this decision as boris** → **«Quorum reached»**.
3. **Send to next person** → **Treasurer** → открой ссылку в профиле «Фонд» (или сначала Алие: Committee member → aliya).

### Шаг 4а (по желанию). Алия с конфликтом интересов (профиль «Алия»)

1. Открой ссылку от Бориса → **Approve this decision as aliya**.
2. Голос записан, но **не засчитан**: «Recused — not counted». Итог не меняется.
3. **Send to next person** → **Treasurer** → открой ссылку в профиле «Фонд».

---

## Шаг 5. Казначей платит (профиль «Фонд» → Switch role → **I'm the treasurer**)

1. Открой полученную ссылку: откроется экран казначея.
2. **Open payment request** → QR и «All checks passed».
3. **Copy URI** → Zingo PC (отправитель) → **Ctrl+Shift+P** → вставить → проверь адрес второго кошелька, **0,01** и memo `ZGG2;g=my-grant;m=m1;d=…` → отправить.
4. Zingo → **Журнал** → скопируй **txid**.
5. Guard: **сними** галочку *demo txid* → вставь txid → **Mark as sent** → **Close milestone**.
6. *Проверка защиты:* если перезагрузить страницу между пунктами 2 и 5, появится «Needs reconciliation», второй запрос не открыть.
7. **Send to next person** → **Recipient / auditor** → открой ссылку в профиле получателя.

## Шаг 6. Получатель (любой профиль → **I'm the recipient or auditor** + Zingo, второй кошелёк)

1. Zingo: во втором кошельке дождись входящих 0,01 и скопируй **memo** целиком.
2. Guard: открой полученную ссылку → **Check Wallet Memo Fingerprint** → вставь memo.
3. Видно **«Memo matches the approved decision»**.

## Шаг 7. Аудитор (терминал)

Аудитор открывает ссылку от казначея → **Export bundle.json** → проверяет файл:

```sh
cd ~/orca/projects/zgrant-guard
node cli/zgg.ts verify ~/Downloads/<файл>.json --expect-rules "$(cat ~/zgg-roles/rules-hash.txt)"; echo "exit $?"   # 0
cp ~/Downloads/<файл>.json /tmp/fake.json   # поменяй одну букву в любом "recipient"
node cli/zgg.ts verify /tmp/fake.json --expect-rules "$(cat ~/zgg-roles/rules-hash.txt)"; echo "exit $?"            # 1 или 2
```

---

## Если что-то не так

Запиши роль, шаг, что ожидал и что увидел, сделай скриншот. Частые причины:
- **«not an extension of your local journal»** — в этом профиле лежит другой грант. Нажми Reset demo в этом профиле или используй чистый профиль.
- **Кнопка «Approve…» неактивна** — правила ещё не подписаны двумя членами комиссии (см. порядок передачи), либо этот член уже проголосовал.
- **«This secret key does not match…»** — загружен файл ключа другого человека.
