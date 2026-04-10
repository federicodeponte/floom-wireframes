import { useState, useEffect, useRef } from "react";
import { Upload } from "lucide-react";
import { api } from "@/lib/api";
import { useBranding, DEFAULT_BRACKET_SVG } from "@/lib/branding";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function BrandingSettings() {
  const { branding, refresh } = useBranding();
  const [form, setForm] = useState(branding);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showRawSvg, setShowRawSvg] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setForm(branding);
  }, [branding]);

  // Merge product_name and logo_text into a single "Instance name"
  function setInstanceName(name: string) {
    setForm({ ...form, product_name: name, logo_text: name });
  }

  async function save() {
    setSaving(true);
    try {
      await api.updateBranding(form);
      await refresh();
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } finally {
      setSaving(false);
    }
  }

  function reset() {
    setForm({
      product_name: "Floom Docker",
      logo_text: "Floom Docker",
      logo_svg: "",
      primary_color: "#059669",
      background_color: "#fafaf7",
    });
  }

  function handleSvgFile(file: File) {
    if (!file.name.endsWith(".svg") && file.type !== "image/svg+xml") return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result as string;
      setForm({ ...form, logo_svg: text });
    };
    reader.readAsText(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) handleSvgFile(file);
  }

  const logoHtml = form.logo_svg || DEFAULT_BRACKET_SVG;
  const hasCustomLogo = !!form.logo_svg.trim();

  return (
    <div>
      <div className="flex items-baseline justify-between mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Branding</h1>
        <p className="text-sm text-muted-foreground hidden sm:block">Customize the look of your instance</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardContent className="p-6 flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="instance-name">Instance name</Label>
              <Input
                id="instance-name"
                value={form.product_name}
                onChange={(e) => setInstanceName(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                Shown on the login page and navigation bar
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>Logo (SVG)</Label>
              {/* Preview */}
              <div className="flex items-center gap-3 mb-1">
                <div
                  className="flex items-center justify-center size-10 rounded border border-border bg-muted/30"
                  style={{ color: "#161512" }}
                  dangerouslySetInnerHTML={{ __html: logoHtml }}
                />
                <span className="text-xs text-muted-foreground">
                  {hasCustomLogo ? "Custom logo" : "Using default logo"}
                </span>
                {hasCustomLogo && (
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, logo_svg: "" })}
                    className="text-xs text-muted-foreground hover:text-foreground underline"
                  >
                    Remove
                  </button>
                )}
              </div>

              {/* Upload dropzone */}
              <div
                onDrop={handleDrop}
                onDragOver={(e) => e.preventDefault()}
                onClick={() => fileInputRef.current?.click()}
                className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/20 p-4 cursor-pointer hover:bg-muted/40 transition-colors"
              >
                <Upload className="size-5 text-muted-foreground" />
                <p className="text-xs text-muted-foreground text-center">
                  Drop an SVG file here, or click to browse
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".svg,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleSvgFile(file);
                  e.target.value = "";
                }}
              />

              {/* Raw SVG toggle for power users */}
              <button
                type="button"
                onClick={() => setShowRawSvg((v) => !v)}
                className="text-[11px] text-muted-foreground hover:text-foreground underline self-start"
              >
                {showRawSvg ? "Hide raw SVG" : "Paste raw SVG"}
              </button>
              {showRawSvg && (
                <Textarea
                  value={form.logo_svg}
                  onChange={(e) => setForm({ ...form, logo_svg: e.target.value })}
                  placeholder="Paste raw SVG markup"
                  className="font-mono text-xs min-h-[80px]"
                />
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="primary-color">Primary color</Label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.primary_color}
                  onChange={(e) => setForm({ ...form, primary_color: e.target.value })}
                  className="h-10 w-14 rounded border border-input cursor-pointer"
                />
                <Input
                  id="primary-color"
                  value={form.primary_color}
                  onChange={(e) => setForm({ ...form, primary_color: e.target.value })}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bg-color">Background color</Label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.background_color}
                  onChange={(e) => setForm({ ...form, background_color: e.target.value })}
                  className="h-10 w-14 rounded border border-input cursor-pointer"
                />
                <Input
                  id="bg-color"
                  value={form.background_color}
                  onChange={(e) => setForm({ ...form, background_color: e.target.value })}
                />
              </div>
            </div>

            <div className="flex items-center gap-2 pt-2">
              <Button
                onClick={save}
                disabled={saving}
                className="bg-[#059669] text-white hover:bg-[#047857]"
              >
                {saving ? "Saving..." : saved ? "Saved" : "Save changes"}
              </Button>
              <Button variant="ghost" onClick={reset}>Reset to defaults</Button>
            </div>
          </CardContent>
        </Card>

        <div>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
            Login preview
          </p>
          <Card className="p-0 overflow-hidden">
            <div
              className="min-h-[400px] w-full flex items-center justify-center p-8"
              style={{ backgroundColor: form.background_color }}
            >
              <div className="w-full max-w-[340px]">
                <div className="flex flex-col items-center mb-6">
                  <div
                    className="flex items-center justify-center mb-3 size-10"
                    style={{ color: "#161512" }}
                    dangerouslySetInnerHTML={{ __html: logoHtml }}
                  />
                  <div className="text-[12px] tracking-wide uppercase text-[#5a5850]">
                    {form.logo_text || "Product"}
                  </div>
                </div>
                <div
                  className="rounded-xl border p-5 bg-white"
                  style={{ borderColor: "#eceae4" }}
                >
                  <h1 className="text-lg font-semibold mb-1" style={{ color: "#161512" }}>
                    Sign in
                  </h1>
                  <p className="text-xs text-[#5a5850] mb-4">
                    Enter your password to continue.
                  </p>
                  <div className="flex flex-col gap-3">
                    <div className="h-9 rounded border border-[#eceae4] bg-white" />
                    <button
                      type="button"
                      className="h-9 rounded text-white text-sm font-medium"
                      style={{ backgroundColor: form.primary_color }}
                    >
                      Sign in
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
