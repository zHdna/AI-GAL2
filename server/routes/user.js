/**
 * User Profile Routes (multi-user + avatar upload)
 */
const { Router } = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const {
  USER_APPEARANCE_OPTIONS,
  parseUserAppearance,
  normalizeUserAppearance,
  buildUserRosterTags,
  syncUserToScopedSaves,
} = require('../utils/userAppearance');

function formatUserRow(row) {
  if (!row) return row;
  const appearance = parseUserAppearance(row.appearance);
  return {
    ...row,
    appearance,
    roster_tags: buildUserRosterTags(appearance),
  };
}

// Ensure avatars directory exists (writable data dir — 见 server/paths.js)
const avatarDir = require('../paths').AVATARS_DIR;
fs.mkdirSync(avatarDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: avatarDir,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname) || '.png';
      cb(null, `user_${Date.now()}${ext}`);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('仅支持 PNG/JPG/GIF/WEBP 格式'));
    }
  }
});

module.exports = (db) => {
  const router = Router();

  // Appearance dropdown schema (Chinese labels -> English roster tags)
  router.get('/appearance-options', (req, res) => {
    res.json({ fields: USER_APPEARANCE_OPTIONS });
  });

  // List all users (stable ID order; self-heal if none active)
  router.get('/', (req, res) => {
    let rows = db.prepare('SELECT * FROM user_profile ORDER BY id ASC').all();
    if (rows.length > 0 && !rows.some(r => r.is_active === 1)) {
      db.prepare('UPDATE user_profile SET is_active = 1 WHERE id = ?').run(rows[0].id);
      rows = db.prepare('SELECT * FROM user_profile ORDER BY id ASC').all();
    }
    res.json(rows.map(formatUserRow));
  });

  // Get active user
  router.get('/active', (req, res) => {
    const row = db.prepare('SELECT * FROM user_profile WHERE is_active = 1 LIMIT 1').get();
    res.json(row ? formatUserRow(row) : { id: 0, name: '我', avatar: '', intro: '', appearance: {}, roster_tags: {} });
  });

  // Create new user profile
  router.post('/', (req, res) => {
    const { name, avatar, intro, persona_name, persona_avatar, appearance } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: '姓名不能为空' });
    if (String(name).length > 50) return res.status(400).json({ error: '姓名过长（最大50字符）' });
    if (intro && String(intro).length > 2000) return res.status(400).json({ error: '简介过长（最大2000字符）' });

    const appearanceJson = JSON.stringify(normalizeUserAppearance(appearance));
    const result = db.prepare('INSERT INTO user_profile (name, avatar, intro, persona_name, persona_avatar, appearance) VALUES (?, ?, ?, ?, ?, ?)')
      .run(name.trim(), avatar || '', intro || '', persona_name || '', persona_avatar || '', appearanceJson);
    const row = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(formatUserRow(row));
  });

  // Update user profile
  router.put('/:id', (req, res) => {
    const { name, avatar, intro, persona_name, persona_avatar, appearance } = req.body;
    const existing = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: '用户不存在' });

    // Validate
    if (name !== undefined && name !== null) {
      if (!String(name).trim()) return res.status(400).json({ error: '姓名不能为空字符串' });
      if (String(name).length > 50) return res.status(400).json({ error: '姓名过长（最大50字符）' });
    }
    if (intro !== undefined && intro !== null && String(intro).length > 2000) {
      return res.status(400).json({ error: '简介过长（最大2000字符）' });
    }
    if (persona_name !== undefined && persona_name !== null && String(persona_name).length > 50) {
      return res.status(400).json({ error: '扮演角色名过长（最大50字符）' });
    }

    const appearanceJson = appearance !== undefined
      ? JSON.stringify(normalizeUserAppearance(appearance))
      : null;

    db.prepare(`UPDATE user_profile SET name = COALESCE(?, name), avatar = COALESCE(?, avatar), intro = COALESCE(?, intro), persona_name = COALESCE(?, persona_name), persona_avatar = COALESCE(?, persona_avatar), appearance = COALESCE(?, appearance), updated_at = datetime('now') WHERE id = ?`)
      .run(name, avatar, intro, persona_name, persona_avatar, appearanceJson, req.params.id);
    const row = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(req.params.id);
    if (row) {
      syncUserToScopedSaves(db, row, {
        saveId: req.body && req.body.save_id,
        conversationId: req.body && req.body.conversation_id,
        rebindTarget: false,
      });
    }
    res.json(formatUserRow(row));
  });

  // Delete user (auto-switches to another user if deleting the active one; prevents deleting the last user)
  router.delete('/:id', (req, res) => {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: '无效的用户 ID' });
    const existing = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(targetId);
    if (!existing) return res.status(404).json({ error: '用户不存在' });

    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM user_profile').get();
    if (!countRow || countRow.cnt <= 1) {
      return res.status(400).json({ error: '至少保留一个用户角色，无法删除最后一个用户' });
    }

    const nextActive = db.transaction((id, wasActive) => {
      db.prepare('UPDATE saves SET user_id = NULL WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM user_profile WHERE id = ?').run(id);
      let activeRow = db.prepare('SELECT * FROM user_profile WHERE is_active = 1 ORDER BY id ASC LIMIT 1').get();
      if (wasActive || !activeRow) {
        const fallback = db.prepare('SELECT * FROM user_profile ORDER BY id ASC LIMIT 1').get();
        if (fallback) {
          db.prepare('UPDATE user_profile SET is_active = 0').run();
          db.prepare("UPDATE user_profile SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(fallback.id);
          activeRow = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(fallback.id);
        }
      }
      return activeRow || null;
    })(targetId, existing.is_active === 1);

    const saveId = (req.query && req.query.save_id) || (req.body && req.body.save_id);
    const conversationId = (req.query && req.query.conversation_id) || (req.body && req.body.conversation_id);
    if (nextActive && existing.is_active === 1) {
      syncUserToScopedSaves(db, nextActive, {
        saveId,
        conversationId,
        rebindTarget: true,
      });
    }

    res.json({
      message: '已删除',
      deleted_id: targetId,
      active_user: nextActive ? formatUserRow(nextActive) : null,
    });
  });

  // Activate a user
  router.post('/:id/activate', (req, res) => {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: '无效的用户 ID' });
    const existing = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(targetId);
    if (!existing) return res.status(404).json({ error: '用户不存在' });

    const row = db.transaction((id) => {
      db.prepare('UPDATE user_profile SET is_active = 0').run();
      db.prepare("UPDATE user_profile SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(id);
      return db.prepare('SELECT * FROM user_profile WHERE id = ?').get(id);
    })(targetId);

    if (row) {
      syncUserToScopedSaves(db, row, {
        saveId: req.body && req.body.save_id,
        conversationId: req.body && req.body.conversation_id,
        rebindTarget: true,
      });
    }
    res.json(formatUserRow(row));
  });

  // Upload avatar
  router.post('/:id/avatar', upload.single('avatar'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: '请选择图片文件' });
    const avatarPath = `/uploads/avatars/${req.file.filename}`;
    db.prepare('UPDATE user_profile SET avatar = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(avatarPath, req.params.id);
    const row = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(req.params.id);
    res.json(formatUserRow(row));
  });

  // Upload persona (in-game role-play) avatar
  router.post('/:id/persona-avatar', upload.single('avatar'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: '请选择图片文件' });
    const avatarPath = `/uploads/avatars/${req.file.filename}`;
    db.prepare('UPDATE user_profile SET persona_avatar = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(avatarPath, req.params.id);
    const row = db.prepare('SELECT * FROM user_profile WHERE id = ?').get(req.params.id);
    res.json(formatUserRow(row));
  });

  return router;
};
