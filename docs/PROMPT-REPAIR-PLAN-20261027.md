# AI-GAL 提示词与执行链路修复方案（2026-10-27）

> 状态：已完成（2026-10-27）。核心代码修复、回归验证与零运行时残留审计均通过；未提交、未推送、未构建安装包。

## 复核后的优先级

### P0：会发送错误内容、丢失功能或产生不可满足指令
1. 主 system prompt 的模板字符串误包 MVU JavaScript，真正 MVU 注入不执行。
2. Roll 关闭、首轮跳判、非流式无 judgement 时仍要求等待 D100；管家也需同状态。
3. 历史后置指令冷却查不存在的持久标记，每轮重复注入。
4. 管家 fixedText 的“原文子集”与补标题/摘要冲突；首轮缺开场白输入。
5. 纯自然语言失败回退发送 Hard Tags；纯视频不运行画家。
6. 普通叙述、列表、引用、标题被并入说话者，可能吞文本或产生伪角色。

### P1：不同分支/模块契约不一致
1. 记忆裁剪 off-by-one、记忆表标题只记录注入时点而非实际内容范围。
2. 主 AI Tag 模式两套 CG 字段；卡坊 mood 与主对话六值不一致。
3. 年龄 18_years_old 与旧 teen/adult/mature 映射不一致。
4. 视频运动/运镜指令与复用静图、video→cg 映射冲突。
5. Anima 重画重新引入 (1boy:1.3)；空镜只清 Hard Tags、不清 caption 人物。
6. TTS 全局 instruction 在不同引擎的消费语义不同，试听与正式合成不一致。

### P2：无消费配置、重复契约与可维护性
1. global_system_prompt 仅读写不注入；记忆 prompt_template 与 provider 不调用模型。
2. ST role/position/depth 等被保存却不按 ST 语义消费，需明确“内容预设”而非伪装完整兼容。
3. roster_instruction.txt / ROSTER_INSTRUCTION 死代码（删除变量，文件单独评估）。
4. 字段枚举/JSON 示例保留，但由共享契约生成；内部实现注释不得进入 prompt。

## 实施批次与验收

### 批次 A：主提示词与状态
- 将 MVU 条件块移出字符串，按 getCharUIHints 与 detectMvuCard 兼容规则真正执行。
- 用同一“本轮是否注入判定”的上下文控制主 AI 和管家 actions 文案；非流式也走一致判定准备。
- 后置指令采用持久注入台账，不改变动态 user 消息的 Qwen 兼容设计。
- 记忆 trimBefore 统一为“第 before 轮起保留，before 之前移出”；表格描述按实际行范围生成。
- 管家 fixedText 改成“保留原文剧情，只允许契约所需结构补齐，不得新增无关剧情”；首轮开场白作为明确参考输入。
- 验收：真实 prompt 中无 JavaScript；各 roll/transport 组合不等待不存在的判定；冷却命中；边界说明与输入一致。

### 批次 B：共享契约与卡坊
- 新建零依赖共享 schema：MOODS、normalizeMood、normalizeAgeTag 等，保持旧阈值兼容。
- 卡坊使用主对话六值 mood；age 两种写法均映射到下游旧字段。
- 主 AI Tag 模式 CG 保留 character + scene 的高层输入，管家负责展开完整字段；或统一为一套完整字段，不再两套并存。
- 验收：六值归一；18_years_old、18、teen/adult/mature 兼容；卡坊既有回环测试通过。

### 批次 C：生图、视频、空镜
- 纯自然语言失败只可退回自然语言，不可退回 Hard Tags；纯视频可运行画家并接收 videoPrompt。
- 视频复用 CG 时，组合静图身份/场景与视频运动描述，而非丢弃 videoPrompt；纯第二趟 video 不映射成 cg。
- Anima hybrid 重画跳过权重语法；空镜 caption 做保守的人物内容清理，不能靠补一句 no one 掩盖冲突。
- 验收：所有失败分支不产生标签；纯视频进入画家；重画不改 hybrid 结构；矛盾空镜被拒/清理，不含人物。

### 批次 D：TTS 与无消费配置
- 统一 instruction 为“全局音色/风格说明”并与逐段 emotion 组合，在支持的 ComfyUI 正式与试听路径一致消费。
- 对不支持自由文本指令的引擎在界面标明不支持，不静默承诺；Volink 保留情绪音色特例。
- global_system_prompt 接入主 system prompt（保持老默认模板的兼容：只在新写入非空值时生效；避免重新激活旧无用模板）。
- 记忆设置界面明确当前仅管理注入/裁剪，不再把 prompt_template/provider 宣称为活跃副 AI；保留旧字段供将来恢复。
- 验收：支持引擎的正式/试听描述一致；不支持引擎有明确说明；全局提示词真进入主消息。

