/**
 * Agent 技能（Skill）管理接口。
 *
 *   GET    /api/skills            已安装技能列表（内置 + 用户）
 *   POST   /api/skills/install    { url } 从 GitHub 仓库 / 任意 SKILL.md 直链安装
 *   DELETE /api/skills/:id        卸载用户安装的技能（内置不可卸）
 *
 * 技能只是提示词文本，不执行代码；接口只做「下载 → 校验 frontmatter → 落盘」。
 */
const { Router } = require('express');
const skills = require('../utils/skills');
const proxyFetch = require('../utils/proxyFetch');

module.exports = (db) => {
  const router = Router();

  router.get('/', (req, res) => {
    try {
      res.json({
        skills: skills.listSkills(),
        dirs: {
          user: skills.userSkillsDir(),
          bundled: skills.bundledSkillsDir(),
        },
      });
    } catch (e) {
      res.status(500).json({ error: '读取技能列表失败：' + e.message });
    }
  });

  router.post('/install', async (req, res) => {
    const url = req.body && req.body.url;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: '请填写技能地址（GitHub 仓库或 SKILL.md 直链）' });
    }
    try {
      // 走用户配置的代理（与「拉取模型列表」同一份 proxy_config），解决 GitHub 直连不通
      const installed = await skills.installSkillFromUrl(url, { proxy: proxyFetch.readProxyConfig(db) });
      console.log('[Skills] 已安装技能:', installed.id, '|', installed.source || url);
      res.json({ message: '安装成功', skill: installed });
    } catch (e) {
      console.warn('[Skills] 安装失败:', url, '|', e.message);
      res.status(400).json({ error: e.message });
    }
  });

  router.delete('/:id', (req, res) => {
    try {
      const out = skills.removeSkill(req.params.id);
      console.log('[Skills] 已卸载技能:', out.removed, out.fallbackToBundled ? '(回落到内置版本)' : '');
      res.json({ message: '已卸载', ...out });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  return router;
};