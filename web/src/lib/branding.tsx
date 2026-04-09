import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import type { BrandingSettings } from "@/lib/types";

const DEFAULTS: BrandingSettings = {
  product_name: "Floom Docker",
  logo_text: "Floom Docker",
  logo_svg: "",
  primary_color: "#059669",
  background_color: "#fafaf7",
};

interface BrandingContextValue {
  branding: BrandingSettings;
  refresh: () => void;
}

const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULTS,
  refresh: () => {},
});

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<BrandingSettings>(DEFAULTS);

  async function load() {
    try {
      const data = await api.getBranding();
      setBranding(data);
      applyCssVars(data);
    } catch {
      // fall back to defaults
      applyCssVars(DEFAULTS);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <BrandingContext.Provider value={{ branding, refresh: load }}>
      {children}
    </BrandingContext.Provider>
  );
}

function applyCssVars(b: BrandingSettings) {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("--floom-primary", b.primary_color);
  document.documentElement.style.setProperty("--floom-bg", b.background_color);
  document.body.style.backgroundColor = b.background_color;
}

export function useBranding() {
  return useContext(BrandingContext);
}

export const DEFAULT_BRACKET_SVG = `<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M10 6 Q4 6 4 12 L4 36 Q4 42 10 42 L28 42 L44 24 L28 6 Z" fill="currentColor"/></svg>`;
