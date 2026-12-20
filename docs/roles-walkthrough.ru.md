# Новый грант от начала до конца: пошагово для каждой роли

Версия интерфейса: `main@05f5927` (Mantine, тёмная и светлая темы). Около 22:00 появится экран выбора роли и создание ключа прямо в браузере. Тогда шаги 0, 2 и 3 станут проще, и этот файл я обновлю.

---

## Кто участвует

| Роль | Человек | Где «сидит» в тесте |
|---|---|---|
| Координатор | секретарь фонда | профиль Chrome **«Фонд»** |
| Член комиссии | Борис | профиль Chrome **«Борис»** |
| Член комиссии | Дана | профиль Chrome **«Дана»** |
| Член комиссии с конфликтом интересов | Алия | профиль Chrome **«Алия»** (необязательно) |
| Казначей | тот, у кого кошелёк фонда | профиль **«Фонд»** + Zingo (кошелёк-отправитель) |
| Получатель | грантополучатель | Zingo (второй кошелёк) + профиль **«Фонд»** или любой |
| Аудитор | ревизор | терминал |

**Профиль Chrome = отдельный компьютер:** у каждого своё хранилище. Создаётся так: значок профиля справа сверху → «Добавить» → «Продолжить без аккаунта».

**Файл гранта** (`bundle.json`) — «папка с делом». Её передают друг другу, как документ в Telegram. В тесте просто клади её в папку `~/zgg-roles/mail/`.

**Адрес Guard во всех профилях одинаковый:** http://127.0.0.1:5174. Запуск:
```sh
cd ~/orca/projects/zgrant-guard && git pull && corepack pnpm install && corepack pnpm --filter @zgg/web dev --port 5174
```

### Порядок передачи файла

```
Фонд (создал) → Борис (подписал правила) → Дана (подписала правила + одобрила)
     → Борис (одобрил) → [Алия (по желанию: голос не засчитается)] → Фонд/казначей (оплата)
     → получатель (проверка memo) → аудитор (verify)
```

Почему Борис дважды: голоса засчитываются только после того, как **правила подписали минимум двое**. Пока правила подписал один Борис, одобрять выплату ещё рано.

---

## Шаг 0. Члены комиссии создают ключи (пока через терминал)

*После обновления в 22:00 это будет кнопка «Create my key» в браузере.*

Каждый член комиссии делает свой ключ один раз:
```sh
cd ~/orca/projects/zgrant-guard && mkdir -p ~/zgg-roles/mail
for m in aliya boris dana; do node cli/zgg.ts keygen $m > ~/zgg-roles/$m.key.json; done
grep -h pubkey ~/zgg-roles/*.key.json
```
- `~/zgg-roles/<имя>.key.json` — **личный ключ** члена комиссии. Никому не отдаётся.
- Последняя команда печатает три **публичных ключа** (`"pubkey": "…"`, 64 символа). Только их члены комиссии отправляют координатору.

---

## Шаг 1. Координатор создаёт грант (профиль «Фонд»)

1. Открой http://127.0.0.1:5174.
2. Пролистай вниз до **Advanced** → раскрой → **Start a new grant** → подтверди.
3. Заполни форму **«Start a new grant (fix committee rules)»**:
   - **Grant ID**: `my-grant` (латиница, цифры, дефис).
   - **Initial Milestone ID**: `m1`.
   - **Quorum threshold**: `2`.
   - **Committee members**: три строки (кнопка **+ Add member**, если строк меньше):

     | Member ID | Display name | Ed25519 pubkey |
     |---|---|---|
     | `aliya` | Aliya | pubkey Алии |
     | `boris` | Boris | pubkey Бориса |
     | `dana` | Dana | pubkey Даны |
   - **Declared recusals** → **+ Add recusal** → член `aliya`. Это её конфликт интересов на этапе `m1`.
4. **Create grant & fix rules**. Правила записаны в журнал, статус «правила ждут подписей комиссии».
5. Появится форма **«Create the first decision for my-grant»**:
   - **Recipient**: адрес твоего второго кошелька `utest1…`.
   - **Amount (TAZ)**: `0.01`.
   - **Memo**: `Milestone 1 payout`.
   - Нажми **Add first decision**. Сообщение: «Committee members must endorse the rules before approvals count».
6. Раскрой **Technical details** у правил и скопируй **rules hash** в файл `~/zgg-roles/rules-hash.txt`. Это «публикация правил на сайте фонда», по ней потом сверится аудитор.
7. **Export bundle.json** → сохрани как `~/zgg-roles/mail/1-fond.json` → «отправь Борису».

---

## Шаг 2. Борис подписывает правила (профиль «Борис»)

1. Открой Guard → **Import bundle.json** → `1-fond.json`. Борис видит грант, комиссию и решение: кому, сколько, за что.
2. **Advanced** → **Sign with my key**:
   - формат **Key JSON (zgg keygen)**;
   - открой `~/zgg-roles/boris.key.json` в TextEdit, скопируй всё и вставь в поле. На экране будет «Key loaded in memory · matches boris».
