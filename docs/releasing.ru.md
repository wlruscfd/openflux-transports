# Выпуск транспорта

[К README](../README.ru.md) · [English version](releasing.md)

## Перед подписью

1. Измени `<id>/src/<id>.js` и общие модули в `lib/`.
2. Подними `version` в `<id>/manifest.json` и в метаданных скрипта (`Transport.info().version`). Имя файла пакета — `<id>-<версия>.flux`; `version`, `url`, `wire` и `api` в `update.json` stable должны совпадать.
3. Запусти read-only проверки:

```bash
python tools/check.py
python tools/check.py --server ../server --app ../app
```

`check.py` проверяет семь активных каталогов модулей (`mailru`, `cupsonline`, `bitrix`, `pruffme`, `dion`, `ktalk`, `bitrix-call`), совпадение manifest/исходника/update/пакета, SHA-256 пакета, записи каталога, подписи по всем ключам проекта из `server/transport/script/trust.go`, сборку исходника через `scriptbundle` и копии в `server/nodeagent/scriptpkgs`, `relay/internal/relay/scriptpkgs`, встроенных пакетах узла AntiNet и `app/app/src/main/assets/transports` при `--server`/`--relay`/`--antinet`/`--app`. Известное расхождение нельзя исправлять ручной правкой подписанного `.flux`.

## Подпись

Основной путь — скрипт рабочей папки:

```powershell
./tools/Sign-Transports.ps1 -Only <id>
```

Он читает общий ключ `~/oflx-keys/script-signing.key` (не копируй приватный ключ в репозиторий и не создавай отдельные ключи для транспортов), собирает исходник через `scriptbundle`, подписывает и проверяет пакет через `scriptsign`, пишет `update.json`, сохраняет результат в `build/signed-transports`, обновляет пакет и индекс в репозитории и копирует `bitrix`/`pruffme`/`bitrix-call` в `server/nodeagent/scriptpkgs`, а `dion` — в assets приложения, если они есть.

Без обёртки рабочей папки остаётся запасная упаковка `tools/build.py`:

```bash
python tools/build.py --server ../server --key /path/to/transports_priv.key --notes "what changed"
```

Он перезаписывает `<id>/<id>-<версия>.flux` и `<id>/update.json` для выбранных модулей. Коммить новый пакет и индекс вместе; старые подписанные версии сохраняй для отката.

## Каталог и публикация

`catalog.json` — список, который приложение читает из `main`. Добавляй запись только для транспорта, который должен быть в приложении; при изменении модуля проверь, встраивает ли узел его копию (`server/nodeagent/scriptpkgs`) и встроена ли копия в приложение. Изменение `wire` требует совместимого выпуска приложения/узла. Публикация (push/обновление каталога) — отдельное решение владельца; локальный коммит и подписанный пакет сами не публикуются.

Приложение читает `catalog.json` и каждый `update.json`, скачивает более новый пакет с совпавшим SHA-256 и сохраняет встроенный транспорт как запасной. Если новый пакет дважды не подключается за 45 с, пока встроенный работает, приложение откатывается на предыдущий пакет или встроенную реализацию. Предыдущий `.flux` должен оставаться в репозитории для отката.
