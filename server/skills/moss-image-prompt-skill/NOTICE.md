# 第三方技能来源与授权

本目录是**原样内置**的第三方 Agent Skill（未改动任何正文）：

- 名称：`moss-image-prompt-skill`（MOSS-Image 提示词编译规则）
- 版本：2.0.0
- 作者：Moeblack
- 来源：https://github.com/Moeblack/moss-image-prompt-skill
- 许可：**CC BY-NC-ND 4.0**（署名-非商业性使用-禁止演绎）
  - 中文摘要：https://creativecommons.org/licenses/by-nc-nd/4.0/deed.zh-hans
  - 法律全文：见同目录 `LICENSE`

## 使用边界

- ✅ 允许：原样复制、随本项目一起分发、在本项目里自用（含接进生图工作流跑图）。
- ❌ 不允许：商业用途（售卖、付费产品、商用外包与广告物料），以及改写 / 翻译 / 精简后
  当作新版本发布，或去掉署名与协议声明。
- 本项目的代码（MIT）与这份技能（CC BY-NC-ND 4.0）是**两套授权**：
  如要把本项目用于商业用途，请先从发布包中移除 `server/skills/moss-image-prompt-skill/`，
  或联系原作者取得书面许可。

## 实现说明

程序只读取 `SKILL.md` 正文并拼进剧情子代理的系统提示词（需用户在「图像生成」里勾选，默认关闭），
不会执行其中的任何代码，也不会修改该文件。安装/更新记录写在 `install.json`。
