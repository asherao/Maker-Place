# Maker Place — Android app v0.5.8 (universal BOOX + phone shell)

One APK for BOOX E Ink devices (built/tested target: Note Air3C,
Android 12) and phones (companion target: Galaxy A54 5G). The device
class is detected at startup (`boox` / `phone` / `other`, reported to
the web app via `MPAndroid.deviceInfo()`) and the same package/signing
key installs over previous versions everywhere. The existing Maker
Place web app runs in a WebView; the native pieces around it:

- **Storage bridge** (`window.MPAndroid`): file operations inside a
  user-picked folder (Android folder picker, permission remembered). Point
  it at the Syncthing folder and projects are the same files the desktop
  and web versions use — identical on-disk layout.
- **Native ink layer (BOOX only)**: while the sketch editor's Pen tool is
  active, a transparent native overlay captures stylus strokes through
  the Onyx SDK raw-drawing path (the low-latency E Ink ink layer), then
  hands the stroke to the web app as a normal sketch stroke item. Finger
  touch, eraser, shapes, dimensions, text and select stay in the
  WebView. If the Onyx SDK path is unavailable on the device, the overlay
  disables itself and WebView ink works as before; Settings shows a
  diagnostics line either way. Phones never create the overlay.
- **Phone companion bridges** (all classes unless noted): system photo
  picker and camera capture, share-target intents (text / image /
  multiple images), document export via the system create-document
  picker (also un-deadens blob export/backup on BOOX), web
  `<input type=file>` support, app shortcuts (Quick note / Quick photo),
  a home-screen quick-capture widget, haptics, and JS-first Back
  handling with predictive-back registration on Android 13+. SAF, the
  photo picker, MediaStore camera insert and share intents are all
  permission-free under scoped storage.
- **Image import compression**: photo/camera/share images are downscaled
  and re-encoded in the shell before crossing the bridge, using the
  synced Settings values (max dimension + JPEG quality, default
  2048px / q88). JS pushes the setting via
  `MPAndroid.setImageImportSettings`; it is persisted natively so a
  cold-start share honours it too.
- **BOOX Notes bridge (v0.5.0)**: share a `.note` from BOOX Notes to
  Maker Place (generic binary/zip share filters; no `*/*`, so the app
  stays out of unrelated share sheets) and it imports as an editable
  sketch per page via the web parser (`js/booxnote.js`). The source
  `.note` is stored as an element asset in the synced folder; the
  **BOOX** tag on the sketch reopens it in BOOX Notes through a VIEW
  intent with a read grant on the folder document (or a cached copy
  served by `BooxNoteProvider` in browser-mode storage), falling back
  to launching the Notes activity. Which path fired is in Settings
  diagnostics (`booxTagOpens` / `lastBooxOpenPath`).
- **Voice notes + reminders (phone)**: native recording for voice notes
  (no transcription — a manual transcript field instead; OCR is likewise
  not bundled, see the main README), and inexact due-date reminders.
  Reminders deliberately use no exact-alarm or boot-completed
  permission: they re-arm on app launch, so a reboot before the due
  date means the reminder is rescheduled at next open.
- **Update check (phone)**: asks the GitHub Releases API for the latest
  release and prompts only when the tag is newer than the installed
  version **and** the release carries an `.apk` asset. Three choices
  (Update now / Later / Skip this version), daily throttle, can be
  disabled in Settings; nothing downloads or installs automatically.
- **Permissions**: exactly three are declared — `INTERNET` (the update
  check above, api.github.com only), `RECORD_AUDIO` (requested only
  when the first voice note is recorded), and `POST_NOTIFICATIONS`
  (requested only when the first reminder is scheduled). No CAMERA,
  SCHEDULE_EXACT_ALARM or RECEIVE_BOOT_COMPLETED.

## Building

Sandbox/manual build (no Gradle):

```
manual-build/build.sh [versionCode] [versionName]
```

It stages the web app from the repo root into APK assets, compiles with
kotlinc, dexes with d8, and signs with the keystore in `manual-build/`
(gitignored, together with its password file — keep both; the same key must
sign every version so updates install over the top). Output:
`Maker-Place-v<versionName>.apk` in this folder.

Android Studio: open this folder; first copy the web files (`index.html`,
`style.css`, `js/`, `vendor/`, `icons/`, `manifest.webmanifest`) into
`app/src/main/assets/www/`.

## Installing

Sideload the APK (copy it over USB/Syncthing and open it, or
`adb install`). First launch: open Settings in the app, connect the
storage folder (your Syncthing Maker Place folder), then open a project
and draw in a sketch with the Pen tool (BOOX) or capture/share a photo
into it (phone).
