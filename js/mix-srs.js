// ==================== MIX-SRS.JS — Interleaving & Smart SRS Engine ====================
// Pure utility module compatible with existing DATA, wq_custom_decks, wq_srs, wq_progress, wq_fc_unknown_map.
// Exposes window.WQMixSRS (and module.exports for Node self-checks).

(function (root) {
  'use strict';

  function getTodayISO(dateObj) {
    var d = dateObj || new Date();
    return d.toISOString().split('T')[0];
  }

  /**
   * Build unified selectable lesson catalog from built-in DATA, custom decks, and favorites.
   */
  function getAvailableLessons(dataObj, customDecks, favorites) {
    var lessons = [];

    if (dataObj && typeof dataObj === 'object') {
      Object.keys(dataObj).forEach(function (lvl) {
        if (lvl === 'custom') return;
        var arr = dataObj[lvl];
        if (!Array.isArray(arr) || arr.length === 0) return;
        lessons.push({
          id: 'hsk:' + lvl,
          label: lvl,
          type: 'hsk',
          count: arr.length,
          words: arr
        });
      });
    }

    if (Array.isArray(customDecks)) {
      customDecks.forEach(function (d, idx) {
        if (!d) return;
        var cid = d.cloudId || d.id || ('idx_' + idx);
        var words = Array.isArray(d.words) ? d.words : [];
        var count = Number(d.wordCount) || words.length || 0;
        if (count === 0 && words.length === 0) return;
        lessons.push({
          id: 'custom:' + cid,
          label: d.name || ('Bộ từ ' + (idx + 1)),
          type: 'custom',
          cloudId: d.cloudId || (typeof d.id === 'number' && d.id < 1000000000 ? d.id : null),
          count: count,
          words: words
        });
      });
    }

    if (Array.isArray(favorites) && favorites.length > 0) {
      lessons.push({
        id: 'favorites',
        label: 'Yêu thích',
        type: 'favorites',
        count: favorites.length,
        words: favorites
      });
    }

    return lessons;
  }

  /**
   * Flatten all unknown words across wq_fc_unknown_map into a single Set<hanzi>.
   */
  function buildUnknownWordSet(unknownMap) {
    var set = new Set();
    if (!unknownMap || typeof unknownMap !== 'object') return set;
    Object.keys(unknownMap).forEach(function (k) {
      var list = unknownMap[k];
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          if (list[i]) set.add(String(list[i]).trim());
        }
      }
    });
    return set;
  }

  /**
   * Gather candidate cards from selected lessonIds, tagging each with _sourceLesson
   * and deduplicating by Hanzi while preserving source context.
   */
  function collectCandidateCards(lessonIds, lessons) {
    if (!Array.isArray(lessonIds) || !lessonIds.length || !Array.isArray(lessons)) return [];
    var idSet = new Set(lessonIds);
    var seen = new Map();
    var candidates = [];

    for (var i = 0; i < lessons.length; i++) {
      var lesson = lessons[i];
      if (!lesson || !idSet.has(lesson.id) || !Array.isArray(lesson.words)) continue;
      for (var j = 0; j < lesson.words.length; j++) {
        var raw = lesson.words[j];
        if (!raw || !raw.h) continue;
        var key = String(raw.h).trim();
        if (!key) continue;
        if (!seen.has(key)) {
          var card = Object.assign({}, raw, {
            h: key,
            _sourceLesson: raw.levelGoc || lesson.label,
            _sourceLessonId: lesson.id
          });
          seen.set(key, candidates.length);
          candidates.push(card);
        }
      }
    }
    return candidates;
  }

  /**
   * Determine if a card is considered "weak" (forgotten / failed previously).
   */
  function isWeakCard(card, ctx) {
    if (!card || !card.h) return false;
    var key = String(card.h).trim();
    var srs = ctx.srsMap && ctx.srsMap[key];
    var failCount = srs ? (Number(srs.failCount) || 0) : 0;
    if (failCount > 0) return true;
    if (ctx.unknownSet && ctx.unknownSet.has(key)) return true;
    // Legacy SRS entries without failCount: reviewCount === 0 with a nextReview date means last answer was wrong
    if (srs && Number(srs.reviewCount) === 0 && srs.nextReview) return true;
    return false;
  }

  /**
   * Priority scoring formula:
   * - Due / overdue review (nextReview <= today): +50
   * - Never learned (not in learnedSet and no SRS record): +30
   * - Forget / fail penalty: +10 * failCount (min 1 if marked unknown in flashcard history)
   * - Random jitter: rng() * 15
   */
  function computePriorityScore(card, ctx) {
    var key = String(card.h).trim();
    var rng = (ctx && typeof ctx.rng === 'function') ? ctx.rng : Math.random;
    var todayStr = (ctx && ctx.todayStr) || getTodayISO();
    var srs = ctx && ctx.srsMap ? ctx.srsMap[key] : null;
    var learnedSet = ctx && ctx.learnedSet ? ctx.learnedSet : new Set();
    var unknownSet = ctx && ctx.unknownSet ? ctx.unknownSet : new Set();

    var score = 0;

    if (srs && srs.nextReview && srs.nextReview <= todayStr) {
      score += 50;
    }

    if (!learnedSet.has(key) && !srs) {
      score += 30;
    }

    var failCount = srs ? (Number(srs.failCount) || 0) : 0;
    if (failCount === 0 && (unknownSet.has(key) || (srs && Number(srs.reviewCount) === 0 && srs.nextReview))) {
      failCount = 1;
    }
    if (failCount > 0) {
      score += 10 * failCount;
    }

    score += rng() * 15;
    return score;
  }

  /**
   * Standard Fisher-Yates shuffle returning a new shuffled array.
   */
  function fisherYatesShuffle(arr, rng) {
    var randomFn = typeof rng === 'function' ? rng : Math.random;
    var out = Array.isArray(arr) ? arr.slice() : [];
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(randomFn() * (i + 1));
      var tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /**
   * Main entry: build an interleaved Mix study session from selected lessons.
   * options:
   * - lessonIds: string[]
   * - lessons: Lesson[] (from getAvailableLessons)
   * - mode: 'smart' (default) | 'random' | 'weak'
   * - limit: number | 'all' | 0
   * - direction: 'normal' | 'reversed' | 'mixed'
   * - srsMap, learnedList, unknownMap, todayStr, rng
   */
  function buildMixSession(options) {
    var opts = options || {};
    var rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    var mode = opts.mode || 'smart';
    var direction = opts.direction || 'normal';
    var rawLimit = opts.limit;
    var limitNum = (rawLimit === 'all' || rawLimit === null || rawLimit === undefined || rawLimit === '' || Number(rawLimit) <= 0)
      ? Infinity
      : Math.floor(Number(rawLimit));

    var candidates = collectCandidateCards(opts.lessonIds || [], opts.lessons || []);
    var learnedSet = new Set(Array.isArray(opts.learnedList) ? opts.learnedList : []);
    var unknownSet = buildUnknownWordSet(opts.unknownMap);
    var ctx = {
      srsMap: opts.srsMap || {},
      learnedSet: learnedSet,
      unknownSet: unknownSet,
      todayStr: opts.todayStr || getTodayISO(),
      rng: rng
    };

    var weakCount = 0;
    for (var k = 0; k < candidates.length; k++) {
      if (isWeakCard(candidates[k], ctx)) weakCount++;
    }

    var selected;
    if (mode === 'random') {
      selected = fisherYatesShuffle(candidates, rng).slice(0, limitNum);
    } else {
      var pool = mode === 'weak'
        ? candidates.filter(function (c) { return isWeakCard(c, ctx); })
        : candidates;

      var scored = pool.map(function (c) {
        return { card: c, score: computePriorityScore(c, ctx) };
      });
      scored.sort(function (a, b) { return b.score - a.score; });

      var topN = scored.slice(0, limitNum).map(function (item) {
        return Object.assign({}, item.card, { _priorityScore: Math.round(item.score * 10) / 10 });
      });

      // Break lesson/score clustering with Fisher-Yates shuffle
      selected = fisherYatesShuffle(topN, rng);
    }

    var cards = selected.map(function (card) {
      var isReversed = false;
      if (direction === 'reversed') isReversed = true;
      else if (direction === 'mixed') isReversed = rng() < 0.5;
      return Object.assign({}, card, {
        isReversed: isReversed,
        _requeued: false
      });
    });

    return {
      cards: cards,
      totalCandidates: candidates.length,
      weakCount: weakCount,
      mode: mode,
      direction: direction,
      limit: Number.isFinite(limitNum) ? limitNum : 'all'
    };
  }

  /**
   * Clone a forgotten card and re-insert into the active session queue at currentIndex + 3
   * (or at the end if fewer than 3 cards remain), mutating queue in place and returning insert index.
   */
  function requeueForgottenCard(queue, currentIndex, card) {
    if (!Array.isArray(queue) || !card) return -1;
    var clone = Object.assign({}, card, { _requeued: true });
    var insertAt = Math.min(queue.length, currentIndex + 3);
    queue.splice(insertAt, 0, clone);
    return insertAt;
  }

  var api = {
    getTodayISO: getTodayISO,
    getAvailableLessons: getAvailableLessons,
    buildUnknownWordSet: buildUnknownWordSet,
    collectCandidateCards: collectCandidateCards,
    isWeakCard: isWeakCard,
    computePriorityScore: computePriorityScore,
    fisherYatesShuffle: fisherYatesShuffle,
    buildMixSession: buildMixSession,
    requeueForgottenCard: requeueForgottenCard
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.WQMixSRS = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
