import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Quant Cloud | AI analysts for serious research",
  description:
    "Configurable AI analysts for company, industry, thematic, and private-market research. Built around your sources, methods, and output format.",
  metadataBase: new URL("https://quantcloud.com"),
  // The raindrop mark on every page of the site: the browser tab, bookmarks, the iPhone home screen
  // and the small icon search engines show beside a result. Pages do not set their own icons, so
  // these apply everywhere. /favicon.ico is the same mark for anything that asks for that path.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/monsoon/icon-marigold.svg", type: "image/svg+xml" },
      { url: "/monsoon/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/monsoon/apple-touch-icon.png",
  },
  openGraph: {
    title: "Quant Cloud | AI analysts for serious research",
    description:
      "AI analysts built around your research universe, methods, and house format.",
    url: "https://quantcloud.com",
    siteName: "Quant Cloud",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Quant Cloud | AI analysts for serious research",
    description:
      "AI analysts built around your research universe, methods, and house format.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The Monsoon light / dark switch marks <html> with data-theme before React starts
    // (components/monsoon/theme.ts), so that one attribute may differ from what the server sent.
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${jetbrains.variable}`}>
      <body>{children}</body>
    </html>
  );
}
