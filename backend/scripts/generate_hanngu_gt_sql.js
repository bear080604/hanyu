const fs = require('fs');
const path = require('path');

// Generate safe additive SQL seed for Bài 1-GT .. Bài 15-GT from data/hanngu_q1/all_bai_1_15.json
// Does NOT touch any other existing custom_decks on D1.
const srcPath = path.join(__dirname, '../../data/hanngu_q1/all_bai_1_15.json');
const outPath = path.join(__dirname, '../seed_hanngu_gt.sql');

const decks = JSON.parse(fs.readFileSync(srcPath, 'utf8'));

function esc(str) {
  if (str === null || str === undefined || str === '') return 'NULL';
  return `'` + String(str).replace(/'/g, "''") + `'`;
}

const sql = [];
sql.push('-- Additive seed for Giáo trình Hán ngữ Q1 (Bài 1-GT .. Bài 15-GT)');
sql.push('-- Safe: only replaces decks named Bài 1-GT .. Bài 15-GT for default_user (user_id = 1)');
sql.push("INSERT OR IGNORE INTO users (id, username) VALUES (1, 'default_user');");
sql.push('');

let totalWords = 0;

decks.forEach((deck, idx) => {
  const name = deck.name;
  // Space updated_at by -idx seconds so ORDER BY updated_at DESC displays Bài 1-GT -> Bài 15-GT in order
  const tsExpr = idx === 0 ? "datetime('now')" : `datetime('now', '-${idx} seconds')`;
  const deckIdSubquery = `(SELECT id FROM custom_decks WHERE user_id = 1 AND name = ${esc(name)} ORDER BY id DESC LIMIT 1)`;

  sql.push(`-- ${name} (${deck.words.length} words)`);
  sql.push(`DELETE FROM custom_deck_words WHERE deck_id IN (SELECT id FROM custom_decks WHERE user_id = 1 AND name = ${esc(name)});`);
  sql.push(`DELETE FROM custom_decks WHERE user_id = 1 AND name = ${esc(name)};`);
  sql.push(`INSERT INTO custom_decks (user_id, name, created_at, updated_at) VALUES (1, ${esc(name)}, ${tsExpr}, ${tsExpr});`);

  deck.words.forEach((w, sortOrder) => {
    totalWords++;
    sql.push(
      `INSERT INTO custom_deck_words (deck_id, hanzi, pinyin, meaning, example, example_pinyin, example_meaning, sort_order) VALUES (${deckIdSubquery}, ${esc(w.h)}, ${esc(w.p)}, ${esc(w.m)}, ${esc(w.ex)}, ${esc(w.exp)}, ${esc(w.exm)}, ${sortOrder});`
    );
  });
  sql.push('');
});

fs.writeFileSync(outPath, sql.join('\n'), 'utf8');
console.log(`Generated ${outPath}: ${decks.length} decks, ${totalWords} words`);
