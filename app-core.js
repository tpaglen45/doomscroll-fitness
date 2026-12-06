(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.AppCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    function safeJsonParse(raw, fallback, validator) {
        if (!raw) return fallback;
        try {
            const value = JSON.parse(raw);
            return !validator || validator(value) ? value : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function parseCsvRow(line) {
        const values = [];
        let value = '';
        let quoted = false;
        for (let i = 0; i < line.length; i++) {
            const char = line[i];
            if (char === '"' && quoted && line[i + 1] === '"') {
                value += '"';
                i++;
            } else if (char === '"') quoted = !quoted;
            else if (char === ',' && !quoted) {
                values.push(value);
                value = '';
            } else value += char;
        }
        values.push(value);
        return values;
    }

    function historyFromCsv(csv, program) {
        const sessions = new Map();
        csv.trim().split(/\r?\n/).slice(1).forEach(line => {
            if (!line.trim()) return;
            const [date, weekValue, day, name, exercise, setValue, weightValue, repsValue] = parseCsvRow(line);
            const week = Number(weekValue);
            const setNumber = Number(setValue);
            const weight = Number(weightValue);
            const reps = Number(repsValue);
            if (!date || !name || !exercise || ![week, setNumber, weight, reps].every(Number.isFinite)) return;
            const workout = program.find(item => item.week === week && item.name === name);
            const id = workout ? workout.id : `w${week}-${name.toLowerCase().replace(/\s+/g, '-')}`;
            const key = `${date}|${id}`;
            if (!sessions.has(key)) sessions.set(key, { date, id, type: id, name, week, day, sets: {} });
            const session = sessions.get(key);
            if (!session.sets[exercise]) session.sets[exercise] = [];
            session.sets[exercise].push({ setNumber, weight, reps });
        });
        return Array.from(sessions.values()).map(session => {
            Object.keys(session.sets).forEach(exercise => {
                session.sets[exercise].sort((a, b) => a.setNumber - b.setNumber);
                session.sets[exercise] = session.sets[exercise].map(({ weight, reps }) => ({ weight, reps }));
            });
            return session;
        });
    }

    function mergeHistory(current, bundled) {
        const result = current.slice();
        const keys = new Set(current.map(s => `${s.date}|${s.id || s.type || s.name}`));
        bundled.forEach(session => {
            const key = `${session.date}|${session.id || session.type || session.name}`;
            if (!keys.has(key)) {
                result.push(session);
                keys.add(key);
            }
        });
        return result.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    }

    // Recommends the next workout: the first not-yet-done workout from the start of the program
    // week you're in. "Where you are" is the furthest workout you did *as recommended*; workouts
    // you picked yourself (offPlan) count as done but don't move you forward, so choosing a
    // different workout today never makes the app forget the one it recommended. Gaps in earlier
    // weeks are treated as intentional skips and never pulled back in.
    function getNextWorkout(program, history) {
        const done = new Set();
        let furthest = -1;
        history.forEach(session => {
            if (!session) return;
            const id = session.id || session.type;
            const index = program.findIndex(workout => workout.id === id);
            if (index === -1) return;
            done.add(id);
            if (!session.offPlan && index > furthest) furthest = index;
        });
        let start = 0;
        if (furthest >= 0) {
            const week = program[furthest].week;
            start = program.findIndex(workout => workout.week === week);
        }
        for (let i = start; i < program.length; i++) {
            if (!done.has(program[i].id)) return program[i];
        }
        return null;
    }

    function completedWorkoutIds(history) {
        return new Set(history.filter(Boolean).map(session => session.id || session.type));
    }

    // Drops entries that would crash rendering (null, missing date, sets that aren't an object).
    function sanitizeHistory(history) {
        if (!Array.isArray(history)) return [];
        return history.filter(session => session && typeof session === 'object' && typeof session.date === 'string')
            .map(session => {
                const sets = {};
                if (session.sets && typeof session.sets === 'object' && !Array.isArray(session.sets)) {
                    Object.entries(session.sets).forEach(([name, list]) => {
                        if (!Array.isArray(list)) return;
                        sets[name] = list.filter(set => set && typeof set === 'object')
                            .map(set => ({ ...set, weight: Number(set.weight) || 0, reps: Number(set.reps) || 0 }));
                    });
                }
                return { ...session, sets };
            });
    }

    function csvCell(value) {
        let text = String(value == null ? '' : value);
        if (/^[=+\-@]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
    }

    function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[character]);
    }

    function escapeInlineSingleQuoted(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
            .replace(/\u2028/g, '\\u2028')
            .replace(/\u2029/g, '\\u2029');
    }

    function dateToStr(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    // Weights are stored in pounds. Kilogram entries are stored with enough precision
    // (0.001 lb) that they convert back to exactly what was typed.
    function convertWeight(weight, unit) {
        return unit === 'kg' ? Math.round(weight * 0.453592 * 4) / 4 : Math.round(weight * 10) / 10;
    }

    function storeWeight(weight, unit) {
        return unit === 'kg' ? Math.round(weight / 0.453592 * 1000) / 1000 : weight;
    }

    // Rest timer maths, based on wall-clock time so it stays right while the app is in the background.
    function timerRemaining(endsAt, now) {
        return Math.ceil((endsAt - now) / 1000);
    }

    function formatTimer(seconds) {
        const sign = seconds < 0 ? '+' : '';
        const abs = Math.abs(seconds);
        return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
    }

    return { safeJsonParse, parseCsvRow, historyFromCsv, mergeHistory, getNextWorkout, completedWorkoutIds, sanitizeHistory, timerRemaining, formatTimer, csvCell, escapeHtml, escapeInlineSingleQuoted, dateToStr, convertWeight, storeWeight };
});
