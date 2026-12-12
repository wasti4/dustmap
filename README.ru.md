<p align="center">
  <img src="assets/logo.svg" width="96" alt="Логотип Dustmap">
</p>

<h1 align="center">Dustmap</h1>

<p align="center">
  <b>Узнайте, что занимает место на диске, и выберите, что убрать.</b><br>
  Анализатор дисков с открытым кодом для Windows и macOS.
</p>

<p align="center">
  <a href="https://github.com/wasti4/dustmap/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/wasti4/dustmap?style=flat-square&color=5b6cff"></a>
  <a href="https://github.com/wasti4/dustmap/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/wasti4/dustmap/total?style=flat-square&color=22c55e"></a>
  <a href="https://github.com/wasti4/dustmap/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/wasti4/dustmap/ci.yml?branch=main&style=flat-square&label=build"></a>
  <img alt="macOS preview" src="https://img.shields.io/badge/macOS-preview-767676?style=flat-square">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?style=flat-square">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/wasti4/dustmap?style=flat-square&color=8b8b97"></a>
</p>

<p align="center">
  <a href="https://github.com/wasti4/dustmap/releases"><b>Скачать</b></a> ·
  <a href="README.md">English</a> ·
  <a href=".github/CONTRIBUTING.md">Как помочь проекту</a> ·
  <a href="CHANGELOG.md">Изменения</a>
</p>

## Что нового в 0.2.0

Dustmap Lite использует браузерный движок, который уже есть в системе. Под Windows архив весит **623 КиБ**. Это примерно **в 150 раз меньше**, чем Portable на Electron той же версии. В обеих сборках сохранены проводник, карта диска и инструменты очистки.

<p align="center">
  <a href="assets/cleanup/cleanup.mp4"><img src="assets/cleanup/cleanup.gif" width="810" alt="Одна панель очистки с анимированной полосой, процентом и оценкой времени"></a>
  <br><sub>Запись интерфейса на демонстрационных данных · <a href="assets/cleanup/cleanup.mp4">Посмотреть видео, 5 секунд</a></sub>
</p>

- **Одна полоса прогресса.** В ней видны процент и примерное время до завершения. Если система не передаёт число обработанных объектов, анимация показывает, что работа продолжается. В той же панели появится результат.
- **Больше места для файлов.** В Windows Lite кнопки управления окном встроены в шапку Dustmap. На Mac остаются привычные кнопки слева, поиск открывается сочетанием ⌘ F.
- **Точнее рекомендации.** Приложение проверяет пути к кэшу, пропускает защищённые папки и отдельно сообщает о переносе в корзину. Перед безвозвратным удалением можно проверить список выбранных папок.

## Скорость

При сортировке по имени Dustmap повторно использует настройки сравнения строк и запоминает порядок файлов в последней папке. После группового удаления пересчитывает общие родительские папки один раз. Когда индекс меняется, приложение сбрасывает устаревшие данные.

