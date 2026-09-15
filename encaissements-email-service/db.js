const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = path.join(__dirname, 'encaissements.db');

function open() {
  const db = new sqlite3.Database(DB_PATH);
  db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS encaissements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT,
      amount REAL,
      details TEXT,
      image_path TEXT,
      created_at TEXT
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS summaries_sent (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sent_at TEXT
    )`);
  });
  return db;
}

function insertEncaissement(db, { type, amount, details, image_path, created_at }, cb) {
  const stmt = db.prepare(`INSERT INTO encaissements (type, amount, details, image_path, created_at) VALUES (?, ?, ?, ?, ?)`);
  stmt.run(type, amount, details, image_path, created_at, function (err) {
    stmt.finalize();
    cb(err, this ? this.lastID : null);
  });
}

function querySummary(db, sinceIso, cb) {
  db.all(`SELECT type, COUNT(*) as count, SUM(amount) as total FROM encaissements WHERE created_at >= ? GROUP BY type`, [sinceIso], cb);
}

module.exports = { open, insertEncaissement, querySummary };
