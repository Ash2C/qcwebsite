import type { Metadata, Viewport } from "next";
import { Figtree, Gloock } from "next/font/google";
import { THEME_SCRIPT } from "@/components/monsoon/theme";

// Brand type (quantcloudos/brain/brand.md): Figtree across the app, Gloock (font-display) for page titles.
const figtree = Figtree({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap" });
const gloock = Gloock({ subsets: ["latin"], weight: "400", variable: "--font-gloock", display: "swap" });

export const metadata: Metadata = {
  title: "Monsoon",
  // Replace (not merge with) the marketing Open Graph and Twitter cards inherited from the root layout.
  openGraph: { title: "Monsoon", siteName: "Monsoon", type: "website" },
  twitter: { card: "summary", title: "Monsoon" },
  robots: { index: false, follow: false },
  manifest: "/monsoon/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Monsoon", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F1F2EE" },
    { media: "(prefers-color-scheme: dark)", color: "#0C1A33" },
  ],
};

export default function MonsoonLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`min-h-dvh bg-ms-paper dark:bg-ms-night ${figtree.className} ${gloock.variable}`}>
      {/* The root body is dark; paint the canvas too so iOS overscroll shows no dark band. */}
      {/* A light or dark choice stored in this browser marks <html> before anything paints. */}
      <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      <style>{`html,body{background:#F1F2EE}@media (prefers-color-scheme:dark){html:not([data-theme=light]),html:not([data-theme=light]) body{background:#0C1A33}}html[data-theme=dark],html[data-theme=dark] body{background:#0C1A33}`}</style>
      {/* The keyboard focus ring (globals.css): blue on the light ground, marigold on the dark one. */}
      <style>{`html{--focus-ring:#14315F}@media (prefers-color-scheme:dark){html:not([data-theme=light]){--focus-ring:#F5B83D}}html[data-theme=dark]{--focus-ring:#F5B83D}`}</style>
      {children}
    </div>
  );
}
