import React from "react";
import ReactDOM from "react-dom/client";
// Fonts are bundled into the app by Vite (no network requests at runtime).
import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import "./App.css";
import { applyCachedAppearance } from "./lib/appearance";
import { startSky } from "./lib/sky";
import { applyCachedLanguage } from "./lib/i18n";
import App from "./App";
import { LauncherApp } from "./launcher/LauncherApp";
import { TimerWindow } from "./launcher/TimerWindow";

// The same bundle serves three windows: the main window, the quick launcher (declared in
// tauri.conf.json with url "index.html?window=launcher") and the window shown when a timer ends.
applyCachedAppearance();
startSky();
applyCachedLanguage();

const page = new URLSearchParams(window.location.search).get("window");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{page === "launcher" ? <LauncherApp /> : page === "timer" ? <TimerWindow /> : <App />}</React.StrictMode>,
);
