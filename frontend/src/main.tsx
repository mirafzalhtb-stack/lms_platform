import React from "react";
import ReactDOM from "react-dom/client";
import "./core/i18n";
import App from "./App";
import { initFrontendSentry } from "./core/sentry";
import "./index.css";

initFrontendSentry();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
