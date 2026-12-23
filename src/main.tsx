import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./style.css";
import "./execution.css";
import "./composer.css";
import "./settings.css";
import "./chat.css";
import { applyTheme } from "./theme";
import { I18nProvider } from "./i18n";
import { start } from "./start";
applyTheme();

const root = ReactDOM.createRoot(document.getElementById("root")!);
if (new URLSearchParams(location.search).has("voice"))
  // The small window that only asks for the microphone.
  void import("./VoiceCapture").then(({ default: VoiceCapture }) => root.render(<VoiceCapture />));
else
  void start().then(() =>
    root.render(
      <React.StrictMode>
        <I18nProvider>
          <App />
        </I18nProvider>
      </React.StrictMode>,
    ),
  );
