// ---------- WQStorage module - Single User ----------
(function () {
  const STORAGE_KEYS = {
    FAVORITES: 'wq_favorites',
    PROGRESS: 'wq_progress',
    SRS: 'wq_srs',
    CUSTOM_DECKS: 'wq_custom_decks'
  };

  function safeRead(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  window.WQStorage = {
    getFavorites() { return safeRead(STORAGE_KEYS.FAVORITES, []); },
    saveFavorites(data) { localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify(data || [])); },

    getProgress() { return safeRead(STORAGE_KEYS.PROGRESS, null); },
    saveProgress(data) { localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(data || {})); },

    getSRS() { return safeRead(STORAGE_KEYS.SRS, {}); },
    saveSRS(data) { localStorage.setItem(STORAGE_KEYS.SRS, JSON.stringify(data || {})); },

    getCustomDecks() { return safeRead(STORAGE_KEYS.CUSTOM_DECKS, []); },
    saveCustomDecks(data) { localStorage.setItem(STORAGE_KEYS.CUSTOM_DECKS, JSON.stringify(data || [])); }
  };
})();
