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
import { OpeningScene } from "./components/OpeningScene";
import { LauncherApp } from "./launcher/LauncherApp";
import { FocusWindow } from "./launcher/FocusWindow";
import { TimerWindow } from "./launcher/TimerWindow";
import { InstallWindow } from "./launcher/InstallWindow";
import { ScreenWindow } from "./screen/ScreenWindow";

// The same bundle serves six windows: the main window, the quick launcher (declared in
// tauri.conf.json with url "index.html?window=launcher"), the window shown when a timer ends,
// the clock of a focus time, the tools shown over a copy of the screen and the install window.
applyCachedAppearance();
startSky();
applyCachedLanguage();

const WINDOWS: Record<string, React.ReactNode> = {
  launcher: <LauncherApp />,
  timer: <TimerWindow />,
  focus: <FocusWindow />,
  screen: <ScreenWindow />,
  install: <InstallWindow />,
};

const page = new URLSearchParams(window.location.search).get("window");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {(page && WINDOWS[page]) || (
      <>
        <App />
        <OpeningScene />
      </>
    )}
  </React.StrictMode>,
);