| Операция на тестовом индексе в Windows | [Было](https://github.com/wasti4/dustmap/commit/54dd8276ddb972fce483b897290f81cef8cc8cc1) | 0.2.0 | Ускорение |
| --- | ---: | ---: | ---: |
| Первые 200 строк по имени из 10 000 файлов | 1 250,21 мс | 77,72 мс | **16,1×** |
| Первые 200 строк по занятому месту из 100 000 файлов | 56,17 мс | 35,77 мс | **1,6×** |
| Удаление из индекса 10 000 записей в 1 000 папках | 65,14 мс | 0,91 мс | **71,7×** |

Медианы шести парных запусков на одном компьютере с Windows 11. Замеряли работу с индексом в памяти. Время сканирования, удаления файлов с диска и отрисовки интерфейса сюда не входит. На Mac скорость пока не измеряли. [Методика, разброс результатов и размеры сборок](docs/benchmarks.md).

## Скачать

[Dustmap 0.2.0](https://github.com/wasti4/dustmap/releases/tag/v0.2.0) · [Контрольные суммы SHA-256](https://github.com/wasti4/dustmap/releases/download/v0.2.0/SHA256SUMS.txt) · [Все версии](https://github.com/wasti4/dustmap/releases)

| Система | Lite | Electron |
| --- | --- | --- |
| Windows 10 или 11, x64 | [Lite ZIP](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Lite-x64.zip) | [Установщик](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Setup-0.2.0.exe) · [Portable](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-0.2.0-portable.exe) |
| macOS 13 и новее, предварительная версия | [Apple Silicon](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Lite-mac-arm64.zip) · [Intel](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Lite-mac-x64.zip) | [Apple Silicon](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-0.2.0-mac-arm64.dmg) · [Intel](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-0.2.0-mac-x64.dmg) |

**Windows.** Распакуйте архив Lite целиком и оставьте DLL рядом с `Dustmap-Lite.exe`. Для запуска нужны .NET Framework 4.8 и [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/). Размер архива не включает системный WebView2. Сборки Windows без цифровой подписи.

**Mac.** Lite использует WKWebView. Архивы ZIP и образы DMG подписаны локально и не прошли нотарификацию Apple. macOS может заблокировать их запуск.

### Работа с диском

Выберите диск или перетащите папку. Проводник и карта диска помогут найти большие и забытые файлы, кэши и результаты сборки проектов. Доступны поиск по имени и расширению, четыре языка, обе темы и режим уменьшенной анимации. Все данные остаются на компьютере. Аккаунты и телеметрия отсутствуют.

- **Windows.** Для быстрого обхода папок используется нативный модуль. С правами администратора можно читать таблицу файлов NTFS. Если Lite не удаётся найти все части таблицы, приложение возвращается к обходу папок.
- **macOS.** Нативный модуль учитывает занятые блоки жёстких ссылок один раз. После очистки приложение обновляет индекс целиком. Клоны и снимки APFS могут влиять на объём свободного места. Без полного доступа к диску часть папок может быть недоступна.

## Скриншоты

<table>
  <tr>
    <td><img src="assets/screenshots/overview-dark.png" alt="Dustmap в тёмной теме"></td>
    <td><img src="assets/screenshots/overview-light.png" alt="Dustmap в светлой теме"></td>
  </tr>
</table>

### Сканирование диска

https://github.com/user-attachments/assets/4b7f5ba1-2586-428c-8a0b-e1f1628578ff

<p align="center"><sub>Настоящий скан системного диска с 877 тысячами файлов без прав администратора, без монтажа. Названия личных папок скрыты.</sub></p>

## Сборка из исходников

Используйте Node.js 24. В Windows для Lite нужен компилятор .NET Framework. Скрипт проверяет контрольную сумму WebView2 SDK. Для сборки без сети задайте путь к файлу SDK в `DUSTMAP_WEBVIEW2_PACKAGE`. На Mac установите Xcode Command Line Tools.

```sh
npm ci
npm run typecheck
npm test
npm start -- --demo
```

| Команда | Что делает |
| --- | --- |
| `npm run dev` | Запускает Vite и Electron с горячей перезагрузкой |
| `npm run test:ui` | Проверяет окно очистки на демонстрационных данных |
| `npm run test:lite` · `npm run dist:lite` | Проверяет и собирает Lite для Windows |
| `npm run test:mac-lite` | Собирает, подписывает локально и проверяет запуск Lite на Mac |
| `npm run dist:mac-lite` | Создаёт архив Lite для архитектуры текущего Mac |
| `npm run dist` | Собирает версию Electron для текущей платформы |
| `npm run bench:browse -- 54dd827` | Сравнивает работу с индексом до и после обновления |
| `npm run bench -- <папка>` | Измеряет длительность сканирования папки |

[Устройство приложения](README.md#how-it-works) · [Руководство для разработчиков](.github/CONTRIBUTING.md)

## Лицензия

[MIT](LICENSE)
