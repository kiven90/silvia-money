import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, MemoryRouter } from "react-router-dom";
import App from "./App";
import { EMBEDDED } from "./env";
import "./index.css";

const Router = EMBEDDED ? MemoryRouter : BrowserRouter;

/** Quando i dati cambiano da un altro dispositivo (o da un ripristino) l'app riparte da capo. */
function Root() {
  const [gen, setGen] = useState(0);
  useEffect(() => {
    const f = () => setGen((g) => g + 1);
    window.addEventListener("silvia:data-changed", f);
    return () => window.removeEventListener("silvia:data-changed", f);
  }, []);
  return (
    <Router key={gen}>
      <App />
    </Router>
  );
}

function render() {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>,
  );
}

if (EMBEDDED) import("./local/bridge").then((m) => m.startArtifact()).then(render, () => undefined);
else render();

if (!EMBEDDED && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker?.register("/sw.js").catch(() => undefined));
}
