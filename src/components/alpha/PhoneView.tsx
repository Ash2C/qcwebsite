import styles from "./PhoneView.module.css";

// A phone with the Monsoon app on it, open on the Monsoon view of Contacts, drawn in markup after
// src/components/monsoon/MonsoonView.tsx and the app's bottom bar: a full stage is one line with a
// bar, a smaller one opens into a dot for every contact, high priority first. It is a picture, not
// the app: nothing in it can be pressed and every name and number is made up.

type Row = { label: string; count: number; added?: number; movedIn?: number; high?: number; bar?: number };
const ROWS: Row[] = [
  { label: "New", count: 60, added: 8, bar: 100 },
  { label: "Researched", count: 40, added: 3, movedIn: 5, bar: 67 },
  { label: "Contacted", count: 26, movedIn: 4, high: 9 },
  { label: "In conversation", count: 14, movedIn: 2, high: 8 },
  { label: "Meeting", count: 7, movedIn: 1, high: 6 },
  { label: "Won", count: 3, movedIn: 1, high: 3 },
];
// The dots that have just rained in, as "row-dot", and the one whose name shows.
const FRESH = new Set(["2-25", "3-13", "5-2"]);
const PICKED = "4-2";
const PICKED_NAME = "Priya Mehta · Calder Robotics";

const ICON = { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export default function PhoneView() {
  return (
    <div className={styles.phone} role="img" aria-label="The Monsoon app on a phone: every contact is a dot, falling stage by stage">
      <div className={styles.screen}>
        <span className={styles.island} />
        <div className={styles.topRow}>
          <svg width="15" height="22" viewBox="20 8 60 86" overflow="visible">
            <path d="M50 12 C50 12 23.5 44.5 23.5 63 A26.5 26.5 0 0 0 76.5 63 C76.5 44.5 50 12 50 12 Z" fill="#142848" stroke="#F5B83D" strokeWidth="4.5" strokeLinejoin="round" />
            <g fill="#F5B83D">
              <rect x="35" y="65" width="8" height="14" rx="1.6" />
              <rect x="46" y="57" width="8" height="22" rx="1.6" />
              <rect x="57" y="47" width="8" height="32" rx="1.6" />
            </g>
          </svg>
        </div>
        <div className={styles.card}>
          {ROWS.map((r, i) => (
            <div key={r.label} className={styles.row}>
              <div className={styles.head}>
                <span className={styles.label}>{r.label}</span>
                <span className={styles.count}>{r.count}</span>
                <span className={styles.week}>
                  {r.added ? <span>{`+${r.added}`}</span> : null}
                  {r.movedIn ? <span>{`↓${r.movedIn}`}</span> : null}
                </span>
                <span className={styles.barSlot}>{r.bar ? <span className={styles.bar} style={{ width: `${r.bar}%` }} /> : null}</span>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`${styles.chevron} ${r.bar ? "" : styles.open}`}>
                  <path d="M9 6l6 6-6 6" />
                </svg>
              </div>
              {r.bar ? null : (
                <div className={styles.dots}>
                  {Array.from({ length: r.count }, (_, j) => {
                    const key = `${i}-${j}`;
                    return (
                      <span key={j} className={`${styles.cell} ${FRESH.has(key) ? styles.fresh : ""} ${key === PICKED ? styles.picked : ""}`}>
                        {FRESH.has(key) ? <span className={styles.ring} /> : null}
                        <span className={`${styles.dot} ${j < (r.high ?? 0) ? styles.high : ""}`} />
                        {key === PICKED ? <span className={styles.name}>{PICKED_NAME}</span> : null}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className={styles.bar5}>
          <span className={styles.nav}>
            <svg {...ICON}>
              <path d="M4 7h16M4 12h16M4 17h10" />
            </svg>
            To do
          </span>
          <span className={`${styles.nav} ${styles.on}`}>
            <svg {...ICON}>
              <g fill="currentColor" stroke="none">
                <circle cx="6" cy="6.5" r="2.2" />
                <circle cx="12" cy="6.5" r="2.2" />
                <circle cx="18" cy="6.5" r="2.2" />
                <circle cx="9" cy="13" r="2.2" />
                <circle cx="15" cy="13" r="2.2" />
                <circle cx="12" cy="19.5" r="2.2" />
              </g>
            </svg>
            Contacts
          </span>
          <span className={styles.ask}>Ask</span>
          <span className={styles.nav}>
            <svg {...ICON}>
              <path d="M12 5v14M5 12h14" />
            </svg>
            Add
          </span>
          <span className={styles.nav}>
            <svg {...ICON}>
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
            Search
          </span>
        </div>
      </div>
    </div>
  );
}
