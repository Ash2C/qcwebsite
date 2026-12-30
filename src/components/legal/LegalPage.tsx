import type { ReactNode } from "react";
import { Figtree, Gloock } from "next/font/google";
import styles from "./LegalPage.module.css";

const figtree = Figtree({ subsets: ["latin"], weight: ["400", "500", "600"], display: "swap" });
const gloock = Gloock({ subsets: ["latin"], weight: "400", variable: "--font-gloock", display: "swap" });

/** Where people write about privacy or the terms. */
export const LEGAL_EMAIL = "vincent@quantcloud.com";
export const LEGAL_DATE = "December 30, 2026";

export default function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={`${styles.page} ${figtree.className} ${gloock.variable}`}>
      <header className={styles.top}>
        <a className={styles.home} href="/">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={styles.logo} src="/monsoon/brand/monsoon-logo-marigold-on-dark.svg" alt="Monsoon" width={160} height={34} />
        </a>
      </header>
      <main className={styles.main}>
        <h1>{title}</h1>
        <p className={styles.date}>Effective {LEGAL_DATE}</p>
        {children}
      </main>
      <footer className={styles.foot}>
        <a href="/privacy">Privacy Policy</a>
        <a href="/terms">Terms of Service</a>
      </footer>
    </div>
  );
}
