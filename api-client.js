/**
 * WenQing Chinese API Client
 * Connect frontend với Cloudflare Workers backend
 */

class WeiQuanAPI {
  constructor(baseURL) {
    this.baseURL = baseURL || 'http://localhost:8787'; // Default: local dev
    // Sau khi deploy, thay bằng: 'https://weiquan-api.YOUR-SUBDOMAIN.workers.dev'
  }

  async request(endpoint, options = {}) {
    const url = `${this.baseURL}${endpoint}`;

    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...options.headers,
        },
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'API request failed');
      }

      return data;
    } catch (error) {
      console.error('API Error:', error);
      throw error;
    }
  }

  // ==================== VOCABULARY ====================

  async getVocabulary(params = {}) {
    const query = new URLSearchParams(params).toString();
    return this.request(`/api/vocabulary?${query}`);
  }

  async getVocabularyById(id) {
    return this.request(`/api/vocabulary/${id}`);
  }

  async addVocabulary(data) {
    return this.request('/api/vocabulary', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getLevels() {
    return this.request('/api/levels');
  }

  // ==================== SEARCH ====================

  async search(query) {
    return this.request(`/api/search?q=${encodeURIComponent(query)}`);
  }

  // ==================== CUSTOM DECKS ====================

  async getDecks(userId) {
    return this.request(`/api/decks?user_id=${userId}`);
  }

  async getDeckById(deckId) {
    const res = await this.request(`/api/decks/${deckId}`);
    if (res && res.data && Array.isArray(res.data.words)) {
      res.data.words = res.data.words.map(w => this._normalizeDeckWord(w));
    }
    return res;
  }

  _serializeWordForCloud(w) {
    if (!w) return w;
    if (Array.isArray(w.examples) && w.examples.length > 1) {
      return {
        ...w,
        ex: w.examples.map(x => x.ex || '').join(' || '),
        exp: w.examples.map(x => x.exp || '').join(' || '),
        exm: w.examples.map(x => x.exm || '').join(' || '),
      };
    }
    return w;
  }

  _persistCustomSentencesLocal(words) {
    try {
      const savedSentences = JSON.parse(localStorage.getItem('wq_custom_sentences') || '{}');
      (words || []).forEach(w => {
        if (w && w.h && (w.ex || w.e || w.exm || w.exp || (Array.isArray(w.examples) && w.examples.length) || (Array.isArray(w.tokens) && w.tokens.length))) {
          const entry = {
            ex: w.ex || w.e || '',
            exp: w.exp || '',
            exm: w.exm || ''
          };
          if (Array.isArray(w.tokens) && w.tokens.length) entry.tokens = w.tokens;
          if (w.blank) entry.blank = w.blank;
          if (Array.isArray(w.options) && w.options.length) entry.options = w.options;
          if (Array.isArray(w.examples) && w.examples.length) entry.examples = w.examples;
          savedSentences[w.h.trim()] = entry;
        }
      });
      const jsonStr = JSON.stringify(savedSentences);
      // Avoid blowing up localStorage 5MB quota when importing thousands of words
      if (jsonStr.length <= 1800000) {
        localStorage.setItem('wq_custom_sentences', jsonStr);
      }
    } catch (e) { }
  }

  _splitWordsIntoUploadChunks(cloudWords, maxCount = 120, maxBytes = 180000) {
    if (!Array.isArray(cloudWords) || cloudWords.length === 0) return [];
    const chunks = [];
    let current = [];
    let currentBytes = 2;

    for (let i = 0; i < cloudWords.length; i++) {
      const item = cloudWords[i];
      const itemBytes = JSON.stringify(item).length + 1;
      if (current.length > 0 && (current.length >= maxCount || currentBytes + itemBytes > maxBytes)) {
        chunks.push(current);
        current = [];
        currentBytes = 2;
      }
      current.push(item);
      currentBytes += itemBytes;
    }
    if (current.length > 0) chunks.push(current);
    return chunks;
  }

  async _appendDeckWordsWithRetry(deckId, wordsChunk, offset, retries = 2) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.request(`/api/decks/${deckId}/words`, {
          method: 'POST',
          body: JSON.stringify({ words: wordsChunk, offset }),
        });
      } catch (err) {
        lastErr = err;
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        }
      }
    }
    throw lastErr;
  }

  async createDeck(userId, name, words, options = {}) {
    this._persistCustomSentencesLocal(words);
    const cloudWords = (words || []).map(w => this._serializeWordForCloud(w));
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const chunks = this._splitWordsIntoUploadChunks(cloudWords);

    if (chunks.length <= 1) {
      const res = await this.request('/api/decks', {
        method: 'POST',
        body: JSON.stringify({ user_id: userId, name, words: cloudWords }),
      });
      if (onProgress) onProgress(cloudWords.length, cloudWords.length);
      return res;
    }

    // Large deck: create with first chunk, then append remaining chunks safely
    const firstChunk = chunks[0];
    const createRes = await this.request('/api/decks', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId, name, words: firstChunk }),
    });
    if (!createRes || !createRes.success || !createRes.deck_id) {
      return createRes;
    }

    let uploaded = firstChunk.length;
    if (onProgress) onProgress(uploaded, cloudWords.length);

    const deckId = createRes.deck_id;
    try {
      for (let i = 1; i < chunks.length; i++) {
        await this._appendDeckWordsWithRetry(deckId, chunks[i], uploaded);
        uploaded += chunks[i].length;
        if (onProgress) onProgress(uploaded, cloudWords.length);
      }
    } catch (chunkErr) {
      // Clean up partial deck on failure so no broken half-uploaded deck stays on Cloud
      try { await this.deleteDeck(deckId); } catch (e) { }
      throw chunkErr;
    }

    return {
      ...createRes,
      uploaded_words: uploaded,
    };
  }

  async getDeck(deckId) {
    return this.getDeckById(deckId);
  }

  _normalizeDeckWord(w) {
    if (!w) return w;
    let m = w.m || w.meaning || '';
    let ex = w.ex || w.e || w.example || '';
    let exp = w.exp || w.example_pinyin || '';
    let exm = w.exm || w.example_meaning || '';

    const enriched = { ...w, h: w.h || w.hanzi, p: w.p || w.pinyin, m, ex, exp, exm };
    if (typeof window.enrichWordWithSentence === 'function') {
      return window.enrichWordWithSentence(enriched);
    }
    return enriched;
  }

  async updateDeck(deckId, data, options = {}) {
    const payload = { ...data };
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    if (!Array.isArray(payload.words)) {
      return this.request(`/api/decks/${deckId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    }

    this._persistCustomSentencesLocal(payload.words);
    const cloudWords = payload.words.map(w => this._serializeWordForCloud(w));
    const chunks = this._splitWordsIntoUploadChunks(cloudWords);

    if (chunks.length <= 1) {
      payload.words = cloudWords;
      const res = await this.request(`/api/decks/${deckId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (onProgress) onProgress(cloudWords.length, cloudWords.length);
      return res;
    }

    payload.words = chunks[0];
    const updateRes = await this.request(`/api/decks/${deckId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    let uploaded = chunks[0].length;
    if (onProgress) onProgress(uploaded, cloudWords.length);

    for (let i = 1; i < chunks.length; i++) {
      await this._appendDeckWordsWithRetry(deckId, chunks[i], uploaded);
      uploaded += chunks[i].length;
      if (onProgress) onProgress(uploaded, cloudWords.length);
    }

    return {
      ...updateRes,
      uploaded_words: uploaded,
    };
  }

  async adminLogin(username, password) {
    return this.request('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  }

  async deleteDeck(deckId) {
    return this.request(`/api/decks/${deckId}`, {
      method: 'DELETE',
    });
  }

  // ==================== HEALTH ====================

  async health() {
    return this.request('/api/health');
  }
}

// Export API client
const API_BASE_URL = 'https://hanyu.phuonganhkhanh683.workers.dev'; // Production API
const api = new WeiQuanAPI(API_BASE_URL);

window.WeiQuanAPI = api;
console.log('✅ WenQing API Client loaded');
