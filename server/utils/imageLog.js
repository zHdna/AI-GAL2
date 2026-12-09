/**
 * imageLog.js — 生图 / 生视频失败的**落盘**日志。
 *
 * 为什么需要它
 * ------------
 * 生图是「即发即忘」：HTTP 先回 {status:'pending'}，真正出图在后台，失败只有 console.error。
 * 而用户跑的是控制台程序，关窗/重启就全丢了 —— 排查「头像为什么一直不出」时只能靠文件
 * 时间戳考古（2026-12-06 实测：一次头像失败 + 一次登场 CG 消失，两头都无迹可查）。
 *
 * 位置：<DATA_ROOT>/logs/image-errors.log，一行一条 JSON；超过 2 MB 自动滚成 .1。
 * 日志写入失败绝不抛出 —— 它只服务排查，不能反过来影响主流程。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { DATA_ROOT } = require('../paths');

const LOG_DIR = path.join(DATA_ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'image-errors.log');
const MAX_BYTES = 2 * 1024 * 1024;

function logImageFailure(info) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size > MAX_BYTES) { try { fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch { /* 滚动失败不影响写 */ } }
    } catch { /* 文件还不存在 */ }
    const rec = Object.assign({ ts: new Date().toISOString() }, info || {});
    if (rec.prompt) rec.prompt = String(rec.prompt).slice(0, 300);
    if (rec.stack) rec.stack = String(rec.stack).split('\n').slice(0, 4).join(' | ');
    fs.appendFileSync(LOG_FILE, JSON.stringify(rec) + '\n', 'utf8');
  } catch (e) { /* 日志失败不影响功能 */ }
}

module.exports = { logImageFailure, LOG_FILE, LOG_DIR };