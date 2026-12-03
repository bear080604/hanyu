// ==================== STATS.JS — Statistics page logic ====================
// Runs on stats.html only. Requires js/shared.js to be loaded first.
// Reads localStorage keys: wq_progress, wq_srs, wq_favorites, wq_custom_decks
// Renders into #statsModalBody inside #section-stats.

// ==================== RENDER STATS SECTION ====================
function renderStatsSection() {
  var bodyEl = document.getElementById('statsModalBody');
  if (!bodyEl) return;

  // ---------- Read learned words ----------
  var progressData = null;
  if (window.WQStorage && WQStorage.getProgress) {
    progressData = WQStorage.getProgress();
  } else {
    try { progressData = JSON.parse(localStorage.getItem('wq_progress')); } catch (e) { }
  }
  var learnedList = (progressData && progressData.learned) || [];

  // ---------- Read SRS data ----------
  var srsData = null;
  if (window.WQStorage && WQStorage.getSRS) {
    srsData = WQStorage.getSRS();
  } else {
    try { srsData = JSON.parse(localStorage.getItem('wq_srs')); } catch (e) { }
  }
  srsData = srsData || {};

  // ---------- Read favorites ----------
  var favList = [];
  if (window.WQStorage && WQStorage.getFavorites) {
    favList = WQStorage.getFavorites() || [];
  } else {
    try { favList = JSON.parse(localStorage.getItem('wq_favorites')) || []; } catch (e) { }
  }

  // ---------- Read custom decks ----------
  var customDecks = [];
  try { customDecks = JSON.parse(localStorage.getItem('wq_custom_decks')) || []; } catch (e) { }

  var esc = window.escapeHtml;

  // ---------- Compute per-level progress ----------
  var levelStats = {};
  var totalWordsGlobal = 0;
  if (typeof DATA !== 'undefined') {
    Object.keys(DATA).forEach(function (lvl) {
      if (lvl === 'custom') return;
      var words = DATA[lvl];
      if (!words || !words.length) return;
      var count = 0;
      words.forEach(function (w) { if (learnedList.indexOf(w.h) !== -1) count++; });
      levelStats[lvl] = { total: words.length, learned: count };
      totalWordsGlobal += words.length;
    });
  }

  // ---------- SRS review due today ----------
  var today = new Date().toISOString().split('T')[0];
  var dueToday = 0;
  Object.keys(srsData).forEach(function (h) {
    var item = srsData[h];
    if (item && item.nextReview && item.nextReview <= today) dueToday++;
  });

  var totalReviewed = Object.keys(srsData).length;

  // ---------- Compute current streak (approximation) ----------
  var streak = learnedList.length > 0 ? Math.max(1, Math.min(30, Math.ceil(learnedList.length / 5))) : 0;

  // ---------- Build HTML ----------
  var html = '';

  // Summary cards — calm Xuan-paper typography, tabular numbers, single cinnabar accent
  html += '<div class="stats-summary-grid" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 16px; margin-bottom: 28px;">';

  html += _statCard('Đã học', learnedList.length + ' từ', true);
  html += _statCard('Chuỗi ngày', streak + ' ngày', false);
  html += _statCard('Yêu thích', favList.length + ' từ', false);
  html += _statCard('Ôn tập hôm nay', dueToday + ' từ', false);
  html += _statCard('Tổng ôn tập', totalReviewed + ' lượt', false);
  html += _statCard('Bộ tự tạo', customDecks.length + ' bộ', false);

  html += '</div>';

  // Per-level progress
  if (Object.keys(levelStats).length > 0) {
    html += '<h3 style="margin-bottom: 16px; font-weight: 600; color: var(--text-primary);">Tiến độ từng cấp HSK</h3>';
    html += '<div style="display: flex; flex-direction: column; gap: 12px; margin-bottom: 28px;">';

    Object.keys(levelStats).forEach(function (lvl) {
      var s = levelStats[lvl];
      var pct = s.total > 0 ? Math.round((s.learned / s.total) * 100) : 0;
      html += '<div class="glass-card" style="padding: 16px 20px;">';
      html += '<div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">';
      html += '<span style="font-weight: 600; color: var(--text-primary);">' + esc(lvl) + '</span>';
      html += '<span class="wq-stat-num" style="font-size: 0.85rem; color: var(--text-secondary);">' + s.learned + ' / ' + s.total + ' từ (' + pct + '%)</span>';
      html += '</div>';
      html += '<div class="progress-bar-bg"><div class="progress-bar-fill" style="width: ' + pct + '%;"></div></div>';
      html += '</div>';
    });

    html += '</div>';
  }

  // SRS breakdown (top mastered words)
  var srsKeys = Object.keys(srsData);
  if (srsKeys.length > 0) {
    // Sort by reviewCount descending to find most-reviewed
    srsKeys.sort(function (a, b) {
      return (srsData[b].reviewCount || 0) - (srsData[a].reviewCount || 0);
    });
    var topWords = srsKeys.slice(0, 10);

    html += '<h3 style="margin-bottom: 16px; font-weight: 600; color: var(--text-primary);">Từ ôn tập nhiều nhất</h3>';
    html += '<div class="glass-card" style="padding: 16px 20px; margin-bottom: 28px;">';
    html += '<table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">';
    html += '<thead><tr style="color: var(--text-muted);">';
    html += '<th style="text-align: left; padding: 8px 10px; font-weight: 500;">Chữ</th>';
    html += '<th style="text-align: right; padding: 8px 10px; font-weight: 500;">Lần ôn</th>';
    html += '<th style="text-align: right; padding: 8px 10px; font-weight: 500;">Ôn tiếp</th>';
    html += '</tr></thead><tbody>';

    topWords.forEach(function (h) {
      var item = srsData[h];
      html += '<tr style="border-top: 1px solid var(--border-subtle);">';
      html += '<td style="padding: 10px; font-size: 1.05rem; color: var(--text-primary);">' + esc(h) + '</td>';
      html += '<td class="wq-stat-num" style="text-align: right; padding: 10px; color: var(--text-secondary);">' + (item.reviewCount || 0) + '</td>';
      html += '<td class="wq-stat-num" style="text-align: right; padding: 10px; color: var(--text-secondary);">' + esc(item.nextReview || '—') + '</td>';
      html += '</tr>';
    });

    html += '</tbody></table>';
    html += '</div>';
  }

  // Words due for review today
  if (dueToday > 0) {
    var dueWords = Object.keys(srsData).filter(function (h) {
      var item = srsData[h];
      return item && item.nextReview && item.nextReview <= today;
    }).slice(0, 20);

    html += '<h3 style="margin-bottom: 16px; font-weight: 600; color: var(--text-primary);">Từ cần ôn hôm nay (' + dueToday + ' từ)</h3>';
    html += '<div class="glass-card" style="padding: 16px 20px; margin-bottom: 28px;">';
    html += '<div style="display: flex; flex-wrap: wrap; gap: 8px;">';

    dueWords.forEach(function (h) {
      html += '<span style="background: var(--accent-red-subtle); border: 1px solid var(--accent-red-border); border-radius: 8px; padding: 6px 12px; font-size: 1rem; color: var(--text-primary);">' + esc(h) + '</span>';
    });

    if (dueToday > 20) {
      html += '<span style="color: var(--text-muted); font-size: 0.85rem; align-self: center;">…và ' + (dueToday - 20) + ' từ khác</span>';
    }

    html += '</div></div>';
  }

  // Favorites list preview
  if (favList.length > 0) {
    html += '<h3 style="margin-bottom: 16px; font-weight: 600; color: var(--text-primary);">Từ yêu thích (' + favList.length + ')</h3>';
    html += '<div class="glass-card" style="padding: 16px 20px;">';
    html += '<div style="display: flex; flex-wrap: wrap; gap: 8px;">';
    favList.slice(0, 30).forEach(function (w) {
      html += '<span title="' + esc(w.p || '') + ' — ' + esc(w.m || '') + '" style="background: var(--bg-raised); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 6px 12px; font-size: 1rem; color: var(--text-primary); cursor: default;">' + esc(w.h) + '</span>';
    });
    if (favList.length > 30) {
      html += '<span style="color: var(--text-muted); font-size: 0.85rem; align-self: center;">…và ' + (favList.length - 30) + ' từ khác</span>';
    }
    html += '</div></div>';
  }

  bodyEl.innerHTML = html;
}

