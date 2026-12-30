# DION module

[Back to README](../README.en.md) · [Русская версия](dion.ru.md)

The [DION module](../dion/src/dion.js) requires host API 2 and wire 2. It joins a guest event, negotiates WebRTC in the event chat and sends payloads exclusively on an ordered binary DataChannel. It works as client or exit.

Current guest-only multistream behavior is configured by the `dion_guests`/`dionGuests` option (1, 2 or 4 lanes) in the app and node. Older signed packages `1.0.9`/`1.0.10` remain compatible and are not rewritten. Bundled releases use the project signing key; publish a new DION package only after clients and nodes trust the project key.
