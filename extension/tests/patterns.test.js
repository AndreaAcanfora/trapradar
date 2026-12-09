// Minimal dependency-free test runner for the heuristics engine.
// Run with: node tests/patterns.test.js

const assert = require("node:assert");
const { scanTextNode, CATEGORIES, COUNTDOWN_REGEX, parseCountdown, classifyCountdown } = require("../src/patterns.js");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL - ${name}`);
    console.error(err);
  }
}

test("detects auto-renewal subscription language (IT)", () => {
  const r = scanTextNode("L'abbonamento si rinnova automaticamente ogni mese salvo disdetta.");
  assert.ok(r.some((f) => f.category === CATEGORIES.HIDDEN_SUBSCRIPTION));
});

test("detects auto-renewal subscription language (EN)", () => {
  const r = scanTextNode("Your subscription automatically renews unless you cancel before the trial ends.");
  assert.ok(r.some((f) => f.category === CATEGORIES.HIDDEN_SUBSCRIPTION));
});

test("detects added checkout fees", () => {
  const r = scanTextNode("Totale prodotto 19,90 euro + contributo spese di 4,90 euro");
  assert.ok(r.some((f) => f.category === CATEGORIES.ADDED_COST));
});

test("detects confirmshaming decline text", () => {
  const r = scanTextNode("No, preferisco pagare il prezzo pieno");
  assert.ok(r.some((f) => f.category === CATEGORIES.CONFIRMSHAMING));
});

test("detects scarcity / urgency claims", () => {
  const r = scanTextNode("Attenzione: solo 3 rimasti a questo prezzo!");
  assert.ok(r.some((f) => f.category === CATEGORIES.FAKE_URGENCY));
});

test("detects phone-only cancellation", () => {
  const r = scanTextNode("Per disdire chiama il nostro numero verde dal lunedi al venerdi");
  assert.ok(r.some((f) => f.category === CATEGORIES.HARD_TO_CANCEL));
});

test("does not flag neutral text", () => {
  const r = scanTextNode("Grazie per il tuo ordine, la consegna e prevista in 3 giorni lavorativi.");
  assert.strictEqual(r.length, 0);
});

test("parses hh:mm:ss countdowns", () => {
  assert.deepStrictEqual(parseCountdown("Offerta valida ancora 01:02:03"), { seconds: 3723, resolution: 1 });
});

test("parses day/hour countdowns", () => {
  assert.ok(COUNTDOWN_REGEX.test("2g 5h"));
  assert.deepStrictEqual(parseCountdown("2g 5h"), { seconds: 2 * 86400 + 5 * 3600, resolution: 3600 });
  assert.deepStrictEqual(parseCountdown("3 days 4 hours"), { seconds: 3 * 86400 + 4 * 3600, resolution: 3600 });
  assert.strictEqual(parseCountdown("Consegna in 3 giorni lavorativi"), null);
});

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 0, 1);

test("records a countdown seen for the first time", () => {
  const r = classifyCountdown(undefined, { seconds: 600, resolution: 1 }, T0);
  assert.strictEqual(r.status, "new");
  assert.deepStrictEqual(r.record, { deadline: T0 + 600 * 1000, firstSeen: T0 });
});

test("does not flag a genuine countdown that keeps its deadline", () => {
  const prior = { deadline: T0 + 60 * MIN, firstSeen: T0 };
  // 10 minutes later the timer shows 50 minutes left (+1 s of render lag).
  const r = classifyCountdown(prior, { seconds: 50 * 60 + 1, resolution: 1 }, T0 + 10 * MIN);
  assert.strictEqual(r.status, "ok");
  assert.strictEqual(r.record, null);
});

test("flags a countdown that restarts on every visit", () => {
  const prior = { deadline: T0 + 15 * MIN, firstSeen: T0 };
  // 10 minutes later it shows 15 minutes left again.
  const r = classifyCountdown(prior, { seconds: 15 * 60, resolution: 1 }, T0 + 10 * MIN);
  assert.strictEqual(r.status, "reset");
});

test("waits before judging a countdown seen moments ago", () => {
  const prior = { deadline: T0 + 15 * MIN, firstSeen: T0 };
  const r = classifyCountdown(prior, { seconds: 15 * 60, resolution: 1 }, T0 + 30 * 1000);
  assert.strictEqual(r.status, "pending");
});

test("tolerates the coarse resolution of day/hour countdowns", () => {
  const prior = { deadline: T0 + 2 * 86400 * 1000, firstSeen: T0 };
  // 20 minutes later "2g 0h" is still shown: the hour digit has not ticked yet.
  const r = classifyCountdown(prior, { seconds: 2 * 86400, resolution: 3600 }, T0 + 20 * MIN);
  assert.strictEqual(r.status, "ok");
});

test("flags an expired countdown that shows its initial value again", () => {
  const prior = { deadline: T0 + 15 * MIN, firstSeen: T0 };
  const r = classifyCountdown(prior, { seconds: 15 * 60, resolution: 1 }, T0 + 3 * 60 * MIN);
  assert.strictEqual(r.status, "reset");
});

test("starts over when the recorded deadline has passed", () => {
  const prior = { deadline: T0 + 5 * MIN, firstSeen: T0 };
  const now = T0 + 60 * MIN;
  const r = classifyCountdown(prior, { seconds: 600, resolution: 1 }, now);
  assert.strictEqual(r.status, "new");
  assert.deepStrictEqual(r.record, { deadline: now + 600 * 1000, firstSeen: now });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
