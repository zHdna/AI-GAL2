/**
 * Shared Constants
 * Single source of truth for magic strings used across routes.
 */

// ── Settings row IDs ──
exports.SETTINGS_ID = 'default';

// ── 名册状态机（2026-12-06）──
// 'failed' 只是**冷却态**，不是终态：以前 chat.js 两处按 failed 直接跳过，一次 ComfyUI 抖动
// 就让角色永久没有头像。冷却时间必须唯一真源 —— chat.js（判定）与 images.js（写 failed_at、打日志）共用。
exports.AVATAR_FAILED_RETRY_MS = 15 * 60 * 1000;
// 登场 CG 的标记是乐观打上的（HTTP 200 pending 就算成功），所以「有标记」不等于「有产物」。
// 标记超过冷却时间且画廊里查不到产物 → 允许重发。
exports.DEBUT_CG_RETRY_MS = 15 * 60 * 1000;
// 但重发只在一个有限窗口内成立：画廊只保留最近 20 条，很久以前的登场 CG 迟早会被挤出去，
// 若无限制地「查不到产物就重发」，几周前的老角色会被判成「没出过登场 CG」而反复重画。
exports.DEBUT_CG_RECOVER_WINDOW_MS = 2 * 60 * 60 * 1000;
// NSFW 场景锁的解锁保险丝：nsfw_hold=1 期间若**连续这么多轮**正文任何 NSFW 信号都没有，
// 就强制解除。理由：hold 的复位依赖管家输出 nsfwEnd，而管家只根据【NSFW 流程状态】判断；
// 一旦模型偷懒不输出 nsfwEnd，hold 会永久卡住 → 场景永远是 NSFW → 每轮强制出 CG（2026-12-06 事故）。
exports.NSFW_HOLD_QUIET_LIMIT = 3;

// ── app_settings keys ──
exports.APP_KEYS = {
  GLOBAL_SYSTEM_PROMPT: 'global_system_prompt',
  MEMORY_AGENT_PROMPT: 'memory_agent_prompt',
  // 剧情子代理：负责 mood/actions/status/portrait/CG/视频等结构化字段。
  STORY_AGENT_PROVIDER_ID: 'story_agent_provider_id',
  IMAGE_ENABLED: 'image_enabled',
  MAIN_AI_PROVIDER_ID: 'main_ai_provider_id',
  STORY_AGENT_PRESET_ID: 'story_agent_preset_id',
  // Roll 点开关：默认开启。读取时用 !== 'false'（而非 === 'true'），
  // 这样数据库里没有这一行时也判定为"开启"，真正满足"默认开启"。
  ROLL_ENABLED: 'roll_enabled',
  // Roll 违规重试：AI 输出与系统判定相悖时驳回重写一次。默认开启，出问题可一键关。
  ROLL_STRICT_RETRY: 'roll_strict_retry',
  // 记录员 AI：每轮核对剧情后把名册变动（性经验 / 关系 / 简要介绍）写回磁盘。
  // 与管家/画家不同，它是**纯后台**任务，不影响正文与生图。
  // 与 ROLL_ENABLED 同款口径：读取时用 !== 'false'，库里没这行也算"开启"。
  ROSTER_KEEPER_ENABLED: 'roster_keeper_enabled',
};

// ── Image engines ──
// `image_settings.mode` accepts:
//   anima      — anima-turbo-cg, a minimal single-model local service (stable-diffusion.cpp)
//                speaking the OpenAI images API on 127.0.0.1:8100.  DEFAULT.
//   comfyui    — full ComfyUI instance + user-supplied workflow JSON (best quality)
//   openai     — any OpenAI-compatible online/offline images API
//   stability  — Stability AI format
//   novelai    — NovelAI image API (image.novelai.net, own JSON dialect + ZIP response)
//   none       — image generation disabled (profile placeholders only)
exports.IMAGE_MODES = ['anima', 'comfyui', 'openai', 'stability', 'novelai', 'none'];

// ── Image prompt formats (`image_settings.gen_mode`) ──
// 三档（2026-10-03 拆分；旧库里的 'natural' 会在首次启动时一次性迁到 'anima'，见 db/init.js）：
//   tag     — Danbooru 关键词标签（SD / Pony / Illustrious 等标签驱动底模）
//   anima   — Anima 两层结构：Hard Tags 行 + 空行 + 英文自然语言层（Anima / Z-image 等混合模型）
//   natural — 纯自然语言：整段英文散文，一个标签都不出现（Qwen-Image 2.1 等写实底模）。
//             实测：同一底模 + 同一段场景，标签串提示词出 2.5D 动漫，纯散文出照片 —— 标签串会把这类模型推进插画域。
exports.GEN_MODES = ['tag', 'anima', 'natural'];
exports.DEFAULT_GEN_MODE = 'tag';
// 主AI 与管家AI 是否输出英文散文（anima 与 natural 都要散文，差别只在下游画家AI 的收尾）
exports.isProseGenMode = (m) => m === 'anima' || m === 'natural';
// Anima 两层（Hard Tags + 散文）模式
exports.isAnimaHybridGenMode = (m) => m === 'anima';
// 纯自然语言模式（代码抽标签 → 画家AI 第二趟改写成散文）
exports.isPureNaturalGenMode = (m) => m === 'natural';

