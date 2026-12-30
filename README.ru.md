# openflux-transports

[English](README.md) | **Русский**

Подписанные JavaScript-пакеты транспортов и каталог для Android-приложения OpenFlux. Приложение скачивает пакет из `catalog.json` и использует его в своём script host вместо встроенного транспорта с тем же id.

## Место среди репозиториев

| Репозиторий | Связь |
| --- | --- |
| [openflux-app](https://github.com/wlruscfd/openflux-app) | Скачивает `catalog.json`, `update.json` и пакеты; проверяет подписи и откатывается при сбое |
| [openflux-server](https://github.com/wlruscfd/openflux-server) | Встраивает пакеты `bitrix`, `pruffme`, `bitrix-call` для узлов и проверяет подписи проекта |
| [openflux-relay](https://github.com/wlruscfd/openflux-relay) | Держит собственные закреплённые копии трёх публичных script-пакетов |

## Быстрый старт

```bash
python tools/check.py
python tools/check.py --server ../server --relay ../openflux-relay --antinet ../openflux-antinet-module --app ../app
```

`tools/check.py` ничего не меняет. Он проверяет семь активных модулей (`mailru`, `cupsonline`, `bitrix`, `pruffme`, `dion`, `ktalk`, `bitrix-call`), `catalog.json`, совпадение версий manifest/исходника/update/пакета и имена файлов, SHA-256, а с `--server` — подписи по ключам `server/transport/script/trust.go`, сборку исходников и копии в пакетах узла, `scriptpkgs` релея, встроенных пакетах узла AntiNet и assets приложения. Нужен Python 3; для `--server` нужен Go, чтобы собрать `scriptsign`/`scriptbundle`.

## Сборка и проверка

Список транспортов, версии и имена пакетов хранятся в `catalog.json` и `manifest.json` каждого модуля — второй жёсткий список здесь не ведётся. Правила версий:

- Версия в `manifest.json`, метаданных скрипта, `update.json` stable и имя `<id>-<версия>.flux` должны совпадать.
- Пакет должен проверяться ключом проекта, доверенным приложению/серверу; изменение `wire` и `api` требует совместимых клиентов и узлов.
- Подними версию в `manifest.json` и метаданных скрипта до подписи; результат проверь через `tools/check.py --server ../server --app ../app`.

Штатная подпись — `../tools/Sign-Transports.ps1 -Only <id>` из корня рабочей папки с общим ключом `~/oflx-keys/script-signing.key`: скрипт пишет `build/signed-transports`, обновляет пакет в репозитории и копирует результат в узел/приложение, где это применимо. `tools/build.py` остаётся запасной упаковщицей для отдельного checkout. Подробности: [docs/releasing.ru.md](docs/releasing.ru.md).

## Структура репозитория

| Путь | Назначение |
| --- | --- |
| `catalog.json` | Список транспортов, который приложение читает из `main` |
| `<id>/manifest.json`, `<id>/src/<id>.js` | Метаданные и исходник скрипта |
| `<id>/update.json`, `<id>/<id>-<version>.flux` | Индекс stable-канала и подписанный пакет |
| `lib/` | Общие модули, встраиваемые `scriptbundle` |
| `tools/check.py` | Read-only проверка версий, пакетов, каталога и подписей |
| `tools/build.py` | Запасная упаковка/подпись для отдельного checkout |
| `docs/` | Процесс выпуска и заметки DION |

## Документация

- [Процесс выпуска](docs/releasing.ru.md)
- [DION](docs/dion.ru.md)
- [Scripted transports на сервере](https://github.com/wlruscfd/openflux-server/blob/main/docs/scripted-transports.md)

## Ограничения

- Добавление или удаление транспорта — изменение каталога; приложение использует только пакеты с поддерживаемыми id и `wire`.
- Публикация — отдельное решение: локальный коммит или подписанный пакет не обновляет публичный каталог автоматически.
- `python tools/check.py` только сообщает о расхождениях и не меняет пакеты; исправляй исходник/manifest/update вместе, а не правь подписанный пакет.

## Лицензия

Пакеты следуют лицензии проекта OpenFlux (GNU GPL v3.0 или новее); тексты лицензий — в репозитории [openflux-server](https://github.com/wlruscfd/openflux-server).
