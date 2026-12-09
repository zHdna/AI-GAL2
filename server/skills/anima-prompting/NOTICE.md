# 第三方技能来源与授权

本目录是**原样内置**的第三方 Agent Skill（未改动正文）：

- 名称：`anima-prompting`（Anima 提示词写作与排错规则）
- 作者：Volnovik
- 来源：https://github.com/Volnovik/anima-prompting
- 许可：**MIT**（见同目录 `LICENSE`）

## 内容

- `SKILL.md`：技能本体（Anima 版本差异、四段式结构、trap tag、多人防串、安全分级、排错）
- `references/`：官方模型卡快照、提示词指南、离线常用 tag 清单
- `scripts/`：Danbooru wiki 查询与数据转换脚本（本项目**不会执行**它们，仅为完整保留技能包）

## 实现说明

程序只读取 `SKILL.md` 正文并拼进剧情子代理的系统提示词（需在「图像生成」里勾选，默认关闭，
且与 MOSS 技能**二选一**），不会执行脚本、不会修改任何文件。安装记录写在 `install.json`。
