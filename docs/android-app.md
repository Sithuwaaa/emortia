# The Android app

The app is a **shell**, not a copy of the site. It opens
`https://emortia.com` in a full-screen WebView. Nothing about the website
is bundled into it.

That is the whole point: a push to `main` reaches everyone who has the app
installed, the next time they open it, with no new APK. A bundled build
would mean sending a new file round every time the site changed — and the
site changes daily.

iOS is **not** set up. It needs a $99/year Apple Developer account, and
that decision has not been made.

## What you need installed, once

| | Why |
|---|---|
| **Node** (already on this machine, v24) | runs the Capacitor CLI |
| **Android Studio** — <https://developer.android.com/studio> | brings the Android SDK *and* a bundled JDK 21. Installing it is the whole JDK step; you do not need a separate Java download. |
| In Studio: **SDK Platform 35** and **Android SDK Build-Tools** | the project is built against API 35 |

The project needs **JDK 17 or newer** (Gradle 8.11.1, Android Gradle Plugin
8.7.2). Android Studio's bundled runtime satisfies that, which is why it is
the only thing on the list.

## Building a debug APK

From the repository root:

```
npm install
npm run android:sync
npm run android:apk
```

The APK lands at:

```
android\app\build\outputs\apk\debug\app-debug.apk
```

Or open the project in Android Studio (`npm run android:open`) and use
**Build → Build Bundle(s) / APK(s) → Build APK(s)**. Same file, same place.

If `npm run android:apk` says *JAVA_HOME is not set*, point it at Studio's
bundled runtime — typically
`C:\Program Files\Android\Android Studio\jbr` — or just build from inside
Studio instead.

## Giving it to a crew member

A debug APK is sideloaded, not installed from the Play Store, so the phone
has to be told it is allowed:

1. Send them the `app-debug.apk` file (WhatsApp, Drive, a cable — anything).
2. On the phone, tap the file. Android will refuse the first time.
3. It offers a link to **Settings → Install unknown apps**. Turn the switch
   on **for the app they tapped the file in** — if they downloaded it in
   Chrome, allow Chrome; from Files, allow Files.
4. Go back and tap the file again. It installs.
5. Turning that switch back off afterwards is good practice and does not
   uninstall anything.

Nothing to sign in to in the app itself — it is the website, so their usual
sign-in works exactly as it does in a browser.

## What is deliberately not done

- **No release keystore.** A release key is the app's permanent identity on
  the Play Store: whoever holds it can ship an update that every installed
  copy accepts, and it cannot be changed later without every user
  reinstalling. That is a one-way decision and it is Sithara's. Debug APKs
  need no key and are fine for sideloading.
- **`com.emortia.app` is not registered anywhere.** It is only a string
  until something is published. Confirm it before it ever goes to the Play
  Store, because the package name of a published app can never change.
- **No offline fallback.** The first launch needs a connection. After that
  the site's own service worker handles being offline, exactly as it does
  in a browser — the app is not doing anything different.

## Files, and what is ignored

**Committed — this is the source:** `package.json`, `package-lock.json`,
`capacitor.config.json`, `tools/_lib/mkandroidicons.mjs` and this file.

**`android/` is NOT committed.** It is 53 files of generated Gradle
scaffolding, and **every file in this repository is served by GitHub
Pages** — committing it would put all of it at `emortia.com/android/`.
Build output does not belong in a repo that is also a website, which is
the same reason the source workbooks are ignored.

Rebuild it from a fresh clone with:

```
npm install
npm run android:add
node tools/_lib/mkandroidicons.mjs
```

That was verified by deleting `android/` outright and running those three
commands: every one of the 65 files came back identical.

Also ignored: `node_modules/`, `www-unused/` (Capacitor insists on a
`webDir` even though the app never loads it), and any `*.keystore` or
`*.jks`.

## Icons

`node tools/_lib/mkandroidicons.mjs` fills the Android icon folders from
`icons/` — the same five PNGs the website and the PWA manifest already use.
No new art is drawn. Re-run it if the icon ever changes. The file's own
header explains which source goes where and why the maskable export is the
one used for the adaptive icon.
