/**
 * Plain working words. Text from a real run (an error message) reaches the lesson writer only as far as it consists of these words
 * and of tool and parameter names; everything else becomes "…". The list names kinds of things and what can happen to them. No word
 * here is also a common first name, a company or a place (so not "mark", "bill", "will", "grace"): what is not listed is left out.
 */
const WORDS = `
a about above absolute accepted access added after again all allowed already also an and another any are argument arguments array as at available
be because been before below between block both but by call called can cannot case cell cells changed character characters check checks class code column columns command comma compile complete contains content contents copy correct could count create created current
data declared default defined did different digits directory do does done double draft duplicate each edit either element empty encoding end ended entry equal error errors every exact exceeds exist exists exit expected export expression extra
fail failed failing false field fields file files find finished first folder folders for format found from full function
get given got greater had has have header heading how id identical if import in incomplete indentation index input inserted inside instead integer into invalid is it item items its
key keys kind known last least length less letter letters limit line lines list local long longer longest
made make many match matched matches matching maximum mean message method minimum missing mismatch mode module more most multiple must
name named names near nearest new next no none not nothing null number numbers
object occurrence occurrences of old on once one only open operation option or order other out output outside over own
page parameter parameters parse part passed path paths pattern place position present previous program project property provided
quote quotes range read reading received record records relative repeated replace replaced report request required result results return returned row rows rule rules run running
same saved schema script search second section see separator sequence several sheet should single size smaller some source space spaces start started statement step still stopped string strings structure such summary supported syntax
table target template test tests text than that the their them then there these they this through times to token too total totals true two type types
undefined unexpected unique unknown unless unsupported until up update updated use used using value values variable version was were what when where which while whole width with within without word words works workspace would write written wrong
yes yet you your zero`;
const KNOWN = new Set(WORDS.split(/\s+/).filter(Boolean));

/** The text with everything but plain working words and the given names taken out. */
export function plainWords(text: string, names: ReadonlySet<string>, max = 300): string {
  const kept = String(text ?? '').slice(0, 4_000).split(/[^A-Za-z0-9_]+/).filter(Boolean).map((w) => (names.has(w) ? w : KNOWN.has(w.toLowerCase()) ? w.toLowerCase() : '…'));
  return kept.filter((w, i) => w !== '…' || kept[i - 1] !== '…').join(' ').slice(0, max).trim();
}
