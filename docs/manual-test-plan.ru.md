# ZGrant Guard — ручной план проверки

Обновлено: 20.12.2026, ветка `ping2lai2/zec2`. Коммит указан в журнале изменений внизу.
Всё выполняется из корня репозитория. Только testnet, ключи — демо.

## 0. Подготовка (1 мин)

```sh
corepack pnpm install
```
Ожидается: установка без ошибок.

## 1. Автотесты (1 мин)

```sh
corepack pnpm test
corepack pnpm typecheck
corepack pnpm check:web
```
Ожидается:
- `pass 27` — тесты ZIP-321;
- `Tests … passed` без `failed` — Vitest;
- `typecheck` без ошибок;
- последняя строка `Orchard UA check in browser: PASS`.

## 2. CLI на готовых пакетах (1 мин)

```sh
node cli/zgg.ts verify fixtures/demo/bundle.valid.json;         echo "exit $?"
node cli/zgg.ts verify fixtures/demo/bundle.approval-only.json; echo "exit $?"
node cli/zgg.ts verify fixtures/demo/bundle.tampered.json;      echo "exit $?"
node cli/zgg.ts verify fixtures/demo/bundle.broken.json;        echo "exit $?"
```
Ожидается: `exit 0`, `exit 0`, `exit 1` (uri does not match), `exit 2` (head does not match).
При вызове через `corepack pnpm` код выхода может подменяться. Если он не совпадает, запустите напрямую: `node cli/zgg.ts verify …`.

Закрепление правил:
```sh
node cli/zgg.ts verify fixtures/demo/bundle.valid.json --expect-rules a3c41a6747a21e1995f406c7d015df1bd5f3ce7efd7cbfecd7c10507e3de1ff4; echo "exit $?"
node cli/zgg.ts verify fixtures/demo/bundle.valid.json --expect-rules ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff; echo "exit $?"
```
Ожидается: `pinned: true`, `exit 0`; затем `exit 1`.

## 3. Веб: сценарий ролика (5 мин)

```sh
corepack pnpm dev
```
Откройте http://127.0.0.1:5173. Если остались данные прошлого прогона, нажмите **Reset demo** дважды.

| Шаг | Действие | Ожидается |
|---|---|---|
| 3.1 | **Sign as Aliya**, **Sign as Boris** | Алия: «Recused — not counted: conflict of interest», Борис: Counted, плашка «1 of 2 — payout stopped» |
| 3.2 | **Sign as Dana** | «Quorum reached», статус Approved |
| 3.3 | **Edit a copy** → другой адрес (например, из `fixtures/demo/decision.tampered.json`) → сохранить | У копии 0 голосов, таблица разницы показывает поле `recipient` |
| 3.4 | **Back to original** | Снова «Approved» |
| 3.5 | **Open payment request** | Появляются ссылка `zcash:`, QR и блок «All checks passed» по шести пунктам (ZIP-321, сеть, Orchard, получатель, сумма, memo); memo начинается с `ZGG2;g=demo-grant;m=m1;d=` и содержит 64 hex-символа хеша |
| 3.6 | Перезагрузить страницу | «Needs reconciliation»; кнопки нового запроса нет |
| 3.7 | Ввести txid, поставить галочку **demo txid**, нажать «Mark as sent», затем **Close milestone** | Статус Closed, txid помечен demo |
| 3.8 | Перезагрузить страницу | Closed; новый запрос невозможен |
| 3.9 | Кнопка **Copy memo** → вставить в «Verify memo» | «Memo matches the approved decision» с оговоркой, что это не доказывает получение средств |
| 3.10 | **Export bundle.json** → `node cli/zgg.ts verify ~/Downloads/<файл>` | `exit 0`, `payment-request-checked` |
| 3.11 | До открытия запроса (или после **Reset demo**): **Import bundle.json** → `fixtures/demo/bundle.broken.json` | Импорт отклонён (код 2). После закрытия этапа импорт заблокирован намеренно |

## 4. Кошелёк testnet (W0/W1, 5–15 мин)

1. Zingo PC 3.1.1-210 → testnet-кошелёк → Ctrl+Shift+P (Pay URI) → вставить ссылку из шага 3.5.
   **Результат 20.12.2026 (W0): пройдено** — Zingo PC 3.1.1 (210), testnet, сервер `testnet.zec.rocks`: адрес распознан как защищённый Unified, сумма 0,01 TAZ, memo `ZGG2;…;d=1222c878…f955` + текст решения целиком (115/511 байт).
   Ожидается: экран Send с суммой 0.01 и memo `ZGG2;g=demo-grant;m=m1;d=<64 hex>…`.
2. Необязательно, если есть TAZ (кран https://faucet.testnet.valargroup.dev): отправьте платёж на свой второй testnet-кошелёк. Решение для этого должно быть сделано с адресом этого кошелька. Скопируйте memo у получателя и вставьте его в «Verify memo».
   Ожидается: «matches».

## Журнал изменений

| Дата | Коммит | Что изменилось |
|---|---|---|
| 20.12.2026 | `230da95` | Первая версия плана (T1–T4 слиты, ревью закрыты, чистый клон зелёный) |
