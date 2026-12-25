// Names a to-do's text may mention: runs of capitalised words ("Sarah Lin", "Harbour Capital"),
// longest first. A single capitalised word that only opens a sentence is not counted, nor are days
// and months. These are candidates only: each is checked against Contacts before it is used. The To do form looks these up in Contacts to fill in "Who" by itself.
const STOP = new Set(
  (
    "i i'm i'll i've i'd monday tuesday wednesday thursday friday saturday sunday january february march april may june july " +
    "august september october november december today tomorrow tonight ok q1 q2 q3 q4 am pm re fwd"
  ).split(" "),
);
const NAME_WORD = /^\p{Lu}[\p{L}'’-]+$/u;
const MAX_NAMES = 3;

function clean(word: string): string {
  return word
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")
    .replace(/['’]s$/i, "");
}

export function namesInTitle(title: string): string[] {
  const runs: string[][] = [];
  let run: string[] = [];
  let runOpensSentence = false;
  let opensSentence = true;
  const close = () => {
    // A run that opens a sentence usually starts with the verb ("Call Sarah Lin"): the run without its
    // first word is the likelier name, and the whole run is kept as well ("Sarah Lin wants ...").
    if (run.length > 0 && !runOpensSentence) runs.push(run);
    else if (run.length > 1) runs.push(run.slice(1), run);
    run = [];
  };
  for (const raw of title.split(/\s+/)) {
    if (raw === "") continue;
    const word = clean(raw);
    const isName = NAME_WORD.test(word) && !STOP.has(word.toLowerCase());
    if (isName) {
      if (run.length === 0) runOpensSentence = opensSentence;
      run.push(word);
    } else close();
    // A word that ends a sentence, or a possessive, ends the run too.
    if (/[.!?:;,]$/.test(raw) || /['’]s[^\p{L}]*$/iu.test(raw)) close();
    opensSentence = /[.!?]$/.test(raw);
  }
  close();
  const seen = new Set<string>();
  return runs
    .map((r) => r.join(" "))
    .filter((n) => (seen.has(n.toLowerCase()) ? false : (seen.add(n.toLowerCase()), true)))
    .sort((a, b) => b.split(" ").length - a.split(" ").length)
    .slice(0, MAX_NAMES);
}

/** True when every word of `name` is a whole word of `full` ("Sarah" in "Sarah Lin", not "Sara" in "Sarah"). */
export function nameMatches(full: string, name: string): boolean {
  const words = full.toLowerCase().split(/[^\p{L}'’-]+/u).filter(Boolean);
  return name
    .toLowerCase()
    .split(/\s+/)
    .every((w) => words.includes(w));
}
