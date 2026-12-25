'use strict';

const mysql = require('mysql2/promise');
const { config } = require('../config');
const { buildMysqlSslOptions } = require('../config/mysql-ssl');

let academicPool = null;

function getAcademicPool() {
  if (!academicPool) {
    const db = config.academicDb;
    if (!db || !db.host || !db.user || !db.name) {
      return null;
    }
    academicPool = mysql.createPool({
      host: db.host,
      port: db.port,
      user: db.user,
      password: db.password,
      database: db.name,
      waitForConnections: true,
      connectionLimit: 5,
      maxIdle: 5,
      idleTimeout: 30000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      connectTimeout: 10000,
      dateStrings: true,
      timezone: '+05:30',
      ssl: buildMysqlSslOptions(db.ssl),
    });
    academicPool.on('error', (err) => {
      console.warn('[academic-pool] idle error:', err?.code || err?.message);
    });
  }
  return academicPool;
}

async function queryAcademic(sql, params = []) {
  const pool = getAcademicPool();
  if (!pool) return [];
  const [rows] = await pool.query(sql, params);
  return Array.isArray(rows) ? rows : [];
}

module.exports = { getAcademicPool, queryAcademic };