// Modes served by generateViaOpenAI() (`anima` is an OpenAI-compatible endpoint too).
exports.OPENAI_COMPATIBLE_MODES = ['anima', 'openai'];
// Modes that talk to a third-party endpoint instead of a local ComfyUI graph.
exports.EXTERNAL_IMAGE_MODES = ['anima', 'openai', 'stability', 'novelai'];

// anima-turbo-cg preset — the single source of truth for its endpoint contract.
// The service ignores the API key, but AI-GAL requires a non-empty one.
exports.ANIMA_PRESET = {
  MODE: 'anima',
  API_URL: 'http://127.0.0.1:8100/v1/images/generations',
  API_KEY: 'local',
  API_MODEL: 'sd-cpp-local',
  // Anima-Turbo is a distilled model: 1024² is its native resolution.
  IMAGE_SIZE: '1024x1024',
  // sd.cpp answers synchronously.  A GPU box finishes in ~4 s, but a CPU-only box
  // needs minutes for 1024² (512²/6 steps ≈ 73 s), so the default 120 s cloud
  // timeout would abort perfectly healthy requests.
  TIMEOUT_MS: 600000,
};

// Timeout for third-party image APIs (OpenAI / Stability / NovelAI).
exports.EXTERNAL_API_TIMEOUT_MS = 120000;

// NovelAI image API preset — single source of truth for its endpoint contract.
// The endpoint speaks its own JSON dialect ({input, model, action, parameters}) and
// answers with a binary ZIP archive holding the generated PNG — it is NOT OpenAI-
// compatible (see generateViaNovelAI).  Auth = the account's Persistent API Token
// ("Bearer pst-…", obtained from the NovelAI site: Settings → Account).  Default
// parameters stay inside the Opus free tier (≤28 steps, 1 sample, ≤1024²) so normal
// use never burns Anlas.  Response shape verified against NekoAI-API's official
// payload examples (nai3.json / nai4.5.json) and NekoAI-JS' "force zip" behaviour:
// omitting `stream` makes the V4/V4.5 API answer with a plain ZIP, same as V3.
exports.NOVELAI_PRESET = {
  MODE: 'novelai',
  API_URL: 'https://image.novelai.net/ai/generate-image',
  API_MODEL: 'nai-diffusion-4-5-full',
  IMAGE_SIZE: '1024x1024',
  TIMEOUT_MS: 120000,
  // Fixed model list (the API has no OpenAI-style /models endpoint to enumerate it).
  MODELS: ['nai-diffusion-4-5-full', 'nai-diffusion-4-5-curated', 'nai-diffusion-3', 'nai-diffusion-furry-3'],
  // Built-in fallback negative: NovelAI's standard heavy preset, minus the `nsfw` tag —
  // this app deliberately tags NSFW scenes POSITIVE, so the rating word must stay out.
  DEFAULT_NEGATIVE: 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract], bad fingers, bad hands',
};

// ComfyUI's own default port.  ComfyUI is a separate engine from anima-turbo-cg,
// so it must NOT default to 8100.
exports.DEFAULT_COMFYUI_URL = 'http://127.0.0.1:8188';

// ── File names ──
exports.EVENT_LOG_FILE = 'event_log.md';
exports.ROSTER_FILE = 'character_roster.json';
// 角色卡与世界书以文件形式投递（写文件模式：AI 先读文件再写剧情）
exports.CARD_FILE = 'character_card.md';
exports.WORLDBOOK_FILE = 'worldbook.md';
// 触发类世界书：每个条目一个独立小文件，放在存档下的 worldbook/ 目录。
// 文件名形如 wb-01-经济参考.md，由代码按条目序号 + 注释生成（不含随机数，重复写入覆盖）。
// ⚠️ 不能叫 'worldbook'：会与同名的 worldbook.md 文件冲突（EISDIR on Windows）。
exports.WORLDBOOK_DIR = 'worldbook_entries';

// ── Memory context keys ──
exports.MEMORY_KEYS = {
  EVENT_LOG: 'event_log',
  LAST_ROUND: 'last_round',
  // Round at which the table was last injected. buildApiMessages() only sends the
  // memory block while the conversation is still on that round — between injections
  // the table is dormant in event_log.md and absent from context.
  INJECTED_AT: 'injected_at_round',
};

// ── Memory table injection defaults ──
exports.DEFAULT_INJECT_INTERVAL = 20;   // N: inject the full table every N rounds
exports.DEFAULT_DROP_THRESHOLD = 60;    // M: at round M offer to drop earlier dialogue