3. Нажми **Endorse rules with my key**. Подпись правил записана: 1 из 2 нужных.
4. **Export bundle.json** → `~/zgg-roles/mail/2-boris.json` → «отправь Дане».

---

## Шаг 3. Дана подписывает правила и одобряет выплату (профиль «Дана»)

1. **Import bundle.json** → `2-boris.json`.
2. **Advanced** → **Sign with my key** → вставь `dana.key.json`.
3. **Endorse rules with my key**. Правила одобрены: 2 подписи. Голоса теперь засчитываются.
4. **Sign selected decision**. Голос Даны засчитан: 1 из 2.
5. *Проверка защиты:* выбери участника `boris` и вставь ключ Даны. Guard откажет: ключ не совпадает с ключом Бориса.
6. **Export bundle.json** → `3-dana.json` → «отправь Борису».

---

## Шаг 4. Борис одобряет выплату (профиль «Борис»)

1. **Import bundle.json** → `3-dana.json`. Принимается, потому что продолжает журнал, который у Бориса уже есть.
2. **Sign with my key** → `boris.key.json` → **Sign selected decision**.
3. Видно **«Quorum reached»**: одобрили Борис и Дана.
4. **Export bundle.json** → `4-boris.json`.

### Шаг 4а (по желанию). Алия, у которой конфликт интересов (профиль «Алия»)

1. Import → `4-boris.json` → Sign with my key → `aliya.key.json` → **Sign selected decision**.
2. Её голос записан, но **не засчитан**: «Recused — not counted». Итог по-прежнему «2 из 2 допустимых», голос Алии ничего не решает.
3. Export → `4a-aliya.json`. Дальше передавай его вместо `4-boris.json`.

---

## Шаг 5. Казначей платит (профиль «Фонд» + Zingo, кошелёк-отправитель)

1. **Import bundle.json** → `4-boris.json` (или `4a-aliya.json`).
2. Вкладка **Treasurer** → **Open payment request**. Появятся QR и «All checks passed».
3. **Copy URI** → Zingo PC (отправитель) → **Ctrl+Shift+P** → вставить → проверь адрес второго кошелька, **0,01** и memo `ZGG2;g=my-grant;m=m1;d=…` → отправить.
4. Zingo → **Журнал** → скопируй **txid**.
5. Guard: **сними** галочку *demo txid* → вставь txid → **Mark as sent** → **Close milestone** → статус Closed.
6. *Проверка защиты:* если перезагрузить страницу между пунктами 2 и 5, появится «Needs reconciliation», второй запрос не открыть.
7. **Export bundle.json** → `5-paid.json` → «отправь получателю и аудитору».

---

## Шаг 6. Получатель проверяет, за что пришли деньги (Zingo, второй кошелёк)

1. Zingo: переключись на второй кошелёк, дождись входящего платежа 0,01 и скопируй **memo** целиком, обе строки.
2. Guard (любой профиль): **Import bundle.json** → `5-paid.json` → вкладка **Recipient & auditor** → **Check Wallet Memo Fingerprint** → вставь memo.
3. Видно **«Memo matches the approved decision»**: деньги пришли именно по этому решению комиссии.

---

## Шаг 7. Аудитор проверяет всё дело (терминал)

```sh
cd ~/orca/projects/zgrant-guard
node cli/zgg.ts verify ~/zgg-roles/mail/5-paid.json --expect-rules "$(cat ~/zgg-roles/rules-hash.txt)"; echo "exit $?"
```
Ожидается `exit 0`: подписи настоящие, Алия не считалась, правила те, что опубликованы, платёж совпадает с решением, журнал цел.

**Попробуй подделать:**
```sh
cp ~/zgg-roles/mail/5-paid.json /tmp/fake.json
# открой /tmp/fake.json и поменяй одну букву в любом "recipient"
node cli/zgg.ts verify /tmp/fake.json --expect-rules "$(cat ~/zgg-roles/rules-hash.txt)"; echo "exit $?"       # 1 или 2
node cli/zgg.ts verify ~/zgg-roles/mail/5-paid.json --expect-rules 0000000000000000000000000000000000000000000000000000000000000000; echo "exit $?"   # 1: правила не те
```

---

## Если что-то не так

Запиши роль, номер шага, что ожидал и что увидел, сделай скриншот. Этот путь в вебе с разными профилями руками ещё не проходили, поэтому каждая найденная проблема ценна. Частые причины:
- **«This file is not an extension of your local journal»** — в этом профиле лежит другой грант. Нажми Reset demo и импортируй снова, или используй чистый профиль.
- **Кнопка подписи неактивна** — правила ещё не подписаны двумя членами комиссии (см. порядок передачи) или этот член уже проголосовал.
- **«This secret key does not match…»** — вставлен ключ другого человека или выбран не тот участник.
