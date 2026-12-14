// ==================== COURSE.JS — SuperChinese-Style 15-Lesson Path Engine ====================
// Supports: sequential stage unlocking, skip-ahead placement tests, Ebbinghaus memory decay,
// 7 interactive drill types (intro, listen_pick, meaning_pick, match_pairs, grammar_tip,
// fill_blank, sentence_build, dialogue_chat, pinyin_type), re-queue on mistakes, and SRS sync.

(function (root) {
  'use strict';

  var STORAGE_KEY = 'wq_course_q1_v1';
  var COURSE_ID = 'hanngu_q1';
  var STAGE_KEYS = ['vocab', 'grammar', 'dialogue', 'boss'];
  var STAGE_META = {
    vocab: { label: 'Từ vựng', short: 'Từ vựng', xp: 25 },
    grammar: { label: 'Ngữ pháp & Câu', short: 'Ngữ pháp', xp: 30 },
    dialogue: { label: 'Hội thoại 课文', short: 'Hội thoại', xp: 35 },
    boss: { label: 'Kiểm tra chặng', short: 'Kiểm tra', xp: 50 }
  };

  // ==================== PURE HELPERS (exported for Node tests) ====================
  function shuffleArr(arr) {
    var copy = arr.slice();
    for (var i = copy.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function stripToneAndPunct(str) {
    if (!str) return '';
    var map = {
      'ā': 'a', 'á': 'a', 'ǎ': 'a', 'à': 'a',
      'ē': 'e', 'é': 'e', 'ě': 'e', 'è': 'e',
      'ī': 'i', 'í': 'i', 'ǐ': 'i', 'ì': 'i',
      'ō': 'o', 'ó': 'o', 'ǒ': 'o', 'ò': 'o',
      'ū': 'u', 'ú': 'u', 'ǔ': 'u', 'ù': 'u',
      'ǖ': 'u', 'ǘ': 'u', 'ǚ': 'u', 'ǜ': 'u', 'ü': 'u'
    };
    return String(str)
      .toLowerCase()
      .split('')
      .map(function (ch) { return map[ch] || ch; })
      .join('')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');
  }

  /**
   * Build accepted tone-free Pinyin variants for a textbook entry (handles '/', '(optional)', and ü->v/u).
   */
  function getAcceptedPinyins(rawPinyin) {
    var set = new Set();
    if (!rawPinyin) return set;
    var parts = String(rawPinyin).replace(/……|\.\.\./g, '').split('/');
    parts.forEach(function (part) {
      var trimmed = part.trim();
      if (!trimmed) return;
      // Full version (including text inside parentheses)
      var withParens = trimmed.replace(/[()（）]/g, '');
      var withoutParens = trimmed.replace(/\([^)]*\)|（[^）]*）/g, '');
      [withParens, withoutParens].forEach(function (v) {
        var normU = stripToneAndPunct(v);
        if (normU) set.add(normU);
        // Also accept v for ü (e.g., lvshi for lǜshī, nv for nǚ)
        var normV = stripToneAndPunct(v.replace(/[üǖǘǚǜ]/gi, 'v'));
        if (normV) set.add(normV);
      });
      // For entries like "kuài (yuán)" also accept the parenthesized alternative alone
      var parenMatches = trimmed.match(/\(([^)]+)\)|（([^）]+)）/g);
      if (parenMatches) {
        parenMatches.forEach(function (m) {
          var inner = m.replace(/[()（）]/g, '').trim();
          var normInner = stripToneAndPunct(inner);
          if (normInner && normInner.length >= 2) set.add(normInner);
        });
      }
    });
    return set;
  }

  function isPinyinAnswerMatch(userInput, targetPinyin) {
    var cleaned = stripToneAndPunct(userInput);
    if (!cleaned) return false;
    var accepted = getAcceptedPinyins(targetPinyin);
    if (accepted.has(cleaned)) return true;
    // Also allow user typing 'v' for 'u' when target had ü
    var altV = stripToneAndPunct(String(userInput || '').replace(/v/gi, 'u'));
    return accepted.has(altV);
  }

  function defaultUnitState() {
    return {
      stages: { vocab: false, grammar: false, dialogue: false, boss: false },
      stars: 0,
      lastReviewed: null,
      reviewStreak: 0,
      vocabLearned: [],
      skippedUnlock: false
    };
  }

  function createEmptyProgress() {
    return {
      xp: 0,
      streakDays: 0,
      lastStudyDate: null,
      showPinyin: true,
      slowAudio: false,
      units: {}
    };
  }

  function getUnitState(progress, unitId) {
    var key = String(unitId);
    if (!progress.units) progress.units = {};
    if (!progress.units[key]) progress.units[key] = defaultUnitState();
    var u = progress.units[key];
    if (!u.stages) u.stages = { vocab: false, grammar: false, dialogue: false, boss: false };
    if (!Array.isArray(u.vocabLearned)) u.vocabLearned = [];
    return u;
  }

  /**
   * Sequential unlock rule:
   * - Unit 1 is always unlocked.
   * - Unit N (N > 1) is unlocked if Unit N-1 completed boss OR Unit N was unlocked via skip-ahead test.
   */
  function isUnitUnlocked(progress, unitId) {
    if (unitId <= 1) return true;
    var cur = progress.units && progress.units[String(unitId)];
    if (cur && cur.skippedUnlock) return true;
    var prev = progress.units && progress.units[String(unitId - 1)];
    return Boolean(prev && prev.stages && prev.stages.boss);
  }

  function isStageUnlocked(progress, unitId, stageKey) {
    if (!isUnitUnlocked(progress, unitId)) return false;
    var idx = STAGE_KEYS.indexOf(stageKey);
    if (idx <= 0) return true;
    var u = getUnitState(progress, unitId);
    return Boolean(u.stages[STAGE_KEYS[idx - 1]]);
  }

  /**
   * Ebbinghaus-inspired memory health (0..100) for completed units.
   */
  function computeMemoryHealth(unitState, nowMs) {
    if (!unitState || !unitState.stages || !unitState.stages.boss || !unitState.lastReviewed) {
      return null;
    }
    var now = nowMs || Date.now();
    var last = new Date(unitState.lastReviewed).getTime();
    if (!Number.isFinite(last)) return 100;
    var daysElapsed = Math.max(0, (now - last) / (1000 * 60 * 60 * 24));
    var stabilityDays = [2, 5, 10, 21][Math.min(3, Math.max(0, (unitState.reviewStreak || 1) - 1))];
    var pct = Math.round(100 * Math.exp(-0.7 * (daysElapsed / stabilityDays)));
    return Math.max(15, Math.min(100, pct));
  }

  function getNextRecommendedAction(units, progress) {
    for (var i = 0; i < units.length; i++) {
      var unit = units[i];
      if (!isUnitUnlocked(progress, unit.id)) break;
      var st = getUnitState(progress, unit.id);
      for (var s = 0; s < STAGE_KEYS.length; s++) {
        var sk = STAGE_KEYS[s];
        if (!st.stages[sk]) {
          return { unitId: unit.id, stageKey: sk };
        }
      }
    }
    // If all 15 completed, find lowest memory health unit to review
    var weakestId = 1;
    var lowestHp = 101;
    units.forEach(function (u) {
      var hp = computeMemoryHealth(getUnitState(progress, u.id));
      if (hp !== null && hp < lowestHp) {
        lowestHp = hp;
        weakestId = u.id;
      }
    });
    return { unitId: weakestId, stageKey: 'boss' };
  }

  function pickDistractors(targetWord, unitVocab, allVocab, count) {
    var used = new Set([targetWord.h]);
    var pool = [];
    // Prefer words from the same unit first (creates meaningful confusable choices like 买/卖, 哪儿/那儿)
    shuffleArr(unitVocab).forEach(function (w) {
      if (w && w.h && !used.has(w.h) && w.m !== targetWord.m) {
        used.add(w.h);
        pool.push(w);
      }
    });
    if (pool.length < count) {
      shuffleArr(allVocab).forEach(function (w) {
        if (pool.length >= count + 4) return;
        if (w && w.h && !used.has(w.h) && w.m !== targetWord.m) {
          used.add(w.h);
          pool.push(w);
        }
      });
    }
    return pool.slice(0, count);
  }

  function cleanHanziForTTS(h) {
    return String(h || '').replace(/（.*?）|\(.*?\)|……|\.\.\./g, '').trim() || String(h || '');
  }

  /**
   * Build the ordered step queue for any stage of a unit.
   */
  function buildStageSteps(unit, stageKey, allUnits, progress) {
    var allVocab = [];
    allUnits.forEach(function (u) { allVocab = allVocab.concat(u.vocab || []); });
    var unitVocab = unit.vocab || [];
    var uState = getUnitState(progress, unit.id);
    var learnedSet = new Set(uState.vocabLearned || []);

    if (stageKey === 'vocab') {
      // Pick up to 8 unlearned/priority words so each session is a crisp 2-3 minute SuperChinese drill
      var unlearned = unitVocab.filter(function (w) { return !learnedSet.has(w.h); });
      var batch = unlearned.length > 0 ? unlearned.slice(0, 8) : shuffleArr(unitVocab).slice(0, 8);
      var steps = [];
      // Micro-cycle in chunks of 4 words: intro -> listen -> meaning -> match 4x2
      for (var c = 0; c < batch.length; c += 4) {
        var chunk = batch.slice(c, c + 4);
        chunk.forEach(function (w) {
          steps.push({ type: 'intro', word: w });
        });
        // Immediate active drills on this chunk
        chunk.forEach(function (w, idx) {
          var distractors = pickDistractors(w, unitVocab, allVocab, 3);
          if (idx % 2 === 0) {
            steps.push({
              type: 'listen_pick',
              word: w,
              options: shuffleArr([w].concat(distractors))
            });
          } else {
            steps.push({
              type: 'meaning_pick',
              word: w,
              options: shuffleArr([w].concat(distractors))
            });
          }
        });
        if (chunk.length >= 3) {
          steps.push({
            type: 'match_pairs',
            pairs: chunk
          });
        }
      }
      return steps;
    }

    if (stageKey === 'grammar') {
      var gSteps = [];
      var tips = unit.grammarTips || [];
      var sents = unit.sentences || [];
      // Interleave Tip 1 -> first half sentences -> Tip 2 -> remaining sentences
      if (tips[0]) gSteps.push({ type: 'grammar_tip', tip: tips[0] });
      var mid = Math.ceil(sents.length / 2);
      sents.slice(0, mid).forEach(function (s) {
        if (s.blank) gSteps.push({ type: 'fill_blank', sentence: s });
        gSteps.push({ type: 'sentence_build', sentence: s });
      });
      if (tips[1]) gSteps.push({ type: 'grammar_tip', tip: tips[1] });
      sents.slice(mid).forEach(function (s) {
        if (s.blank) gSteps.push({ type: 'fill_blank', sentence: s });
        gSteps.push({ type: 'sentence_build', sentence: s });
      });
      return gSteps;
    }

    if (stageKey === 'dialogue') {
      return [{
        type: 'dialogue_chat',
        dialogue: unit.dialogue,
        unitTitle: unit.titleZh
      }];
    }

    if (stageKey === 'boss') {
      var bSteps = [];
      var picked = shuffleArr(unitVocab);
      var listenWords = picked.slice(0, 3);
      var meaningWords = picked.slice(3, 5);
      var matchWords = picked.slice(5, 9);
      var typeWords = picked.filter(function (w) {
        return w.pos !== '专名' && !/……/.test(w.h);
      }).slice(0, 2);

      listenWords.forEach(function (w) {
        bSteps.push({
          type: 'listen_pick',
          word: w,
          options: shuffleArr([w].concat(pickDistractors(w, unitVocab, allVocab, 3)))
        });
      });

      if (matchWords.length >= 4) {
        bSteps.push({ type: 'match_pairs', pairs: matchWords.slice(0, 4) });
      }

      var sentsPool = shuffleArr(unit.sentences || []);
      if (sentsPool[0] && sentsPool[0].blank) {
        bSteps.push({ type: 'fill_blank', sentence: sentsPool[0] });
      }
      if (sentsPool[1]) {
        bSteps.push({ type: 'sentence_build', sentence: sentsPool[1] });
      }

      meaningWords.forEach(function (w) {
        bSteps.push({
          type: 'meaning_pick',
          word: w,
          options: shuffleArr([w].concat(pickDistractors(w, unitVocab, allVocab, 3)))
        });
      });

      typeWords.forEach(function (w) {
        bSteps.push({ type: 'pinyin_type', word: w });
      });

      return bSteps;
    }

    if (stageKey === 'skip_test') {
      // 8-question skip-ahead test drawing from target unit & previous unit
      var prevUnit = allUnits.find(function (u) { return u.id === unit.id - 1; }) || unit;
      var combinedVocab = shuffleArr((unit.vocab || []).concat(prevUnit.vocab || []));
      var combinedSents = shuffleArr((unit.sentences || []).concat(prevUnit.sentences || []));
      var sSteps = [];
      combinedVocab.slice(0, 3).forEach(function (w) {
        sSteps.push({
          type: 'listen_pick',
          word: w,
          options: shuffleArr([w].concat(pickDistractors(w, combinedVocab, allVocab, 3)))
        });
      });
      combinedVocab.slice(3, 5).forEach(function (w) {
        sSteps.push({
          type: 'meaning_pick',
          word: w,
          options: shuffleArr([w].concat(pickDistractors(w, combinedVocab, allVocab, 3)))
        });
      });
      if (combinedSents[0] && combinedSents[0].blank) {
        sSteps.push({ type: 'fill_blank', sentence: combinedSents[0] });
      }
      var typeCandidates = combinedVocab.filter(function (w) {
        return w.pos !== '专名' && !/……/.test(w.h);
      });
      typeCandidates.slice(0, 2).forEach(function (w) {
        sSteps.push({ type: 'pinyin_type', word: w });
      });
      return sSteps.slice(0, 8);
    }

    return [];
  }

  /**
   * Monotonic merge of local and remote cloud progress so phone & PC never lose completed stages or words.
   */
  function mergeProgress(local, remote) {
    var a = Object.assign(createEmptyProgress(), local || {});
    var b = Object.assign(createEmptyProgress(), remote || {});
    var merged = createEmptyProgress();

    merged.xp = Math.max(Number(a.xp) || 0, Number(b.xp) || 0);
    // Keep UI toggle preferences from local device
    merged.showPinyin = typeof a.showPinyin === 'boolean' ? a.showPinyin : Boolean(b.showPinyin);
    merged.slowAudio = typeof a.slowAudio === 'boolean' ? a.slowAudio : Boolean(b.slowAudio);

    if (a.lastStudyDate && b.lastStudyDate) {
      if (a.lastStudyDate > b.lastStudyDate) {
        merged.lastStudyDate = a.lastStudyDate;
        merged.streakDays = Math.max(Number(a.streakDays) || 0, 1);
      } else if (b.lastStudyDate > a.lastStudyDate) {
        merged.lastStudyDate = b.lastStudyDate;
        merged.streakDays = Math.max(Number(b.streakDays) || 0, 1);
      } else {
        merged.lastStudyDate = a.lastStudyDate;
        merged.streakDays = Math.max(Number(a.streakDays) || 0, Number(b.streakDays) || 0);
      }
    } else {
      merged.lastStudyDate = a.lastStudyDate || b.lastStudyDate || null;
      merged.streakDays = Math.max(Number(a.streakDays) || 0, Number(b.streakDays) || 0);
    }

    var unitKeys = new Set(
      Object.keys(a.units || {}).concat(Object.keys(b.units || {}))
    );
    unitKeys.forEach(function (k) {
      var ua = (a.units && a.units[k]) || defaultUnitState();
      var ub = (b.units && b.units[k]) || defaultUnitState();
      var vocabSet = new Set(
        (Array.isArray(ua.vocabLearned) ? ua.vocabLearned : [])
          .concat(Array.isArray(ub.vocabLearned) ? ub.vocabLearned : [])
      );
      var lastRev = ua.lastReviewed || ub.lastReviewed || null;
      if (ua.lastReviewed && ub.lastReviewed) {
        lastRev = new Date(ua.lastReviewed).getTime() >= new Date(ub.lastReviewed).getTime()
          ? ua.lastReviewed
          : ub.lastReviewed;
      }
      merged.units[k] = {
        stages: {
          vocab: Boolean((ua.stages && ua.stages.vocab) || (ub.stages && ub.stages.vocab)),
          grammar: Boolean((ua.stages && ua.stages.grammar) || (ub.stages && ub.stages.grammar)),
          dialogue: Boolean((ua.stages && ua.stages.dialogue) || (ub.stages && ub.stages.dialogue)),
          boss: Boolean((ua.stages && ua.stages.boss) || (ub.stages && ub.stages.boss))
        },
        stars: Math.max(Number(ua.stars) || 0, Number(ub.stars) || 0),
        lastReviewed: lastRev,
        reviewStreak: Math.max(Number(ua.reviewStreak) || 0, Number(ub.reviewStreak) || 0),
        vocabLearned: Array.from(vocabSet),
        skippedUnlock: Boolean(ua.skippedUnlock || ub.skippedUnlock)
      };
    });

    return merged;
  }

  // Export pure helpers for Node verification
  var exported = {
    STAGE_KEYS: STAGE_KEYS,
    stripToneAndPunct: stripToneAndPunct,
    getAcceptedPinyins: getAcceptedPinyins,
    isPinyinAnswerMatch: isPinyinAnswerMatch,
    createEmptyProgress: createEmptyProgress,
    mergeProgress: mergeProgress,
    getUnitState: getUnitState,
    isUnitUnlocked: isUnitUnlocked,
    isStageUnlocked: isStageUnlocked,
    computeMemoryHealth: computeMemoryHealth,
    getNextRecommendedAction: getNextRecommendedAction,
    buildStageSteps: buildStageSteps
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (root) {
    root.WQCourseEngine = exported;
  }

  // Stop here when imported in Node without DOM
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  // ==================== BROWSER RUNTIME ====================
  var courseData = null;
  var progress = loadProgress();
  var activeSession = null;

  function loadProgress() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return Object.assign(createEmptyProgress(), parsed);
        }
      }
    } catch (e) { }
    return createEmptyProgress();
  }

  var _cloudSaveTimer = null;

  function setSyncBadge(text, state) {
    var el = document.getElementById('courseSyncStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'course-sync-pill' + (state ? ' is-' + state : '');
  }

  function getActiveUserId() {
    if (window.WQProfile && typeof window.WQProfile.getUsername === 'function') {
      var u = window.WQProfile.getUsername();
      if (u) return u;
    }
    return 'default_user';
  }

  function pushProgressToCloud() {
    if (!window.WeiQuanAPI || typeof window.WeiQuanAPI.saveCourseProgress !== 'function') return;
    setSyncBadge('Đang lưu lên D1...', 'syncing');
    window.WeiQuanAPI.saveCourseProgress(getActiveUserId(), COURSE_ID, progress)
      .then(function () {
        setSyncBadge('Đã đồng bộ D1', 'synced');
      })
      .catch(function () {
        setSyncBadge('Lưu cục bộ (offline)', 'offline');
      });
  }

  function saveProgress(syncCloud) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (e) { }
    if (syncCloud !== false) {
      clearTimeout(_cloudSaveTimer);
      _cloudSaveTimer = setTimeout(pushProgressToCloud, 250);
    }
  }

  function syncProgressFromCloud() {
    if (!window.WeiQuanAPI || typeof window.WeiQuanAPI.getCourseProgress !== 'function') {
      setSyncBadge('Lưu cục bộ', 'offline');
      return;
    }
    setSyncBadge('Đang đồng bộ D1...', 'syncing');
    window.WeiQuanAPI.getCourseProgress(getActiveUserId(), COURSE_ID)
      .then(function (res) {
        var remote = res && res.data;
        if (remote && typeof remote === 'object') {
          var beforeStr = JSON.stringify(progress);
          var remoteStr = JSON.stringify(remote);
          progress = mergeProgress(progress, remote);
          saveProgress(false);
          if (courseData) renderRoadmap();
          // If local had newer completions than remote, push merged result back up
          if (JSON.stringify(progress) !== remoteStr && beforeStr !== remoteStr) {
            pushProgressToCloud();
            return;
          }
        } else if (progress.xp > 0 || Object.keys(progress.units || {}).length > 0) {
          // Local has existing progress not yet in D1 -> upload it now
          pushProgressToCloud();
          return;
        }
        setSyncBadge('Đã đồng bộ D1', 'synced');
      })
      .catch(function () {
        setSyncBadge('Lưu cục bộ (offline)', 'offline');
      });
  }

  function recordDailyStudy(xpEarned) {
    var today = new Date().toISOString().split('T')[0];
    if (progress.lastStudyDate !== today) {
      if (progress.lastStudyDate) {
        var diff = Math.round((new Date(today) - new Date(progress.lastStudyDate)) / (1000 * 60 * 60 * 24));
        progress.streakDays = diff === 1 ? (progress.streakDays || 0) + 1 : 1;
      } else {
        progress.streakDays = 1;
      }
      progress.lastStudyDate = today;
    }
    progress.xp = (progress.xp || 0) + (xpEarned || 0);
    saveProgress();
  }

  function speakText(text, forceSlow) {
    var clean = cleanHanziForTTS(text);
    if (!clean) return;
    var isSlow = typeof forceSlow === 'boolean' ? forceSlow : Boolean(progress.slowAudio);
    if (isSlow && typeof speechSynthesis !== 'undefined') {
      try {
        speechSynthesis.cancel();
        var u = new SpeechSynthesisUtterance(clean);
        u.lang = 'zh-CN';
        u.rate = 0.62;
        var voices = speechSynthesis.getVoices ? speechSynthesis.getVoices() : [];
        var zh = voices.find(function (v) { return /zh/i.test(v.lang); });
        if (zh) u.voice = zh;
        speechSynthesis.speak(u);
        return;
      } catch (e) { }
    }
    if (typeof window.speak === 'function') {
      window.speak(clean);
    }
  }

  function syncWordSRS(hanzi, isCorrect) {
    if (!hanzi) return;
    if (typeof window.recordWordSRS === 'function') {
      try { window.recordWordSRS(hanzi, isCorrect); } catch (e) { }
    }
  }

  function esc(s) {
    return typeof window.escapeHtml === 'function'
      ? window.escapeHtml(s)
      : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
  }

  // ==================== SVG ICONS ====================
  var ICONS = {
    vocab: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>',
    grammar: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>',
    dialogue: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>',
    boss: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>',
    lock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>',
    check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    speaker: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>'
  };

  // ==================== ROADMAP RENDERING ====================
  function renderRoadmap() {
    if (!courseData || !Array.isArray(courseData.units)) return;
    var units = courseData.units;

    // Summary stats
    var completedUnits = 0;
    var totalLearned = 0;
    var totalVocab = 0;
    var totalStars = 0;

    units.forEach(function (u) {
      var st = getUnitState(progress, u.id);
      totalVocab += (u.vocab || []).length;
      totalLearned += Math.min((u.vocab || []).length, (st.vocabLearned || []).length);
      if (st.stages.boss) completedUnits++;
      totalStars += (st.stars || 0);
    });

    var elUnits = document.getElementById('courseStatUnits');
    var elVocab = document.getElementById('courseStatVocab');
    var elStars = document.getElementById('courseStatStars');
    var elXP = document.getElementById('courseStatXP');
    if (elUnits) elUnits.textContent = completedUnits + ' / ' + units.length + ' bài';
    if (elVocab) elVocab.textContent = totalLearned + ' / ' + totalVocab + ' từ';
    if (elStars) elStars.textContent = totalStars + ' / ' + (units.length * 3) + ' ★';
    if (elXP) elXP.textContent = (progress.xp || 0) + ' XP';

    var nextAction = getNextRecommendedAction(units, progress);
    var continueBtn = document.getElementById('courseContinueBtn');
    if (continueBtn) {
      var targetUnit = units.find(function (u) { return u.id === nextAction.unitId; }) || units[0];
      var stageMeta = STAGE_META[nextAction.stageKey] || STAGE_META.vocab;
      continueBtn.querySelector('span').textContent = 'Tiếp tục: Bài ' + targetUnit.id + ' · ' + stageMeta.short;
      continueBtn.onclick = function () {
        startSession(nextAction.unitId, nextAction.stageKey);
      };
    }

    var container = document.getElementById('courseRoadmap');
    if (!container) return;

    var html = units.map(function (unit) {
      var unlocked = isUnitUnlocked(progress, unit.id);
      var st = getUnitState(progress, unit.id);
      var hp = computeMemoryHealth(st);
      var vocabDone = Math.min(unit.vocab.length, st.vocabLearned.length);

      var statusBadge = '';
      if (!unlocked) {
        statusBadge = '<button type="button" class="course-skip-btn" data-skip-unit="' + unit.id + '">' +
          ICONS.lock + '<span>Thi vượt cấp</span></button>';
      } else if (hp !== null) {
        var hpClass = hp >= 70 ? 'hp-good' : (hp >= 40 ? 'hp-warn' : 'hp-low');
        var hpLabel = hp >= 70 ? 'Độ bền ' + hp + '%' : (hp >= 40 ? 'Nên ôn · ' + hp + '%' : 'Sắp quên · ' + hp + '%');
        statusBadge = '<span class="course-hp-badge ' + hpClass + '">' + hpLabel + '</span>';
      } else {
        var doneStages = STAGE_KEYS.filter(function (k) { return st.stages[k]; }).length;
        statusBadge = '<span class="course-unit-pill">' + doneStages + ' / 4 chặng</span>';
      }

      var starsHtml = '';
      for (var s = 1; s <= 3; s++) {
        starsHtml += '<span class="course-star' + (s <= (st.stars || 0) ? ' earned' : '') + '">★</span>';
      }

      var nodesHtml = STAGE_KEYS.map(function (sk, idx) {
        var stageUnlocked = isStageUnlocked(progress, unit.id, sk);
        var stageDone = Boolean(st.stages[sk]);
        var isCurrent = unlocked && stageUnlocked && !stageDone && nextAction.unitId === unit.id && nextAction.stageKey === sk;
        var stateClass = stageDone ? 'is-done' : (isCurrent ? 'is-current' : (stageUnlocked ? 'is-open' : 'is-locked'));

        var subText = '';
        if (sk === 'vocab') subText = vocabDone + '/' + unit.vocab.length + ' từ';
        else if (sk === 'grammar') subText = (unit.sentences || []).length + ' câu';
        else if (sk === 'dialogue') subText = 'Bài khóa';
        else subText = st.stars ? (st.stars + '/3 ★') : 'Tổng hợp';

        var iconSvg = !stageUnlocked ? ICONS.lock : (stageDone ? ICONS.check : ICONS[sk]);

        return '<div class="course-node-slot slot-' + idx + '">' +
          (isCurrent ? '<div class="course-current-tag">Học tiếp</div>' : '') +
          '<button type="button" class="course-node ' + stateClass + '" data-unit="' + unit.id + '" data-stage="' + sk + '"' +
          (!stageUnlocked ? ' aria-disabled="true"' : '') + '>' +
          '<span class="course-node-circle">' + iconSvg + '</span>' +
          '<span class="course-node-label">' + STAGE_META[sk].short + '</span>' +
          '<span class="course-node-sub">' + subText + '</span>' +
          '</button>' +
          '</div>';
      }).join('');

      return '<article class="course-unit-card' + (unlocked ? '' : ' is-locked-unit') + '" id="courseUnit-' + unit.id + '">' +
        '<div class="course-unit-header">' +
          '<div class="course-unit-title-group">' +
            '<span class="course-unit-num">Bài ' + unit.id + '</span>' +
            '<div>' +
              '<h2 class="course-unit-zh">' + esc(unit.titleZh) +
                ' <span class="course-unit-py">' + esc(unit.titlePinyin) + '</span>' +
              '</h2>' +
              '<div class="course-unit-vi">' + esc(unit.titleVi) + ' · <span class="course-unit-scene">' + esc(unit.scene) + '</span></div>' +
            '</div>' +
          '</div>' +
          '<div class="course-unit-right">' +
            '<div class="course-unit-stars" aria-label="Đạt ' + (st.stars || 0) + ' trên 3 sao">' + starsHtml + '</div>' +
            statusBadge +
          '</div>' +
        '</div>' +
        '<div class="course-nodes-track">' + nodesHtml + '</div>' +
      '</article>';
    }).join('');

    container.innerHTML = html;

    // Bind clicks
    container.querySelectorAll('.course-node').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var uId = Number(btn.getAttribute('data-unit'));
        var sk = btn.getAttribute('data-stage');
        if (!isUnitUnlocked(progress, uId)) {
          promptSkipAhead(uId);
          return;
        }
        if (!isStageUnlocked(progress, uId, sk)) {
          var prevIdx = STAGE_KEYS.indexOf(sk) - 1;
          var prevName = prevIdx >= 0 ? STAGE_META[STAGE_KEYS[prevIdx]].label : 'chặng trước';
          if (typeof window.showToast === 'function') {
            window.showToast('Hoàn thành "' + prevName + '" để mở khóa chặng này nhé!', 'info');
          }
          return;
        }
        startSession(uId, sk);
      });
    });

    container.querySelectorAll('.course-skip-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var uId = Number(btn.getAttribute('data-skip-unit'));
        promptSkipAhead(uId);
      });
    });
  }

  function promptSkipAhead(unitId) {
    var unit = courseData.units.find(function (u) { return u.id === unitId; });
    if (!unit) return;
    var msg = 'Chặng Bài ' + unitId + ' (' + unit.titleZh + ') đang khóa theo thứ tự. Làm bài thi vượt cấp 8 câu (đạt ≥ 80%, sai tối đa 1 câu) để mở khóa ngay tới Bài ' + unitId + '?';
    if (window.wqPopup && typeof window.wqPopup.confirm === 'function') {
      window.wqPopup.confirm(msg, {
        title: 'Thi vượt cấp · Bài ' + unitId,
        icon: '🎯',
        okText: 'Thi vượt cấp ngay',
        cancelText: 'Để sau'
      }).then(function (ok) {
        if (ok) startSession(unitId, 'skip_test');
      });
    } else {
      startSession(unitId, 'skip_test');
    }
  }

  // ==================== LESSON PLAYER ====================
  function startSession(unitId, stageKey) {
    var unit = courseData.units.find(function (u) { return u.id === unitId; });
    if (!unit) return;
    var steps = buildStageSteps(unit, stageKey, courseData.units, progress);
    if (!steps.length) return;

    activeSession = {
      unit: unit,
      stageKey: stageKey,
      steps: steps,
      initialTotal: steps.length,
      index: 0,
      gradedTotal: 0,
      firstTryCorrect: 0,
      mistakes: [],
      masteredWords: [],
      answeredCurrent: false,
      dialogueCursor: 0,
      dialogueMistakes: 0
    };

    var overlay = document.getElementById('coursePlayerOverlay');
    if (overlay) {
      overlay.style.display = 'flex';
      document.body.classList.add('course-player-open');
    }
    syncToolbarButtons();
    renderCurrentStep();
  }

  function closeSession(skipConfirm) {
    if (!activeSession) return;
    var doClose = function () {
      try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch (e) { }
      activeSession = null;
      var overlay = document.getElementById('coursePlayerOverlay');
      if (overlay) overlay.style.display = 'none';
      document.body.classList.remove('course-player-open');
      renderRoadmap();
    };
    if (skipConfirm || activeSession.index === 0 || activeSession.completed) {
      doClose();
      return;
    }
    if (window.wqPopup && typeof window.wqPopup.confirm === 'function') {
      window.wqPopup.confirm('Bạn muốn thoát màn học hiện tại? Tiến độ chặng này chưa được lưu.', {
        title: 'Thoát màn học',
        icon: '⏸',
        okText: 'Thoát',
        cancelText: 'Học tiếp'
      }).then(function (ok) { if (ok) doClose(); });
    } else {
      doClose();
    }
  }

  function syncToolbarButtons() {
    var pyBtn = document.getElementById('cpPinyinToggleBtn');
    var slowBtn = document.getElementById('cpSlowToggleBtn');
    if (pyBtn) {
      pyBtn.classList.toggle('is-active', Boolean(progress.showPinyin));
      pyBtn.setAttribute('aria-pressed', progress.showPinyin ? 'true' : 'false');
    }
    if (slowBtn) {
      slowBtn.classList.toggle('is-active', Boolean(progress.slowAudio));
      slowBtn.setAttribute('aria-pressed', progress.slowAudio ? 'true' : 'false');
    }
    var overlay = document.getElementById('coursePlayerOverlay');
    if (overlay) {
      overlay.classList.toggle('hide-pinyin', !progress.showPinyin);
    }
  }

  function updateHeaderProgress() {
    if (!activeSession) return;
    var titleEl = document.getElementById('cpStageTitle');
    var countEl = document.getElementById('cpStepCount');
    var fillEl = document.getElementById('cpProgressFill');
    var stageLabel = activeSession.stageKey === 'skip_test'
      ? 'Thi vượt cấp'
      : (STAGE_META[activeSession.stageKey] ? STAGE_META[activeSession.stageKey].label : '');
    if (titleEl) titleEl.textContent = 'Bài ' + activeSession.unit.id + ' · ' + stageLabel;

    var curStep = activeSession.steps[activeSession.index];
    if (curStep && curStep.type === 'dialogue_chat') {
      var lines = (curStep.dialogue && curStep.dialogue.lines) || [];
      var shown = Math.min(lines.length, activeSession.dialogueCursor + 1);
      if (countEl) countEl.textContent = shown + ' / ' + lines.length;
      if (fillEl) fillEl.style.width = Math.round((shown / Math.max(1, lines.length)) * 100) + '%';
    } else {
      var total = activeSession.steps.length;
      var curNum = Math.min(total, activeSession.index + 1);
      if (countEl) countEl.textContent = curNum + ' / ' + total;
      if (fillEl) fillEl.style.width = Math.round((activeSession.index / Math.max(1, total)) * 100) + '%';
    }
  }

  function clearFeedback() {
    var fb = document.getElementById('cpFeedback');
    var actions = document.getElementById('cpFooterActions');
    if (fb) {
      fb.style.display = 'none';
      fb.className = 'course-feedback-banner';
      fb.innerHTML = '';
    }
    if (actions) actions.innerHTML = '';
  }

  function showFeedback(isCorrect, title, detail, onNext) {
    var fb = document.getElementById('cpFeedback');
    var actions = document.getElementById('cpFooterActions');
    if (fb) {
      fb.className = 'course-feedback-banner ' + (isCorrect ? 'is-correct' : 'is-wrong');
      fb.innerHTML = '<div class="cp-fb-title">' + esc(title) + '</div>' +
        (detail ? '<div class="cp-fb-detail">' + detail + '</div>' : '');
      fb.style.display = 'block';
    }
    if (actions) {
      actions.innerHTML = '<button type="button" class="btn primary cp-next-btn" id="cpNextBtn">Tiếp tục →</button>';
      var btn = document.getElementById('cpNextBtn');
      if (btn) {
        btn.onclick = onNext;
        btn.focus();
      }
    }
  }

  function recordOutcome(step, isCorrect, wordObj) {
    if (!activeSession) return;
    if (!step._isRetry) {
      activeSession.gradedTotal++;
      if (isCorrect) activeSession.firstTryCorrect++;
    }
    if (wordObj && wordObj.h) {
      syncWordSRS(wordObj.h, isCorrect);
      if (isCorrect && activeSession.masteredWords.indexOf(wordObj.h) === -1) {
        activeSession.masteredWords.push(wordObj.h);
      }
    }
    if (!isCorrect) {
      if (wordObj && wordObj.h && !activeSession.mistakes.some(function (m) { return m.h === wordObj.h; })) {
        activeSession.mistakes.push(wordObj);
      }
      // SuperChinese / Duolingo mechanic: re-queue wrong question at the end (except in skip_test)
      if (activeSession.stageKey !== 'skip_test') {
        var retryCopy = Object.assign({}, step, { _isRetry: true });
        activeSession.steps.push(retryCopy);
      }
    }
  }

  function advanceStep() {
    if (!activeSession) return;
    activeSession.index++;
    activeSession.answeredCurrent = false;
    if (activeSession.index >= activeSession.steps.length) {
      finishSession();
    } else {
      renderCurrentStep();
    }
  }

  // ==================== STEP RENDERERS ====================
  function renderCurrentStep() {
    if (!activeSession) return;
    clearFeedback();
    updateHeaderProgress();

    var step = activeSession.steps[activeSession.index];
    var body = document.getElementById('cpBody');
    if (!body || !step) return;
    body.scrollTop = 0;

    if (step.type === 'intro') renderIntroStep(body, step);
    else if (step.type === 'listen_pick') renderListenPickStep(body, step);
    else if (step.type === 'meaning_pick') renderMeaningPickStep(body, step);
    else if (step.type === 'match_pairs') renderMatchPairsStep(body, step);
    else if (step.type === 'grammar_tip') renderGrammarTipStep(body, step);
    else if (step.type === 'fill_blank') renderFillBlankStep(body, step);
    else if (step.type === 'sentence_build') renderSentenceBuildStep(body, step);
    else if (step.type === 'dialogue_chat') renderDialogueStep(body, step);
    else if (step.type === 'pinyin_type') renderPinyinTypeStep(body, step);
  }

  function renderIntroStep(body, step) {
    var w = step.word;
    body.innerHTML =
      '<div class="cp-card cp-intro-card">' +
        '<div class="cp-step-badge">Từ mới</div>' +
        '<div class="cp-intro-hanzi">' + esc(w.h) + '</div>' +
        '<div class="cp-intro-pinyin cp-pinyin">' + esc(w.p) + '</div>' +
        (w.pos ? '<span class="cp-pos-chip">' + esc(w.pos) + '</span>' : '') +
        '<div class="cp-intro-meaning">' + esc(w.m) + '</div>' +
        '<div class="cp-audio-row">' +
          '<button type="button" class="btn cp-audio-btn" id="cpPlayNormal">' + ICONS.speaker + '<span>Nghe phát âm</span></button>' +
          '<button type="button" class="btn cp-audio-btn cp-audio-slow" id="cpPlaySlow"><span>Đọc chậm</span></button>' +
        '</div>' +
        (w.ex ? (
          '<div class="cp-example-box">' +
            '<div class="cp-example-top">' +
              '<span class="cp-example-zh">' + esc(w.ex) + '</span>' +
              '<button type="button" class="cp-mini-speak" id="cpPlayEx" aria-label="Nghe ví dụ">' + ICONS.speaker + '</button>' +
            '</div>' +
            '<div class="cp-example-py cp-pinyin">' + esc(w.exp || '') + '</div>' +
            '<div class="cp-example-vi">' + esc(w.exm || '') + '</div>' +
          '</div>'
        ) : '') +
      '</div>';

    document.getElementById('cpPlayNormal').onclick = function () { speakText(w.h, false); };
    document.getElementById('cpPlaySlow').onclick = function () { speakText(w.h, true); };
    var exBtn = document.getElementById('cpPlayEx');
    if (exBtn) exBtn.onclick = function () { speakText(w.ex, false); };

    speakText(w.h);

    var actions = document.getElementById('cpFooterActions');
    actions.innerHTML = '<button type="button" class="btn primary cp-next-btn" id="cpIntroContinue">Đã nhớ, tiếp tục →</button>';
    document.getElementById('cpIntroContinue').onclick = function () {
      if (activeSession.masteredWords.indexOf(w.h) === -1) {
        activeSession.masteredWords.push(w.h);
      }
      advanceStep();
    };
  }

  function renderListenPickStep(body, step) {
    var w = step.word;
    body.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-step-badge">' + (step._isRetry ? 'Ôn lại câu sai · Nghe chọn nghĩa' : 'Nghe và chọn nghĩa đúng') + '</div>' +
        '<div class="cp-listen-hero">' +
          '<button type="button" class="cp-big-speak-btn" id="cpListenMain" aria-label="Phát âm thanh">' + ICONS.speaker + '</button>' +
          '<button type="button" class="cp-slow-chip" id="cpListenSlow">Đọc chậm 0.7x</button>' +
        '</div>' +
        '<div class="cp-options-grid">' +
          step.options.map(function (opt, i) {
            return '<button type="button" class="cp-option-card" data-opt-idx="' + i + '">' +
              '<span class="cp-opt-num">' + (i + 1) + '</span>' +
              '<span class="cp-opt-body">' +
                '<span class="cp-opt-main">' + esc(opt.m) + '</span>' +
              '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>';

    document.getElementById('cpListenMain').onclick = function () { speakText(w.h, false); };
    document.getElementById('cpListenSlow').onclick = function () { speakText(w.h, true); };
    speakText(w.h);

    var btns = body.querySelectorAll('.cp-option-card');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (activeSession.answeredCurrent) return;
        activeSession.answeredCurrent = true;
        var idx = Number(btn.getAttribute('data-opt-idx'));
        var chosen = step.options[idx];
        var ok = chosen && chosen.h === w.h;

        btns.forEach(function (b, bi) {
          b.disabled = true;
          if (step.options[bi].h === w.h) b.classList.add('is-correct');
          else if (bi === idx && !ok) b.classList.add('is-wrong');
        });

        recordOutcome(step, ok, w);
        var detail = '<strong>' + esc(w.h) + '</strong> (' + esc(w.p) + ') — ' + esc(w.m);
        showFeedback(ok, ok ? 'Chính xác!' : 'Chưa đúng rồi — sẽ ôn lại cuối bài', detail, advanceStep);
      });
    });
  }

  function renderMeaningPickStep(body, step) {
    var w = step.word;
    body.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-step-badge">' + (step._isRetry ? 'Ôn lại câu sai · Chọn chữ Hán' : 'Chọn chữ Hán tương ứng') + '</div>' +
        '<div class="cp-prompt-vi">' + esc(w.m) + '</div>' +
        (w.pos ? '<div class="cp-prompt-hint">Từ loại: ' + esc(w.pos) + '</div>' : '') +
        '<div class="cp-options-grid cp-options-hanzi">' +
          step.options.map(function (opt, i) {
            return '<button type="button" class="cp-option-card cp-opt-zh-card" data-opt-idx="' + i + '">' +
              '<span class="cp-opt-num">' + (i + 1) + '</span>' +
              '<span class="cp-opt-body">' +
                '<span class="cp-opt-zh">' + esc(opt.h) + '</span>' +
                '<span class="cp-opt-py cp-pinyin">' + esc(opt.p) + '</span>' +
              '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>';

    var btns = body.querySelectorAll('.cp-option-card');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (activeSession.answeredCurrent) return;
        activeSession.answeredCurrent = true;
        var idx = Number(btn.getAttribute('data-opt-idx'));
        var chosen = step.options[idx];
        var ok = chosen && chosen.h === w.h;

        btns.forEach(function (b, bi) {
          b.disabled = true;
          if (step.options[bi].h === w.h) b.classList.add('is-correct');
          else if (bi === idx && !ok) b.classList.add('is-wrong');
        });

        speakText(w.h);
        recordOutcome(step, ok, w);
        var detail = '<strong>' + esc(w.h) + '</strong> (' + esc(w.p) + ') — ' + esc(w.m);
        showFeedback(ok, ok ? 'Chuẩn xác!' : 'Nhầm mất rồi — sẽ ôn lại cuối bài', detail, advanceStep);
      });
    });
  }

  function renderMatchPairsStep(body, step) {
    var leftItems = shuffleArr(step.pairs);
    var rightItems = shuffleArr(step.pairs);
    var selectedLeft = null;
    var selectedRight = null;
    var matchedSet = new Set();
    var hadWrong = false;

    body.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-step-badge">Nối cặp Hán tự và nghĩa</div>' +
        '<div class="cp-match-grid">' +
          '<div class="cp-match-col" id="cpMatchLeft">' +
            leftItems.map(function (w) {
              return '<button type="button" class="cp-match-tile" data-side="left" data-key="' + esc(w.h) + '">' +
                '<span class="cp-match-zh">' + esc(w.h) + '</span>' +
                '<span class="cp-match-py cp-pinyin">' + esc(w.p) + '</span>' +
              '</button>';
            }).join('') +
          '</div>' +
          '<div class="cp-match-col" id="cpMatchRight">' +
            rightItems.map(function (w) {
              return '<button type="button" class="cp-match-tile cp-match-vi-tile" data-side="right" data-key="' + esc(w.h) + '">' +
                '<span>' + esc(w.m) + '</span>' +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>';

    function tryResolvePair() {
      if (!selectedLeft || !selectedRight) return;
      var lKey = selectedLeft.getAttribute('data-key');
      var rKey = selectedRight.getAttribute('data-key');
      var lEl = selectedLeft;
      var rEl = selectedRight;
      selectedLeft = null;
      selectedRight = null;

      if (lKey === rKey) {
        matchedSet.add(lKey);
        lEl.classList.remove('is-selected');
        rEl.classList.remove('is-selected');
        lEl.classList.add('is-matched');
        rEl.classList.add('is-matched');
        lEl.disabled = true;
        rEl.disabled = true;
        speakText(lKey);
        syncWordSRS(lKey, true);
        if (activeSession.masteredWords.indexOf(lKey) === -1) {
          activeSession.masteredWords.push(lKey);
        }
        if (matchedSet.size === step.pairs.length) {
          activeSession.answeredCurrent = true;
          if (!step._isRetry) {
            activeSession.gradedTotal++;
            if (!hadWrong) activeSession.firstTryCorrect++;
          }
          showFeedback(true, hadWrong ? 'Đã ghép xong hết!' : 'Tuyệt vời! Nối đúng không sai phát nào!', '', advanceStep);
        }
      } else {
        hadWrong = true;
        var wordObj = step.pairs.find(function (w) { return w.h === lKey; });
        if (wordObj) {
          syncWordSRS(wordObj.h, false);
          if (!activeSession.mistakes.some(function (m) { return m.h === wordObj.h; })) {
            activeSession.mistakes.push(wordObj);
          }
        }
        lEl.classList.add('is-shake');
        rEl.classList.add('is-shake');
        setTimeout(function () {
          lEl.classList.remove('is-selected', 'is-shake');
          rEl.classList.remove('is-selected', 'is-shake');
        }, 420);
      }
    }

    body.querySelectorAll('.cp-match-tile').forEach(function (tile) {
      tile.addEventListener('click', function () {
        if (tile.disabled) return;
        var side = tile.getAttribute('data-side');
        if (side === 'left') {
          if (selectedLeft) selectedLeft.classList.remove('is-selected');
          selectedLeft = tile;
          tile.classList.add('is-selected');
          speakText(tile.getAttribute('data-key'));
        } else {
          if (selectedRight) selectedRight.classList.remove('is-selected');
          selectedRight = tile;
          tile.classList.add('is-selected');
        }
        tryResolvePair();
      });
    });
  }

  function renderGrammarTipStep(body, step) {
    var tip = step.tip;
    body.innerHTML =
      '<div class="cp-card cp-grammar-card">' +
        '<div class="cp-step-badge">Mẹo ngữ pháp</div>' +
        '<h2 class="cp-grammar-title">' + esc(tip.title) + '</h2>' +
        '<div class="cp-grammar-pattern">' + esc(tip.pattern) + '</div>' +
        '<p class="cp-grammar-exp">' + esc(tip.explanation) + '</p>' +
        '<div class="cp-grammar-examples">' +
          (tip.examples || []).map(function (ex, idx) {
            return '<div class="cp-grammar-ex-row">' +
              '<div>' +
                '<div class="cp-example-zh">' + esc(ex.zh) + '</div>' +
                '<div class="cp-example-py cp-pinyin">' + esc(ex.py) + '</div>' +
                '<div class="cp-example-vi">' + esc(ex.vi) + '</div>' +
              '</div>' +
              '<button type="button" class="cp-mini-speak" data-gex="' + idx + '" aria-label="Nghe ví dụ">' + ICONS.speaker + '</button>' +
            '</div>';
          }).join('') +
        '</div>' +
      '</div>';

    body.querySelectorAll('[data-gex]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var ex = tip.examples[Number(btn.getAttribute('data-gex'))];
        if (ex) speakText(ex.zh);
      });
    });

    var actions = document.getElementById('cpFooterActions');
    actions.innerHTML = '<button type="button" class="btn primary cp-next-btn" id="cpTipNext">Đã hiểu, thực hành ngay →</button>';
    document.getElementById('cpTipNext').onclick = advanceStep;
  }

  function renderFillBlankStep(body, step) {
    var s = step.sentence;
    var b = s.blank;
    var options = shuffleArr(b.options || []);

    body.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-step-badge">' + (step._isRetry ? 'Ôn lại · Điền từ vào chỗ trống' : 'Chọn từ điền vào chỗ trống') + '</div>' +
        '<div class="cp-blank-sentence">' +
          '<span>' + esc(b.before) + '</span>' +
          '<span class="cp-blank-slot" id="cpBlankSlot">＿＿</span>' +
          '<span>' + esc(b.after) + '</span>' +
        '</div>' +
        '<div class="cp-prompt-hint">' + esc(s.vi) + '</div>' +
        '<div class="cp-options-grid cp-options-hanzi">' +
          options.map(function (opt, i) {
            return '<button type="button" class="cp-option-card cp-opt-zh-card" data-opt="' + esc(opt) + '">' +
              '<span class="cp-opt-num">' + (i + 1) + '</span>' +
              '<span class="cp-opt-zh">' + esc(opt) + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>';

    var btns = body.querySelectorAll('.cp-option-card');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (activeSession.answeredCurrent) return;
        activeSession.answeredCurrent = true;
        var chosen = btn.getAttribute('data-opt');
        var ok = chosen === b.answer;
        var slot = document.getElementById('cpBlankSlot');
        if (slot) {
          slot.textContent = b.answer;
          slot.classList.add(ok ? 'is-correct' : 'is-wrong');
        }
        btns.forEach(function (other) {
          other.disabled = true;
          var val = other.getAttribute('data-opt');
          if (val === b.answer) other.classList.add('is-correct');
          else if (other === btn && !ok) other.classList.add('is-wrong');
        });

        speakText(s.zh);
        recordOutcome(step, ok, null);
        var detail = '<strong>' + esc(s.zh) + '</strong><br><span class="cp-pinyin">' + esc(s.py) + '</span>';
        showFeedback(ok, ok ? 'Điền chuẩn rồi!' : 'Chưa đúng — đáp án đúng là "' + b.answer + '"', detail, advanceStep);
      });
    });
  }

  function renderSentenceBuildStep(body, step) {
    var s = step.sentence;
    var expected = (s.tokens || []).join('');
    var bank = shuffleArr((s.tokens || []).map(function (t, idx) { return { id: idx, text: t }; }));
    var placed = [];

    body.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-step-badge">' + (step._isRetry ? 'Ôn lại · Xếp thành câu' : 'Xếp các từ sau thành câu hoàn chỉnh') + '</div>' +
        '<div class="cp-prompt-vi">' + esc(s.vi) + '</div>' +
        '<div class="cp-sentence-tray" id="cpSentenceTray"><span class="cp-tray-placeholder">Chạm vào từng khối bên dưới để ghép câu...</span></div>' +
        '<div class="cp-token-bank" id="cpTokenBank"></div>' +
      '</div>';

    var trayEl = document.getElementById('cpSentenceTray');
    var bankEl = document.getElementById('cpTokenBank');
    var actions = document.getElementById('cpFooterActions');

    function redraw() {
      if (placed.length === 0) {
        trayEl.innerHTML = '<span class="cp-tray-placeholder">Chạm vào từng khối bên dưới để ghép câu...</span>';
      } else {
        trayEl.innerHTML = placed.map(function (tok, pi) {
          return '<button type="button" class="cp-token-chip is-placed" data-placed-idx="' + pi + '">' + esc(tok.text) + '</button>';
        }).join('');
        trayEl.querySelectorAll('.cp-token-chip').forEach(function (btn) {
          btn.onclick = function () {
            if (activeSession.answeredCurrent) return;
            var pi = Number(btn.getAttribute('data-placed-idx'));
            placed.splice(pi, 1);
            redraw();
          };
        });
      }

      var placedIds = new Set(placed.map(function (t) { return t.id; }));
      bankEl.innerHTML = bank.map(function (tok) {
        var used = placedIds.has(tok.id);
        return '<button type="button" class="cp-token-chip' + (used ? ' is-used' : '') + '" data-bank-id="' + tok.id + '"' + (used ? ' disabled' : '') + '>' + esc(tok.text) + '</button>';
      }).join('');
      bankEl.querySelectorAll('.cp-token-chip').forEach(function (btn) {
        btn.onclick = function () {
          if (activeSession.answeredCurrent) return;
          var bid = Number(btn.getAttribute('data-bank-id'));
          var tok = bank.find(function (t) { return t.id === bid; });
          if (tok) {
            placed.push(tok);
            redraw();
          }
        };
      });

      if (!activeSession.answeredCurrent) {
        actions.innerHTML = '<button type="button" class="btn primary cp-next-btn" id="cpCheckSentence"' + (placed.length === 0 ? ' disabled' : '') + '>Kiểm tra</button>';
        document.getElementById('cpCheckSentence').onclick = function () {
          if (activeSession.answeredCurrent) return;
          activeSession.answeredCurrent = true;
          var built = placed.map(function (t) { return t.text; }).join('');
          var ok = built === expected;
          speakText(s.zh);
          recordOutcome(step, ok, null);
          var detail = '<strong>' + esc(s.zh) + '</strong><br><span class="cp-pinyin">' + esc(s.py) + '</span>';
          showFeedback(ok, ok ? 'Ghép câu chuẩn xác!' : 'Chưa đúng thứ tự — câu đúng:', detail, advanceStep);
        };
      }
    }

    redraw();
  }

  function renderDialogueStep(body, step) {
    var dlg = step.dialogue;
    var lines = (dlg && dlg.lines) || [];

    body.innerHTML =
      '<div class="cp-dialogue-wrap">' +
        '<div class="cp-dialogue-context">' + esc(dlg.context || 'Hội thoại bài khóa') + '</div>' +
        '<div class="cp-chat-stream" id="cpChatStream"></div>' +
      '</div>';

    var stream = document.getElementById('cpChatStream');
    var actions = document.getElementById('cpFooterActions');
    activeSession.dialogueCursor = 0;

    function appendBubble(line, idx) {
      var sideClass = line.side === 'right' ? 'is-right' : 'is-left';
      var bubble = document.createElement('div');
      bubble.className = 'cp-chat-row ' + sideClass;
      bubble.innerHTML =
        '<div class="cp-chat-speaker">' + esc(line.speaker) + '</div>' +
        '<button type="button" class="cp-chat-bubble" data-chat-idx="' + idx + '">' +
          '<div class="cp-chat-zh">' + esc(line.zh) + '</div>' +
          '<div class="cp-chat-py cp-pinyin">' + esc(line.py) + '</div>' +
          '<div class="cp-chat-vi">' + esc(line.vi) + '</div>' +
        '</button>';
      bubble.querySelector('.cp-chat-bubble').onclick = function () {
        speakText(line.zh);
      };
      stream.appendChild(bubble);
      body.scrollTop = body.scrollHeight;
      speakText(line.zh);
    }

    function stepDialogue() {
      updateHeaderProgress();
      clearFeedback();
      if (activeSession.dialogueCursor >= lines.length) {
        showFeedback(true, 'Hoàn thành bài khóa hội thoại!', 'Bạn đã nắm trọn tình huống thực tế của bài này.', advanceStep);
        return;
      }
      var line = lines[activeSession.dialogueCursor];
      if (!line.isUserTurn) {
        appendBubble(line, activeSession.dialogueCursor);
        activeSession.dialogueCursor++;
        // If next line is user's turn, show choices immediately; otherwise show "Nghe tiếp" button
        if (activeSession.dialogueCursor < lines.length && lines[activeSession.dialogueCursor].isUserTurn) {
          setTimeout(stepDialogue, 450);
        } else if (activeSession.dialogueCursor < lines.length) {
          actions.innerHTML = '<button type="button" class="btn primary cp-next-btn" id="cpChatCont">Câu tiếp theo →</button>';
          document.getElementById('cpChatCont').onclick = stepDialogue;
        } else {
          setTimeout(stepDialogue, 500);
        }
        return;
      }

      // User interactive reply turn!
      var choices = shuffleArr(line.choices || []);
      var turnHadMistake = false;
      actions.innerHTML =
        '<div class="cp-chat-prompt-box">' +
          '<div class="cp-chat-prompt-label">Lượt của bạn · ' + esc(line.prompt || 'Chọn câu trả lời phù hợp') + '</div>' +
          '<div class="cp-chat-choices">' +
            choices.map(function (c, ci) {
              return '<button type="button" class="cp-chat-choice-btn" data-cidx="' + ci + '">' +
                '<span class="cp-chat-choice-zh">' + esc(c.zh) + '</span>' +
                '<span class="cp-chat-choice-py cp-pinyin">' + esc(c.py) + '</span>' +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>';

      actions.querySelectorAll('.cp-chat-choice-btn').forEach(function (btn) {
        btn.onclick = function () {
          var ci = Number(btn.getAttribute('data-cidx'));
          var choice = choices[ci];
          if (choice && choice.correct) {
            activeSession.gradedTotal++;
            if (!turnHadMistake) activeSession.firstTryCorrect++;
            appendBubble(line, activeSession.dialogueCursor);
            activeSession.dialogueCursor++;
            setTimeout(stepDialogue, 650);
          } else {
            turnHadMistake = true;
            btn.classList.add('is-wrong');
            btn.disabled = true;
            if (typeof window.showToast === 'function') {
              window.showToast('Chưa khớp ngữ cảnh, thử chọn câu khác nhé!', 'warning');
            }
          }
        };
      });
    }

    stepDialogue();
  }

  function renderPinyinTypeStep(body, step) {
    var w = step.word;
    body.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-step-badge">' + (step._isRetry ? 'Ôn lại · Phản xạ gõ Pinyin' : 'Phản xạ chủ động · Gõ Pinyin không cần dấu') + '</div>' +
        '<div class="cp-prompt-vi">' + esc(w.m) + '</div>' +
        '<div class="cp-audio-row" style="margin-bottom: 18px;">' +
          '<button type="button" class="btn cp-audio-btn" id="cpTypeSpeak">' + ICONS.speaker + '<span>Nghe gợi ý</span></button>' +
          '<button type="button" class="btn cp-audio-btn cp-audio-slow" id="cpTypeSlow"><span>Đọc chậm</span></button>' +
        '</div>' +
        '<div class="cp-pinyin-input-wrap">' +
          '<input type="text" id="cpPinyinInput" class="cp-pinyin-input" placeholder="Gõ Pinyin không dấu (vd: nihao)..." autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '</div>' +
      '</div>';

    document.getElementById('cpTypeSpeak').onclick = function () { speakText(w.h, false); };
    document.getElementById('cpTypeSlow').onclick = function () { speakText(w.h, true); };
    speakText(w.h);

    var input = document.getElementById('cpPinyinInput');
    var actions = document.getElementById('cpFooterActions');
    actions.innerHTML = '<button type="button" class="btn primary cp-next-btn" id="cpCheckPinyin">Kiểm tra</button>';

    function submitPinyin() {
      if (activeSession.answeredCurrent) return;
      var val = (input.value || '').trim();
      if (!val) {
        input.focus();
        return;
      }
      activeSession.answeredCurrent = true;
      input.disabled = true;
      var ok = isPinyinAnswerMatch(val, w.p);
      input.classList.add(ok ? 'is-correct' : 'is-wrong');
      recordOutcome(step, ok, w);
      var detail = '<strong>' + esc(w.h) + '</strong> (' + esc(w.p) + ') — ' + esc(w.m);
      showFeedback(ok, ok ? 'Nhớ sâu tuyệt đối!' : 'Chưa khớp Pinyin — xem lại nhé', detail, advanceStep);
    }

    document.getElementById('cpCheckPinyin').onclick = submitPinyin;
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitPinyin();
      }
    });
    setTimeout(function () { input.focus(); }, 60);
  }

  // ==================== COMPLETION SCREEN ====================
  function finishSession() {
    if (!activeSession) return;
    activeSession.completed = true;
    clearFeedback();

    var unit = activeSession.unit;
    var stageKey = activeSession.stageKey;
    var accuracy = activeSession.gradedTotal > 0
      ? Math.round((activeSession.firstTryCorrect / activeSession.gradedTotal) * 100)
      : 100;

    var fillEl = document.getElementById('cpProgressFill');
    if (fillEl) fillEl.style.width = '100%';

    var passed = true;
    var xpEarned = 0;
    var starsEarned = 0;
    var headline = 'Hoàn thành chặng!';
    var subtitle = '';

    if (stageKey === 'skip_test') {
      passed = accuracy >= 80;
      if (passed) {
        xpEarned = 60;
        // Unlock target unit and mark earlier units unlocked so path stays continuous
        for (var i = 1; i <= unit.id; i++) {
          var uSt = getUnitState(progress, i);
          uSt.skippedUnlock = true;
        }
        recordDailyStudy(xpEarned);
        headline = 'Vượt cấp thành công!';
        subtitle = 'Đã mở khóa tới Bài ' + unit.id + ' (' + unit.titleZh + ').';
      } else {
        headline = 'Chưa đạt điểm vượt cấp';
        subtitle = 'Cần đạt tối thiểu 80% để mở khóa Bài ' + unit.id + ' (hiện đạt ' + accuracy + '%).';
      }
    } else {
      var uState = getUnitState(progress, unit.id);
      // Merge newly mastered vocab words
      activeSession.masteredWords.forEach(function (h) {
        if (uState.vocabLearned.indexOf(h) === -1) uState.vocabLearned.push(h);
      });

      if (stageKey === 'boss') {
        passed = accuracy >= 60;
        if (passed) {
          starsEarned = accuracy >= 90 ? 3 : (accuracy >= 75 ? 2 : 1);
          uState.stages.boss = true;
          uState.stars = Math.max(uState.stars || 0, starsEarned);
          uState.lastReviewed = new Date().toISOString();
          uState.reviewStreak = (uState.reviewStreak || 0) + 1;
          xpEarned = STAGE_META.boss.xp + (starsEarned * 10);
          recordDailyStudy(xpEarned);
          headline = 'Chinh phục Bài ' + unit.id + '!';
          subtitle = unit.id < courseData.units.length
            ? 'Đã mở khóa Bài ' + (unit.id + 1) + ' và nâng độ bền trí nhớ lên 100%.'
            : 'Chúc mừng bạn đã chinh phục trọn bộ 15 bài Giáo trình Hán ngữ Q1!';
        } else {
          headline = 'Cố thêm chút nữa!';
          subtitle = 'Cần đạt tối thiểu 60% ở lần thử đầu để mở khóa bài tiếp theo.';
        }
      } else {
        uState.stages[stageKey] = true;
        if (uState.stages.boss) {
          uState.lastReviewed = new Date().toISOString();
        }
        xpEarned = STAGE_META[stageKey] ? STAGE_META[stageKey].xp : 25;
        recordDailyStudy(xpEarned);
        var nextIdx = STAGE_KEYS.indexOf(stageKey) + 1;
        subtitle = nextIdx < STAGE_KEYS.length
          ? 'Đã mở khóa chặng tiếp theo: ' + STAGE_META[STAGE_KEYS[nextIdx]].label + '.'
          : 'Tiến độ đã được lưu và đồng bộ vào hệ thống SRS.';
      }
    }

    var body = document.getElementById('cpBody');
    var mistakesHtml = activeSession.mistakes.length > 0
      ? '<div class="cp-summary-mistakes">' +
          '<div class="cp-summary-mistakes-title">Từ cần chú ý (đã gửi sang Mix SRS):</div>' +
          '<div class="cp-mistake-chips">' +
            activeSession.mistakes.map(function (w) {
              return '<button type="button" class="cp-mistake-chip" data-mspeak="' + esc(w.h) + '">' +
                '<strong>' + esc(w.h) + '</strong> <span>' + esc(w.p) + '</span> · ' + esc(w.m) +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>'
      : '';

    var starsMarkup = stageKey === 'boss' && passed
      ? '<div class="cp-summary-stars">' + [1, 2, 3].map(function (n) {
          return '<span class="cp-big-star' + (n <= starsEarned ? ' earned' : '') + '">★</span>';
        }).join('') + '</div>'
      : '';

    body.innerHTML =
      '<div class="cp-card cp-summary-card">' +
        starsMarkup +
        '<h2 class="cp-summary-title">' + esc(headline) + '</h2>' +
        '<p class="cp-summary-sub">' + esc(subtitle) + '</p>' +
        '<div class="cp-summary-metrics">' +
          '<div class="cp-metric"><span class="cp-metric-val">' + accuracy + '%</span><span class="cp-metric-lbl">Chính xác</span></div>' +
          '<div class="cp-metric"><span class="cp-metric-val">+' + xpEarned + '</span><span class="cp-metric-lbl">Điểm XP</span></div>' +
          '<div class="cp-metric"><span class="cp-metric-val">' + (progress.streakDays || 1) + ' ngày</span><span class="cp-metric-lbl">Chuỗi học</span></div>' +
        '</div>' +
        mistakesHtml +
      '</div>';

    body.querySelectorAll('[data-mspeak]').forEach(function (btn) {
      btn.onclick = function () { speakText(btn.getAttribute('data-mspeak')); };
    });

    var actions = document.getElementById('cpFooterActions');
    var nextAct = getNextRecommendedAction(courseData.units, progress);
    var nextLabel = passed && !(nextAct.unitId === unit.id && nextAct.stageKey === stageKey)
      ? 'Chặng tiếp theo: Bài ' + nextAct.unitId + ' · ' + STAGE_META[nextAct.stageKey].short + ' →'
      : 'Thử lại chặng này';

    actions.innerHTML =
      '<div class="cp-summary-btn-row">' +
        '<button type="button" class="btn" id="cpBackMapBtn">Về bản đồ</button>' +
        '<button type="button" class="btn primary" id="cpContinueNextBtn">' + esc(nextLabel) + '</button>' +
      '</div>';

    document.getElementById('cpBackMapBtn').onclick = function () { closeSession(true); };
    document.getElementById('cpContinueNextBtn').onclick = function () {
      if (passed) startSession(nextAct.unitId, nextAct.stageKey);
      else startSession(unit.id, stageKey);
    };
  }

  // ==================== INIT & KEYBOARD SHORTCUTS ====================
  function bindGlobalControls() {
    var closeBtn = document.getElementById('cpCloseBtn');
    if (closeBtn) closeBtn.onclick = function () { closeSession(false); };

    var pyBtn = document.getElementById('cpPinyinToggleBtn');
    if (pyBtn) {
      pyBtn.onclick = function () {
        progress.showPinyin = !progress.showPinyin;
        saveProgress();
        syncToolbarButtons();
      };
    }

    var slowBtn = document.getElementById('cpSlowToggleBtn');
    if (slowBtn) {
      slowBtn.onclick = function () {
        progress.slowAudio = !progress.slowAudio;
        saveProgress();
        syncToolbarButtons();
        if (typeof window.showToast === 'function') {
          window.showToast(progress.slowAudio ? 'Đã bật đọc chậm 0.7x' : 'Đã về tốc độ đọc chuẩn', 'info');
        }
      };
    }

    document.addEventListener('keydown', function (e) {
      if (!activeSession) return;
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea') return;

      if (e.key === 'p' || e.key === 'P') {
        progress.showPinyin = !progress.showPinyin;
        saveProgress();
        syncToolbarButtons();
      } else if (e.key === 'Enter') {
        var nextBtn = document.getElementById('cpNextBtn') || document.getElementById('cpIntroContinue') || document.getElementById('cpTipNext') || document.getElementById('cpChatCont');
        if (nextBtn && !nextBtn.disabled) nextBtn.click();
      } else if (['1', '2', '3', '4'].indexOf(e.key) !== -1) {
        var opts = document.querySelectorAll('#cpBody .cp-option-card');
        var idx = Number(e.key) - 1;
        if (opts[idx] && !opts[idx].disabled) opts[idx].click();
      }
    });
  }

  function initCoursePage() {
    bindGlobalControls();
    syncProgressFromCloud();
    fetch('../data/hanngu_q1/course_q1.json')
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        courseData = data;
        renderRoadmap();
      })
      .catch(function (err) {
        var el = document.getElementById('courseRoadmap');
        if (el) {
          el.innerHTML = '<div class="course-loading">Không tải được dữ liệu lộ trình (' + esc(err.message) + '). Vui lòng tải lại trang.</div>';
        }
      });
  }

  document.addEventListener('DOMContentLoaded', initCoursePage);
})(typeof window !== 'undefined' ? window : globalThis);