### 批次 E：解析器
- 服务端 chat.js 与 aigalFormat.js 使用同一对白切分实现，不再各自漂移。
- 名字只能从合法行首/叙述断点开始；引用、列表、标题、分隔线保持原文；保留全名与 TTS 括号。
- 兼容 golden 旧输入，新增直接调用边界测试，不能只依赖 golden 对拍。

### 批次 F：总验收
- node --check；aigal-format-golden；MVU/core/prompt/gate；Card Studio；cg_test 可运行套件；新增直接回归。
- 所有真实服务测试必须 AI_GAL_DATA_DIR 指向 _tmp；仅按 Start-Process 记录 PID 停止，绝不按进程名杀。
- 最终审阅完整 diff，运行 aigal-clean-audit.js，确认 GALCG.json / portrait_x.json 仍 0 B、无数据库/密钥/存档残留。
- 不提交、不推送、不构建安装包，除非主人另行明确要求。

## 回滚原则

按文件与批次回滚，禁止用整仓 checkout 覆盖其它未提交工作。chat.js 采用小块精确编辑；共享新模块可独立移除；所有测试失败必须区分产品缺陷与夹具问题，不得通过放宽断言来“修绿”。

## 实施结果（2026-10-27）

### 已完成并通过

- A. 主提示词 / MVU / Roll / 后置指令 / 记忆边界 / 管家 fixedText 与首轮开场白。
- B. 共享 mood / 年龄契约；卡坊开场白使用主对话六值；主 AI Tag 模式 CG 统一为 character + participant/camera/pose/... 完整字段。
- C. 纯自然语言失败不回退 Hard Tags；纯视频进入画家；视频复用 CG 时叠加 videoPrompt；纯视频第二趟不映射为 cg；Anima hybrid 重画跳过 1boy 权重；空镜 caption 做结构清理。
- D. global_system_prompt 真正注入；记忆副 AI /trigger 真正调用供应商、写 event_log.md 与 memory_context；移除无存在的旧编辑器死函数和默认旧提示词；TTS ComfyUI 全局说明与逐段情绪统一组合，不支持自由指令的引擎在界面明确禁用。
- E. chat.js / aigalFormat.js 共用 server/utils/dialogueParser.js；删除 chat.js 的重复实现；回归覆盖正常对白、TTS 括号、列表/引用/标题、破损标题与旧 golden。

### 验证结果

- 7 个改动/新增 JS 模块 node --check 全部通过。
- dialogue-parser-direct-v2.js：57/57。
- aigal-format-golden.js：736/736。
- prompt-state 构造/上下文/接线/MVU：13/13、7/7、13/13、3/3。
- prompt-repair-shared-test.js：29/29。
- prompt-repair-tts-test.js：8/8。
- memory-agent-e2e.js（隔离实例 + 假供应商）：12/12。
- card-studio-e2e.js：46/46。
- 图像定向：19/19（图像分支文件在收尾清理时已被移除，结果保留在任务记录）。

### 残留清理结果（已解决）

- 2026-10-27 完全权限复核后，确认锁来自本轮自启的 `D:\DSH\AI-GAL\runtime\node.exe`（PID 45408），按受控 PID 结束，未按进程名强杀。
- 已删除 `server/db` 的 data.db、data.db-wal、data.db-shm、.crypto_secret，以及空目录 data/tts-cache、data/generated_images、data/thumbs、public/uploads 和死文件 server/roster_instruction.txt。
- 清理前已备份到 `D:\DSH\_backup-aigal-runtime-seed-20261027-final`，并记录四个文件的 SHA-256。
- `aigal-clean-audit.js` 最终输出：**AI-GAL 干净（运行时残留 0 项）**。
- GALCG.json / portrait_x.json / Vedio.json 均为 0 B；未提交、未推送、未构建安装包。

## 追加：TTS 情绪注入改为可开关（2026-10-27）

- 新增独立提示词变量 TTS_EMOTION_INSTRUCTION_MAIN 与 TTS_EMOTION_INSTRUCTION_BUTLER，包含括号格式、词表、为什么需要情绪、管家校验补全等全部说明。
- 主 AI 的 story 段与管家检查清单第 2 项只保留占位符 __TTS_EMOTION_MAIN__ 与 __TTS_EMOTION_BUTLER__。
- 读取 tts_api_settings.tts_enabled：开启时插入完整变量；关闭时整块替换为空，不再提出情绪要求、不产生相关说明 token。
- TTS 总开关随前端设置同步写入 tts_api_settings.tts_enabled；旧库缺该键时默认关闭。
- 验证：tts-emotion-toggle-test 11/11、tts-emotion-behavior-test 7/7（开/关两态直接对比提示词文本），其余既有回归全部通过。