// ---------- Helper: calm typographic summary card ----------
function _statCard(label, value, isPrimary) {
  var valColor = isPrimary ? 'var(--accent-red)' : 'var(--text-primary)';
  return '<div class="glass-card" style="padding: 16px 20px; text-align: left;">' +
    '<div style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 6px;">' + label + '</div>' +
    '<div class="wq-stat-num" style="font-size: 1.4rem; font-weight: 600; color: ' + valColor + ';">' + value + '</div>' +
    '</div>';
}

// ==================== CLOUD SYNC FOR CUSTOM DECK COUNT ====================
function syncCloudCustomDecksForStats() {
  if (!window.WeiQuanAPI || !window.WeiQuanAPI.getDecks) return;
  window.WeiQuanAPI.getDecks('default_user').then(function (res) {
    if (!res || !res.success || !Array.isArray(res.data)) return;
    var localDecks = [];
    try { localDecks = JSON.parse(localStorage.getItem('wq_custom_decks')) || []; } catch (e) { }
    var localById = {};
    localDecks.forEach(function (d) {
      var key = String(d.cloudId || d.id);
      localById[key] = d;
    });
    var merged = res.data.map(function (cd) {
      var existing = localById[String(cd.id)] || localDecks.find(function (ld) { return ld.name === cd.name; });
      var words = (existing && Array.isArray(existing.words) && existing.words.length > 0) ? existing.words : [];
      return {
        id: cd.id,
        cloudId: cd.id,
        name: cd.name,
        words: words,
        wordCount: Number(cd.word_count) || words.length || 0,
        createdAt: (cd.created_at || '').split(' ')[0].split('T')[0] || ''
      };
    });
    var cloudIds = new Set(res.data.map(function (cd) { return String(cd.id); }));
    var unsynced = localDecks.filter(function (ld) {
      return !ld.cloudId && !cloudIds.has(String(ld.id)) && !merged.some(function (m) { return m.name === ld.name; });
    });
    localStorage.setItem('wq_custom_decks', JSON.stringify(unsynced.concat(merged)));
    renderStatsSection();
  }).catch(function () { });
}

// ==================== DOM CONTENT LOADED ====================
document.addEventListener('DOMContentLoaded', function () {
  renderStatsSection();
  syncCloudCustomDecksForStats();
  document.addEventListener('wq:data-ready', function () {
    renderStatsSection();
  });
});
