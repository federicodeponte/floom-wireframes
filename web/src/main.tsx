import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { BrandingProvider } from "./lib/branding";
import "./globals.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrandingProvider>
      <App />
    </BrandingProvider>
  </React.StrictMode>,
);
