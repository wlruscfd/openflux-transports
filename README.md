# OpenFlux Transports

**Русский** | [English](README.en.md)

Каталог подписанных JS-транспортов для [openflux-app](https://github.com/wlruscfd/openflux-app), управляемых узлов [openflux-server](https://github.com/wlruscfd/openflux-server), [openflux-relay](https://github.com/wlruscfd/openflux-relay) и [openflux-antinet-module](https://github.com/wlruscfd/openflux-antinet-module). Пакеты исполняются встроенным движком `goja` (host API 1 и 2).

Единственный актуальный список модулей для клиентов задаётся в [`catalog.json`](catalog.json). Устаревшие модули (`yandex`, `vyandex`, `boards`, `oneme-webrtc`, `oneme-iceinject`) удалены.

## Активные транспорты

| ID | Название | Версия | Wire / API | Индекс |
| --- | --- | --- | --- | --- |
| `mailru` | Mail.ru Docs | `1.2.1` | `1` / `1` | [update.json](mailru/update.json) |
| `cupsonline` | Cups Online | `1.1.2` | `1` / `1` | [update.json](cupsonline/update.json) |
| `bitrix` | Bitrix24 Board | `1.1.4` | `1` / `1` | [update.json](bitrix/update.json) |
| `pruffme` | PRUFFME | `1.3.2` | `2` / `1` | [update.json](pruffme/update.json) |
| `dion` | DION | `1.1.2` | `2` / `2` | [update.json](dion/update.json) · [о модуле](docs/dion.ru.md) |
| `ktalk` | Толк (`ktalk`) | `0.1.2` | `1` / `1` | [update.json](ktalk/update.json) |
| `bitrix-call` | Bitrix24 Call | `1.5.4` | `1` / `1` | [update.json](bitrix-call/update.json) |

## Быстрый старт и проверка

Проверка состава каталога, версий, SHA-256, подписей ключом проекта и встроенных копий в смежных репозиториях без записи на диск:

```bash
python tools/check.py
python tools/check.py --server ../server --relay ../openflux-relay --antinet ../openflux-antinet-module --app ../app
```

Подпись и обновление пакетов:

- Основной путь из корня OpenFlux workspace: `./tools/Sign-Transports.ps1 -Only <id>` (подписывает единым ключом и обновляет пакет, `update.json` и встроенные копии `bitrix`/`pruffme`/`bitrix-call`/`dion`).
- Автономная упаковка без корня workspace: `python tools/build.py --server ../server --key /path/to/script-signing.key --notes "..." [--only id]`.

Порядок повышения версий и выпуска описан в [руководстве по выпуску](docs/releasing.ru.md).

## Структура репозитория

| Путь | Назначение |
| --- | --- |
| `catalog.json` | Индекс транспортов, который приложение загружает с ветки `main` |
| `<id>/manifest.json` | Метаданные модуля (`id`, `version`, `wire`, `api`) |
| `<id>/src/<id>.js` | Исходный JS-код транспорта |
| `<id>/<id>-<version>.flux`, `<id>/update.json` | Подписанный пакет и индекс канала `stable` |
| `tools/check.py`, `tools/build.py` | Проверка целостности и запасной упаковщик |
| `docs/` | Заметки по [DION](docs/dion.ru.md) и [выпуску пакетов](docs/releasing.ru.md) |

## Известные ограничения

- Клиент принимает только пакеты, подписанные доверенным ключом из `server/transport/script/trust.go`. Не редактируйте `.flux` вручную.
- Изменение формата `wire` требует совместимого обновления приложения и выходного узла.
- Для авто-отката (после двух сбоев подключения за 45 с при рабочем встроенном транспорте) оставляйте предыдущий `.flux` в репозитории.
