const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Core = require('../app-core.js');

const program = [
    { id: 'w1-upper-1', week: 1, name: 'Upper 1' },
    { id: 'w1-lower-1', week: 1, name: 'Lower 1' },
    { id: 'w1-upper-2', week: 1, name: 'Upper 2' }
];

test('safe JSON parsing recovers from malformed and wrong-shaped storage', () => {
    assert.deepEqual(Core.safeJsonParse('{bad', [], Array.isArray), []);
    assert.deepEqual(Core.safeJsonParse('{}', [], Array.isArray), []);
    assert.deepEqual(Core.safeJsonParse('[1]', [], Array.isArray), [1]);
});

test('CSV import groups sets into sessions, orders sets, and skips malformed rows', () => {
    const csv = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-history.csv'), 'utf8');
    const history = Core.historyFromCsv(csv, program);
    assert.equal(history.length, 3);
    const upper = history.find(s => s.id === 'w1-upper-1');
    assert.deepEqual(upper.sets['Chest Press'], [{ weight: 100, reps: 10 }, { weight: 110, reps: 8 }]);
    assert.ok(upper.sets['Row, "Seated"']);
    const lower = history.find(s => s.id === 'w1-lower-1');
    assert.deepEqual(lower.sets['Leg Press'].map(s => s.weight), [180, 200]);
    assert.equal(history.find(s => s.name === 'Mystery Day').id, 'w9-mystery-day');
});

test('history merge deduplicates by workout and date while preserving current data', () => {
    const current = [{ date: '2026-01-01', id: 'w1-upper-1', sets: { Press: [{ weight: 99, reps: 1 }] } }];
    const bundled = [
        { date: '2026-01-01', id: 'w1-upper-1', sets: { Press: [{ weight: 10, reps: 10 }] } },
        { date: '2026-01-02', id: 'w1-lower-1', sets: {} }
    ];
    const merged = Core.mergeHistory(current, bundled);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].sets.Press[0].weight, 99);
});

test('progression follows furthest completed ID, not number of records', () => {
    const history = [
        { id: 'w1-upper-1' },
        { id: 'w1-upper-1' },
        { id: 'w1-lower-1' }
    ];
    assert.equal(Core.getNextWorkout(program, history).id, 'w1-upper-2');
    assert.equal(Core.getNextWorkout(program, [...history, { id: 'w1-upper-2' }]), null);
});

test('CSV export escapes quotes and neutralizes spreadsheet formulas', () => {
    assert.equal(Core.csvCell('Farmer "Carry"'), '"Farmer ""Carry"""');
    assert.equal(Core.csvCell('=2+2'), '"\'=2+2"');
});

test('HTML escaping neutralizes stored markup', () => {
    assert.equal(Core.escapeHtml('<img src=x onerror="bad">'), '&lt;img src=x onerror=&quot;bad&quot;&gt;');
    assert.equal(Core.escapeInlineSingleQuoted("x&apos;);alert(1)//"), "x&amp;apos;);alert(1)//");
    assert.equal(Core.escapeInlineSingleQuoted("line\nbreak"), 'line\\nbreak');
});

test('out-of-order workouts: a skipped workout in the current week is offered first', () => {
    const twoWeeks = [
        { id: 'a1', week: 1 }, { id: 'b1', week: 1 }, { id: 'c1', week: 1 },
        { id: 'a2', week: 2 }, { id: 'b2', week: 2 }
    ];
    assert.equal(Core.getNextWorkout(twoWeeks, []).id, 'a1');
    assert.equal(Core.getNextWorkout(twoWeeks, [{ id: 'a1' }, { id: 'c1' }]).id, 'b1');
    assert.equal(Core.getNextWorkout(twoWeeks, [{ id: 'a1' }, { id: 'c1' }, { id: 'b1' }]).id, 'a2');
    // A skip in an earlier week is not pulled back in.
    assert.equal(Core.getNextWorkout(twoWeeks, [{ id: 'a1' }, { id: 'b2' }]).id, 'a2');
    assert.equal(Core.getNextWorkout(twoWeeks, [null, { id: 'unknown' }]).id, 'a1');
    // Workouts picked off-plan count as done but don't move the recommendation forward.
    assert.equal(Core.getNextWorkout(twoWeeks, [{ id: 'a1' }, { id: 'a2', offPlan: true }]).id, 'b1');
    assert.equal(Core.getNextWorkout(twoWeeks, [{ id: 'a1' }, { id: 'a2', offPlan: true }, { id: 'b1' }, { id: 'c1' }]).id, 'b2');
    assert.equal(Core.getNextWorkout(twoWeeks, [{ id: 'a1' }, { id: 'b1' }, { id: 'c1' }, { id: 'a2' }, { id: 'b2' }]), null);
});

test('history sanitizing drops entries that would crash rendering', () => {
    const clean = Core.sanitizeHistory([null, 5, { name: 'no date' }, { date: '2026-01-01', sets: { A: [null, { weight: '10', reps: '5' }], B: 'x' } }]);
    assert.equal(clean.length, 1);
    assert.deepEqual(clean[0].sets, { A: [{ weight: 10, reps: 5 }] });
    assert.deepEqual(Core.sanitizeHistory({}), []);
});

test('weights round-trip exactly in kg and display cleanly in lbs', () => {
    assert.equal(Core.dateToStr(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
    assert.equal(Core.convertWeight(100, 'kg'), 45.25);
    [20, 22.5, 47.5, 61.25, 100].forEach(kg => {
        assert.equal(Core.convertWeight(Core.storeWeight(kg, 'kg'), 'kg'), kg);
    });
    assert.equal(Core.convertWeight(Core.storeWeight(22.5, 'kg'), 'lbs'), 49.6);
    assert.equal(Core.storeWeight(135, 'lbs'), 135);
});

test('rest timer counts from wall-clock end time and shows overtime', () => {
    assert.equal(Core.timerRemaining(10000, 0), 10);
    assert.equal(Core.timerRemaining(10000, 9500), 1);
    assert.equal(Core.timerRemaining(10000, 33000), -23);
    assert.equal(Core.formatTimer(90), '1:30');
    assert.equal(Core.formatTimer(-23), '+0:23');
});
