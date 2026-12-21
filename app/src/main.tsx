import "./polyfills";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

try {
  const t = localStorage.getItem("lastcard-theme");
  document.documentElement.dataset.theme = t || "light";
} catch {
  /* ignore */
}

async function start() {
  if (window.location.search.includes("mock")) await import("./lib/mock");
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
start();
