import session from 'express-session';
import { db } from './db.js';

/** Небольшое хранилище сессий на той же SQLite-базе, без MemoryStore. */
export class SQLiteSessionStore extends session.Store {
  constructor() {
    super();
    this.getStatement = db.prepare('SELECT sess, expired FROM sessions WHERE sid = ?');
    this.setStatement = db.prepare(`
      INSERT INTO sessions (sid, sess, expired) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expired = excluded.expired
    `);
    this.destroyStatement = db.prepare('DELETE FROM sessions WHERE sid = ?');
    this.touchStatement = db.prepare('UPDATE sessions SET expired = ? WHERE sid = ?');
    this.cleanupStatement = db.prepare('DELETE FROM sessions WHERE expired <= ?');
  }

  get(sid, callback) {
    try {
      const row = this.getStatement.get(sid);
      if (!row) return callback(null, null);
      if (row.expired <= Date.now()) {
        this.destroyStatement.run(sid);
        return callback(null, null);
      }
      return callback(null, JSON.parse(row.sess));
    } catch (error) {
      return callback(error);
    }
  }

  set(sid, sess, callback = () => {}) {
    try {
      const expiry = sess.cookie?.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + (sess.cookie?.maxAge || 7 * 24 * 60 * 60 * 1000);
      this.setStatement.run(sid, JSON.stringify(sess), expiry);
      this.cleanupStatement.run(Date.now());
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      this.destroyStatement.run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, sess, callback = () => {}) {
    try {
      const expiry = sess.cookie?.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + (sess.cookie?.maxAge || 7 * 24 * 60 * 60 * 1000);
      this.touchStatement.run(expiry, sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }
}
