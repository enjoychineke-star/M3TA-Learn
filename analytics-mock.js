// @ts-check
/**
 * M3taLearn — demo analytics "server".
 *
 * DEMO-ONLY CODE. When useMock is false in config.js, delete the <script> tag for this file from
 * analytics.html: the real numbers are computed by your API from the student's real study log and quiz
 * history, and returned in the shape documented above `request` in analytics.js.
 *
 * It is not real data. It is a deterministic generator, so the page looks the same every time you open it:
 *   - the last 52 days are all studied days (the dashboard says the streak is 52 days) and the last seven
 *     days use the exact minutes the dashboard shows,
 *   - subject averages and confidence come from the quiz module (evaluation-mock.js), so a quiz you take
 *     shows up here as soon as you open Analytics,
 *   - the GPA forecast moves with those numbers. It is an estimate with a range, never a promise.
 *
 * Exposes `window.M3AnalyticsMock`:
 *   analytics() → Promise<unknown>   (the same JSON the real endpoint returns)
 */
(() => {
  'use strict';

  /**
   * @typedef {{ name: string, score: number }} SubjectScore
   * @typedef {{ confidence: { percent: number }, subjects: SubjectScore[] }} EvalSnapshot
   */

  const DAY_MS = 86_400_000;
  /** The last seven days, oldest first. These are the numbers on the dashboard's weekly chart. */
  const LAST_WEEK = Object.freeze([128, 95, 160, 142, 176, 118, 204]);
  const STREAK_DAYS = 52;
  const HEATMAP_WEEKS = 53;

  /** Each subject's average a month ago, and its share of study time. */
  /** @type {Readonly<Record<string, { before: number, share: number }>>} */
  const SUBJECTS = Object.freeze({
    Algebra: { before: 89, share: 0.22 },
    Calculus: { before: 57, share: 0.36 },
    Statistics: { before: 72, share: 0.24 },
    Geometry: { before: 89, share: 0.18 },
  });

  /** @type {readonly { concept: string, subject: string, quizTopic: string | null, base: number, attempts: number }[]} */
  const CONCEPTS = Object.freeze([
    { concept: 'Integration by parts', subject: 'Calculus', quizTopic: 'Integration', base: 48, attempts: 18 },
    { concept: 'Separable equations', subject: 'Calculus', quizTopic: 'Differential Equations', base: 52, attempts: 14 },
    { concept: 'Chain rule with trig', subject: 'Calculus', quizTopic: 'Chain Rule', base: 58, attempts: 21 },
    { concept: 'Matrix inverse', subject: 'Algebra', quizTopic: 'Matrices', base: 63, attempts: 12 },
    { concept: 'Hypothesis testing', subject: 'Statistics', quizTopic: null, base: 66, attempts: 16 },
    { concept: 'Circle theorems', subject: 'Geometry', quizTopic: null, base: 71, attempts: 9 },
    { concept: 'Determinants', subject: 'Algebra', quizTopic: 'Matrices', base: 78, attempts: 11 },
  ]);

  /** What the subjects averaged before any quiz, used to move concept accuracy with the real averages. */
  /** @type {Readonly<Record<string, number>>} */
  const BASELINE = Object.freeze({ Algebra: 92, Calculus: 66, Statistics: 74, Geometry: 88 });

  /* ======================================================================
     Small helpers
     ====================================================================== */

  /** @param {number} n @param {number} lo @param {number} hi */
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  /** @param {number} n @returns {string} */
  const two = (n) => String(n).padStart(2, '0');
  /** Local calendar day as YYYY-MM-DD. @param {Date} d */
  const iso = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const sleep = (/** @type {number} */ ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  /** @param {Date} d @param {number} days @returns {Date} */
  function addDays(d, days) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12);
  }

  /** Monday of the week containing d. @param {Date} d @returns {Date} */
  function mondayOf(d) {
    return addDays(d, -((d.getDay() + 6) % 7));
  }

  /** FNV-1a, so the same date always gives the same "random" numbers. @param {string} text @returns {number} */
  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** @param {string} key @returns {number} a repeatable number in [0, 1) */
  function noise(key) {
    let t = (hash(key) + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** @returns {EvalSnapshot} */
  function evaluationSnapshot() {
    const fallback = { confidence: { percent: 82 }, subjects: Object.entries(BASELINE).map(([name, score]) => ({ name, score })) };
    const mock = /** @type {{ snapshot?: () => EvalSnapshot } | undefined} */ (Reflect.get(window, 'M3EvalMock'));
    if (!mock || typeof mock.snapshot !== 'function') return fallback;
    try {
      const snap = mock.snapshot();
      return snap.subjects.length > 0 ? snap : fallback;
    } catch {
      return fallback;
    }
  }

  /* ======================================================================
     Generators
     ====================================================================== */

  /**
   * One minute count per day, oldest first, from the Monday 52 weeks ago to today.
   * @param {Date} today
   * @returns {{ date: string, minutes: number }[]}
   */
  function buildHeatmap(today) {
    const first = addDays(mondayOf(today), -7 * (HEATMAP_WEEKS - 1));
    const total = Math.round((today.getTime() - first.getTime()) / DAY_MS) + 1;
    /** @type {{ date: string, minutes: number }[]} */
    const days = [];
    for (let i = 0; i < total; i += 1) {
      const day = addDays(first, i);
      const key = iso(day);
      const ago = Math.round((today.getTime() - day.getTime()) / DAY_MS);
      const weekend = day.getDay() === 0 || day.getDay() === 6;
      let minutes;
      if (ago < LAST_WEEK.length) {
        minutes = LAST_WEEK[LAST_WEEK.length - 1 - ago] ?? 0;
      } else if (ago < STREAK_DAYS) {
        minutes = Math.round(55 + noise(`m:${key}`) * 135 - (weekend ? 15 : 0));
      } else if (noise(`rest:${key}`) < 0.2) {
        minutes = 0;
      } else {
        const growth = 0.5 + 0.5 * (1 - ago / 364);
        minutes = Math.round((20 + noise(`m:${key}`) * 140) * growth);
      }
      days.push({ date: key, minutes: clamp(minutes, 0, 600) });
    }
    return days;
  }

  /** @param {number} confidence @param {number} index 0..11 @returns {number} */
  function growthPoint(confidence, index) {
    if (index === 11) return confidence;
    const wobble = (noise(`g:${index}`) - 0.5) * 4;
    return clamp(Math.round(confidence - (11 - index) * 2.1 + wobble), 5, 98);
  }

  /** @returns {Promise<unknown>} */
  async function analytics() {
    await sleep(650);
    const today = new Date();
    const snap = evaluationSnapshot();
    const heat = buildHeatmap(today);
    /** @type {Map<string, number>} */
    const byDay = new Map(heat.map((d) => [d.date, d.minutes]));
    const avg = Math.round(snap.subjects.reduce((sum, s) => sum + s.score, 0) / snap.subjects.length);

    // ---- Weekly performance: the last eight weeks, this one included
    const thisMonday = mondayOf(today);
    const weeks = Array.from({ length: 8 }, (_, i) => {
      const start = addDays(thisMonday, -7 * (7 - i));
      let minutes = 0;
      for (let d = 0; d < 7; d += 1) minutes += byDay.get(iso(addDays(start, d))) ?? 0;
      const current = i === 7;
      const elapsed = current ? ((today.getDay() + 6) % 7) + 1 : 7;
      const quizzes = Math.max(1, Math.round((2 + noise(`q:${iso(start)}`) * 4) * (elapsed / 7)));
      const score = current ? avg : clamp(Math.round(avg - (7 - i) * 1.5 + (noise(`w:${iso(start)}`) - 0.5) * 4), 35, 99);
      return { weekStart: iso(start), minutes, avgScore: score, quizzes, current };
    });

    // ---- Monthly performance: the last six calendar months
    const months = Array.from({ length: 6 }, (_, i) => {
      const first = new Date(today.getFullYear(), today.getMonth() - (5 - i), 1, 12);
      const key = `${first.getFullYear()}-${two(first.getMonth() + 1)}`;
      let minutes = 0;
      for (const [date, value] of byDay) if (date.startsWith(key)) minutes += value;
      const current = i === 5;
      const score = current ? avg : clamp(Math.round(avg - (5 - i) * 3 + (noise(`mo:${key}`) - 0.5) * 4), 35, 99);
      return { month: key, minutes, avgScore: score, current };
    });

    // ---- Subjects: score now, score a month ago, minutes in the last 30 days
    let last30 = 0;
    for (let i = 0; i < 30; i += 1) last30 += byDay.get(iso(addDays(today, -i))) ?? 0;
    const subjects = snap.subjects.map((s) => {
      const meta = SUBJECTS[s.name];
      return {
        name: s.name,
        score: s.score,
        previous: meta ? meta.before : s.score,
        minutes: Math.round(last30 * (meta?.share ?? 0.1)),
      };
    });

    // ---- Weak concepts: accuracy follows the subject's average, so quizzes move it
    const weakConcepts = CONCEPTS.map((c) => {
      const subject = snap.subjects.find((s) => s.name === c.subject);
      const prev = subjects.find((s) => s.name === c.subject);
      const shift = subject ? Math.round((subject.score - (BASELINE[c.subject] ?? subject.score)) * 0.6) : 0;
      const trend = subject && prev ? (subject.score > prev.previous + 1 ? 'up' : subject.score < prev.previous - 1 ? 'down' : 'flat') : 'flat';
      return { concept: c.concept, subject: c.subject, quizTopic: c.quizTopic, accuracy: clamp(c.base + shift, 5, 99), attempts: c.attempts, trend };
    }).sort((a, b) => a.accuracy - b.accuracy);

    // ---- Growth: weekly confidence for twelve weeks, ending at today's real value
    const confidence = snap.confidence.percent;
    const growth = Array.from({ length: 12 }, (_, i) => ({
      weekStart: iso(addDays(thisMonday, -7 * (11 - i))),
      confidence: growthPoint(confidence, i),
    }));

    // ---- Prediction: a forecast from recent growth, always shown with a range
    const GPA_SCALE = 5;
    const gpaNow = Math.round(clamp(4.78 + 0.012 * (avg - 80) + 0.008 * (confidence - 82), 0, GPA_SCALE) * 100) / 100;
    const recentSlope = ((growth[11]?.confidence ?? confidence) - (growth[7]?.confidence ?? confidence)) / 4;
    const HORIZON = 8;
    /** @type {{ weekStart: string, gpa: number, low: number, high: number, forecast: boolean }[]} */
    const series = [];
    for (let i = 4; i <= 11; i += 1) {
      const c = growth[i]?.confidence ?? confidence;
      const gpa = clamp(gpaNow - 0.008 * (confidence - c), 0, GPA_SCALE);
      series.push({ weekStart: growth[i]?.weekStart ?? iso(thisMonday), gpa: Math.round(gpa * 100) / 100, low: Math.round(gpa * 100) / 100, high: Math.round(gpa * 100) / 100, forecast: false });
    }
    for (let w = 1; w <= HORIZON; w += 1) {
      const gpa = clamp(gpaNow + 0.004 * recentSlope * w, 0, GPA_SCALE);
      const spread = 0.04 + 0.012 * w;
      series.push({
        weekStart: iso(addDays(thisMonday, 7 * w)),
        gpa: Math.round(gpa * 100) / 100,
        low: Math.round(clamp(gpa - spread, 0, GPA_SCALE) * 100) / 100,
        high: Math.round(clamp(gpa + spread, 0, GPA_SCALE) * 100) / 100,
        forecast: true,
      });
    }
    const end = series[series.length - 1] ?? { gpa: gpaNow, low: gpaNow, high: gpaNow };
    const weakest = [...subjects].sort((a, b) => a.score - b.score)[0];
    const weeklyHours = Math.round((last30 / 30) * 7 / 6) / 10;
    /** @type {string[]} */
    const basis = [
      `Your confidence has moved ${recentSlope >= 0 ? 'up' : 'down'} by about ${Math.abs(Math.round(recentSlope * 10) / 10)} points a week over the last month.`,
      `You are studying about ${weeklyHours} hours a week, which the forecast assumes you keep up.`,
    ];
    if (weakest) {
      const lift = Math.round(0.012 * ((75 - weakest.score) / snap.subjects.length) * 100) / 100;
      basis.push(weakest.score < 75
        ? `${weakest.name} (${weakest.score}%) is your weakest subject. Lifting it to 75% would add about +${lift.toFixed(2)} to the forecast.`
        : `${weakest.name} is your lowest subject at ${weakest.score}%, and it is already above 75%, so no single subject is holding the forecast back.`);
    }

    return {
      generatedAt: new Date().toISOString(),
      heatmap: { days: heat },
      weeks,
      months,
      subjects,
      weakConcepts,
      growth,
      prediction: { scale: GPA_SCALE, current: gpaNow, projected: end.gpa, low: end.low, high: end.high, horizonWeeks: HORIZON, series, basis },
    };
  }

  async function benchmarks() {
    await sleep(220);
    const snap = evaluationSnapshot();
    const avg = Math.round(snap.subjects.reduce((sum, s) => sum + s.score, 0) / snap.subjects.length);
    const natMean = 62;
    const subjects = snap.subjects.map((s) => {
      const natAvg = s.name === 'Algebra' ? 62 : s.name === 'Calculus' ? 56 : s.name === 'Statistics' ? 60 : 61;
      const delta = s.score - natAvg;
      const status = delta >= 5 ? 'leading' : delta >= -5 ? 'competitive' : 'lagging';
      return { subject: s.name, studentScore: s.score, nationalAverage: natAvg, cohortAverage: natAvg + 2, delta, status };
    });
    const natPct = clamp(Math.round((1 / (1 + Math.exp(-1.702 * ((avg - natMean) / 14)))) * 100), 1, 99);
    const cohPct = clamp(Math.round((1 / (1 + Math.exp(-1.702 * ((avg - 65) / 12)))) * 100), 1, 99);
    return {
      studentAverage: avg,
      nationalAverage: natMean,
      cohortAverage: 65,
      nationalPercentile: natPct,
      cohortPercentile: cohPct,
      subjects,
      rankSummary: `Performing at the ${natPct}th percentile nationally and ${cohPct}th percentile in your school cohort.`,
    };
  }

  async function earlyWarning() {
    await sleep(220);
    const snap = evaluationSnapshot();
    const avg = Math.round(snap.subjects.reduce((sum, s) => sum + s.score, 0) / snap.subjects.length);
    const grade = avg >= 75 ? 'A1' : avg >= 70 ? 'B2' : avg >= 65 ? 'B3' : avg >= 60 ? 'C4' : avg >= 50 ? 'C6' : 'E8';
    const flaggedSubjects = snap.subjects
      .filter((s) => s.score < 70)
      .map((s) => ({
        subject: s.name,
        currentScore: s.score,
        predictedGrade: s.score >= 60 ? 'C4' : s.score >= 50 ? 'C6' : 'D7',
        riskSeverity: s.score < 50 ? 'high' : 'moderate',
        reason: `Score ${s.score}% is below distinction threshold.`,
      }));
    const riskScore = clamp(Math.round((80 - avg) * 1.4), 8, 92);
    const riskLevel = riskScore >= 70 ? 'critical' : riskScore >= 45 ? 'high' : riskScore >= 25 ? 'moderate' : 'low';
    return {
      riskLevel,
      overallRiskScore: riskScore,
      daysInactive: 0,
      predictedWaecGrade: grade,
      flaggedSubjects,
      riskFactors: flaggedSubjects.length > 0
        ? [`${flaggedSubjects[0].subject} mastery (${flaggedSubjects[0].currentScore}%) requires targeted reinforcement.`]
        : ['No critical inactivity or grade collapse risks detected.'],
      interventions: flaggedSubjects.length > 0
        ? [`Complete 2 adaptive refresher quizzes in ${flaggedSubjects[0].subject} this week.`]
        : ['Maintain current study cadence and weekly spaced flashcards.'],
      assessedAt: new Date().toISOString(),
    };
  }

  async function macroHeatmap() {
    await sleep(240);
    return {
      totalTopicsAssessed: 6,
      systemicGapsCount: 3,
      nationalAverageMastery: 59,
      subjects: ['Biology', 'Chemistry', 'Mathematics', 'Physics'],
      executiveSummary: 'Macro curriculum analysis across 6 core syllabus topics (59% national average). Identified 3 systemic bottleneck topic(s) requiring targeted pedagogical intervention.',
      topicHeatmap: [
        { topicId: 'math-calc', topicName: 'Integration & Calculus Proofs', subject: 'Mathematics', nationalMasteryPercent: 46, difficultyTier: 'advanced', systemicGap: true, sampleSize: 16420, pedagogicalRecommendation: 'Systemic syllabus bottleneck. Emphasize step-by-step substitution and worked models.' },
        { topicId: 'chem-org', topicName: 'Organic Chemistry: Hydrocarbons', subject: 'Chemistry', nationalMasteryPercent: 49, difficultyTier: 'advanced', systemicGap: true, sampleSize: 15210, pedagogicalRecommendation: 'Systemic syllabus bottleneck. Use visual functional group drills and common trap debiasing.' },
        { topicId: 'math-circ', topicName: 'Circle Theorems & Deductive Proofs', subject: 'Mathematics', nationalMasteryPercent: 52, difficultyTier: 'advanced', systemicGap: true, sampleSize: 14800, pedagogicalRecommendation: 'Systemic syllabus bottleneck. Reinforce angle-subtended geometric intuition.' },
        { topicId: 'phys-elec', topicName: 'Electromagnetic Induction', subject: 'Physics', nationalMasteryPercent: 61, difficultyTier: 'intermediate', systemicGap: false, sampleSize: 13900, pedagogicalRecommendation: 'Moderate competency. Provide scaffolded problem sets with automated mistake explanations.' },
        { topicId: 'bio-cell', topicName: 'Cell Biology & Transport', subject: 'Biology', nationalMasteryPercent: 78, difficultyTier: 'foundational', systemicGap: false, sampleSize: 17150, pedagogicalRecommendation: 'Strong cohort retention. Reinforce with weekly speed-recall quizzes.' },
        { topicId: 'math-alg', topicName: 'Linear & Quadratic Algebra', subject: 'Mathematics', nationalMasteryPercent: 76, difficultyTier: 'foundational', systemicGap: false, sampleSize: 18240, pedagogicalRecommendation: 'Strong cohort retention. Maintain through spaced flashcard review.' },
      ],
    };
  }

  Reflect.set(window, 'M3AnalyticsMock', { analytics, benchmarks, earlyWarning, macroHeatmap });
})();
