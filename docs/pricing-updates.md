# 动态价格与 Astra 计价

## 已确认范围

补齐 `gpt-6-astra`；价格与插件代码解耦；后台同步经过验证的价格目录；支持供应商自定义费率、预览、历史规则和回滚。主界面统一使用“预估费用”，只显示金额、部分计价的 `*` 或“待计价”。来源、同步状态和规则详情放在价格管理中。

不修改原始会话，不推断供应商实际账单，不按任意相似模型猜价（仅允许最长已知全称、token 边界且唯一匹配的估算回退），不把订阅 token 换算成额外支出。自动更新不上传会话、模型使用记录或凭证。

## 架构与契约

- 纯计价引擎接受不可变目录快照；内置 JSON 提供离线初始版本。宿主统一使用同一快照，浏览器降级计算明确使用内置版本。
- 规则包含供应商、明确模型别名、账户范围、币种、费率、服务档、上下文阈值、有效期、来源、核验时间和修订版本。缺失费率为 null，与免费 0 分开。
- 用户专属规则优先于供应商目录；未知供应商只可使用明确匹配或最长已知全称唯一匹配的原厂参考估算。最长已知全称必须落在 token 边界，`-mini`、`-pro`、`-vision`、`:batch`、`:free` 等价格敏感后缀不猜价；这类回退始终标记 estimated，不能覆盖精确规则。同优先级冲突拒绝。时间区间使用左闭右开。
- 按请求时间计价后汇总；保留目录版本、规则和汇率依据。历史有效期无证据的现价回估必须标记 estimated。
- 官方公开资料：2026-09-17 核验 https://developers.openai.com/api/docs/pricing.md 与 https://developers.openai.com/api/docs/models/gpt-6-astra.md 。Astra Standard 短上下文 input/cache-read/cache-write/output 为 10/1/12.5/50 USD 每百万 token；输入 >272000 时为 20/2/25/75。Batch、Flex 为 0.5 倍，Fast/priority 为 2 倍。yi-api 实际费率未核实。
- 定时采集每 6 小时运行；可信结构化来源通过校验后更新，网页解析生成待审核候选，不自动猜测有效日期或复杂计费条件。
- 官方自动接入：每 30 分钟的签名发布任务解析 OpenAI、Anthropic、Google 官方页面。新模型的无歧义标准价先写入 `[provisional]` 标记的 estimated 规则并自动签名，界面标记“自动接入，待复核”；复核时移除该标记、改为 exact 后再走 `sign_reviewed_catalog`。已有模型调价、退役/受限模型、缺失字段、歧义别名只生成候选，不自动改写。Meta 的 Llama 多为开放权重，价格由托管商决定，不冒充 Meta 官方价；OpenRouter 仅作为第三方参考。目录签名验证、容量和超时限制、版本检查及原子落盘；失败保留上一份有效版本并在设置显示错误。
- 宿主启动后 15–25 秒做首次检查，此后每分钟询问一次：成功后每小时一次，连续失败按 5/15/30 分钟退避，未知模型保留 15 分钟冷却；单次检查对瞬时失败重试（自动 4 次、手动 2 次），签名/版本/容量、408/429 之外的 4xx 等确定性错误不重试。重试在主地址（raw GitHub）和镜像（jsDelivr `@main`）之间交替，每次检查都从主地址开始；镜像只是传输通道，同样要过固定公钥签名和全部校验。jsDelivr 会把分支缓存数小时，镜像返回较旧的已签名版本时视为“暂无更新”而不是版本倒退，也不刷新上次成功同步时间；主地址返回旧版本仍按倒退拒绝。本次检查由镜像应答时，状态里的 `checkSource` 为 `mirror`，设置抽屉的“上次检查”后标注“经镜像”。可手动刷新、关闭自动更新、回滚。插件自动更新只下载价格数据，不执行远端代码。
- 自定义规则原子保存，乐观并发检查，保存前预览影响范围；自动更新不覆盖自定义规则。价格变化重算派生费用，不改 token。

## 分阶段交付

1. Astra 与服务档位、简洁费用展示、针对性测试，commit/push。
2. 数据目录、纯引擎快照、历史时间、宿主同步、签名缓存与 RPC，commit/push。
3. 价格管理、覆盖预览、采集工作流、更新说明及浏览器验证，commit/push。
4. 完整测试（含 UTC）、五版本 Harness 契约、浏览器、npm 包检查；发布 minor 版本并升级真实 3080 实例，核对 9.16/9.17。

## 风险与验收

验证 272K 边界、所有服务档、缓存不重复计费、缺失与零费率、跨供应商、有效期交界、目录冲突、断网/损坏/过期/回滚、并发保存、部分计价、CSV 与 UI 一致。旧 RPC 保持兼容；新字段可选，宿主与浏览器版本不一致时明确降级。更新失败不得影响用量采集。生产更新前确认无活跃请求，保留 profile 备份；不修改凭证。

## 实施进度

- 阶段 1：Astra、档位、简洁展示已完成，219 项测试通过，提交 37f65a9 已推送。
- 阶段 2：独立 JSON、不可变引擎、请求时间计价、签名目录、本地缓存、手动刷新/预览/保存/回滚 RPC 已实现；226 项测试通过。私钥只保存在受限临时文件及仓库 Actions Secret，仓库仅含公钥。价格管理与采集工作流在阶段 3 接入。


## 维护流程

- `.github/workflows/pricing.yml` 每 6 小时执行，或在 Actions 的 Update prices 手动运行。私钥通过仓库 Secret `PRICING_SIGNING_KEY` 注入，客户端只含固定公钥。
- `node scripts/collect-pricing.mjs` 只生成 `artifacts/pricing/report.json`，不写有效目录。结构化数据范围是 OpenRouter 简单文本模型；官方 OpenAI 网页变化只生成候选，避免漏读上下文、缓存或服务档条件。失败时不会签发任何新目录。
- 复核候选的准确模型 ID、来源、币种、缓存、长上下文、服务档与有效期后，编辑 `data/pricing/catalog.json` 并递增 version。已生效规则保留旧区间，新规则从核验到的时间开始；无历史证据时以 observedFrom 标记早期估算。汇率也是带日期、来源的审核快照，不用实时汇率改写历史结果。
- 在审核分支提交已复核、已递增 version 的目录，再从 Actions 的 Update prices 选择该分支并勾选 `sign_reviewed_catalog`。工作流会在所选分支签名、测试、构建并提交；等 CI 全绿后合并到 main，通过 raw GitHub 分发。未签名的审核分支会被一致性检查拒绝，签名补齐后才能合并。定时采集仍在默认分支执行。候选报告在 Actions artifact，失败会以失败运行呈现。
- `npm run verify:pricing` 校验目录结构、公钥签名及 catalog.json 与签名 payload 的内容一致性；`npm run verify:pricing -- --base-ref HEAD^` 同时校验相对基线的版本。规则、汇率或元数据变化都必须增大 version；版本倒退、同版本改内容、缺失基线历史、错误签名均拒绝。JSON 空白和对象键顺序不影响此项内容比较。
- CI 使用 PR base 或 push before 作为版本基线；采集工作流在写入后与 HEAD 比较；手动签名在写入前与上一份有效签名比较。npm 发布流程与 prepublishOnly 也校验签名和内容，避免打包未签名目录。私钥只用于现有维护工作流，本地验证不需要私钥。
- 机器人提交不会自动触发 push CI，因此价格工作流提交后会显式派发 CI（需要工作流的 `actions: write` 权限），包含浏览器及八版本 Harness 契约；也可在 CI 的 Run workflow 中对审核分支重跑。
- 客户端拒绝错误签名、超限响应、未知 schema、冲突别名、负数费率、未来版本与回退版本。恢复旧版本仅能选择验证过的本地历史快照，后台下载不能覆盖 pin。设置 revision、目录 fingerprint 与跨进程锁防止预览后被其他窗口覆盖；旧设置按修订保留最近 10 份。本地目录快照保留最近 20 个版本，当前生效和已固定的版本始终保留；清理在同一把锁内进行，删除失败不影响更新和保存。
- 公钥轮换需要发布插件版本；私钥丢失时先停止签发并安全轮换。日常价格变更不需要 npm 发布。

阶段 3 验证：334 项测试在默认时区及 UTC 通过；Chrome 的 1440/390/320 px 四页签、价格设置预览/保存/编辑、断网保留价格、部分计价点击说明均通过，共 33 张截图，无浏览器错误。公开源 dry-run 成功（247 条结构化候选可更新、32 项待复核），未直接启用网页候选。

阶段 4 发布准备：235 项测试（默认时区/UTC）、五版本契约、完整 Web 的价格 RPC 和浏览器验证通过；目录工作流成功发布 2026091702（286 条规则）。npm 包与 3080 实例交付记录见 [0.4.0 发布说明](release-0.4.0.md)。

## 复核记录

### 2026-12-23 目录 2026101901：V4.1 Flash 价格的生效时刻

- DeepSeek 2026-09-10 公告（[中文](https://api-docs.deepseek.com/zh-cn/news/news260910)、[英文](https://api-docs.deepseek.com/news/news260910)）写明新价格自北京时间 2026-09-10 12:00（04:00 UTC）生效，`deepseek-v4-flash` 与 `deepseek-v4-flash-vision-exp` 同时改由 V4.1 Flash 提供服务。2026-09-25 首次录入时只查了更新日志，那里没有时刻，所以旧价一直算到核验时间 `2026-09-25T09:45:27Z`，这段时间的 `deepseek-v4-flash` 用量被多算。
- 用互联网档案馆的价格页快照核对：09-08 仍是旧价（谷/峰 1.5/3 元，缓存命中 0.05/0.10，输出 4.5/9）；09-10 08:40 UTC 已是新价（1/2、0.02/0.04、4/8），并注明旧模型名「按 Flash 价格计费」。此后到 09-25 的快照价格都没变。
- 「不含中国法定节假日」的措辞出现在 09-17 23:31 与 09-19 10:10 UTC 之间；09-10 到 09-19 没有落在工作日的假日，沿用现有日历不影响结果。
- 改动：旧 `deepseek-v4-flash` 规则的 `effectiveTo`、新规则的 `effectiveFrom`/`observedFrom`、`deepseek-flash` 的 `observedFrom` 都改为 `2026-09-10T04:00:00Z`。费率和规则 ID 不变。`deepseek-flash` 的金额不变，09-10 起由估算变为精确；`deepseek-v4-flash-vision-exp` 从 09-10 起可以计价。
- 这是对已生效区间的追溯修正，依据是官方写明的生效时刻；没有这类依据时仍不追溯。
- 未改：`deepseek-v4-pro` 的费率在这段时间没有变化。它的旧规则没有节假日日历，中秋节 2026-09-25 的 09:00–12:00 和 14:00–17:45 仍按峰时计价。`deepseek-v4-flash-vision-exp` 在 08-21 至 09-10 的用量仍为待计价。

### 2026-12-19 目录 2026101883：采集恢复后的候选复核

- 采集器修正（`4a23ccf`、`bcd9fec`，目录版本不变）：
  - 12-15 起 Gemini 价格页改为 Markdown：标题锚点是 `{#gemini-…}`，每张 HTML 表格前有一行 Standard / Batch / Flex / Priority，分档单元格里的 `<=`、`>` 不转义。旧解析找不到标题而失败，按发布条件挡住了所有来源的自动更新。现在三种格式都能读，只取 Standard 表，只去掉真正的 HTML 标签。
  - OpenAI 价格页在 Standard 与 Batch 之间新增了 Fast（2 倍）和 Ultrafast（3 倍）两张表。按「读到 Batch 为止」会把这两张表也当作 Standard，24 个没变价的模型因此进了「价格变化」候选。现在 Standard 区到下一个标题为止。
  - 修复后手动运行一次 Update prices，自动发布了 `2026101882`（39 项，含临时规则 `gemini-helium`），剩 20 个候选。
- OpenAI：gpt-6.3-astra 的模型页写明 272K 阈值，价格与 6.2 Astra 相同（8/0.4/10/40，长档 16/0.8/20/60）。录入为 exact，倍率 standard 1 / priority 2 / batch 0.5；没有 Flex，不支持 Ultrafast。`observedFrom` 取首次出现在采集报告中的时间 `2026-12-12T03:56:27Z`。
- Google：gemini-helium 各档与 Gemini 4 Hydrogen 相同，Batch/Flex 0.5、Priority 1.8，输入、输出、缓存三项比例一致，改为 exact。
- DeepSeek：官方页 hash 在 12-13 到 12-14 之间变化（`6ec757f2…` → `4c6c61c8…`）。逐项核对，Flash 峰/谷 2/1 元（缓存命中 0.04/0.02、输出 8/4），Pro 9/4.5 元（0.30/0.15、27/13.5），峰时规则和模型名单都没变。变化来自 `deepseek-flash` 升级为 DeepSeek-V4.1-Flash-1214、并发上限和语音限时折扣，都不按 token 计价。只更新 `deepseek-observation.json` 基线，费率不变。
- OpenRouter：18 个大幅变动候选逐个查询 `/models/{id}/endpoints`。11 个的新报价与某个状态正常（status 0）的端点完全一致，按观测规则写入。其中 `deepseek/deepseek-v4-flash-0731:batch` 和 `openai/gpt-oss-120b:batch` 现在有了直接对应的 DeepInfra 端点，不再暂缓。暂缓 7 个：4 个 `~` 路由别名；`deepseek/deepseek-v3.2`（唯一对得上的端点 status -2）；`openai/gpt-4o:batch` 与 `openai/gpt-4o-mini:batch`（没有端点）。
- 未建模：Gemini 4 自 2027-01-12 起缓存写入按服务档输入价的 1.25 倍计费（Batch 除外，可按请求关闭）。现有的统一倍率表达不了 Batch 例外，也要先确认 DSH 是否上报 Gemini 的缓存写入量，单独处理。
- 目录 `2026101882 → 2026101883`（1266 条），经 `sign_reviewed_catalog` 签名。dry-run 只剩上面 7 个暂缓候选。`tests/pricing.test.js` 新增本轮的回归用例。

### 2026-12-10 目录 2026101874：积压候选与临时规则复核

采集修复后，自动发布了 `2026101873`（101 项）。这一轮把剩余的 46 个候选和 21 条 `[provisional]` 规则逐项对照官方页面处理完，dry-run 后只剩 7 个按惯例暂缓的 OpenRouter 候选。

- Anthropic（官方价格页的模型表、Batch 表、Fast mode 表）：10 条临时规则改为 exact，并加上 `cacheWriteDurationUnknown` 和点号别名。Batch 一律 0.5；Fast mode 只有 Fable 5.2 / Mythos 5.2 / Opus 5.5 / Opus 5 支持（2 倍），沿用 Opus 5.5 的做法映射为 priority。**Haiku 5.5 改为分档计价**：提示长度超过 100,000 token（含缓存读写）时整次请求按 0.50/0.625/0.05/2.50 计费。原临时规则只有首档 0.10/0.50，长提示会被少算 5 倍。新增 Mythos 5.2/5.1/5（limited availability，价格与对应 Fable 相同），以及已退役的 Opus 4.1、Opus 4、Sonnet 4，用于计算历史用量；带日期的 ID（如 `claude-opus-4-1-20250805`）由日期索引匹配。
- Google（AI Studio 页面各档价格）：Gemini 3.8 Flash 与 3.6 Flash 自 2027-01-01 起调为 1.50/0.15/7.50。旧规则在 `2027-01-01T00:00:00Z` 结束，新规则从同一时刻生效，边界按 UTC 处理，取代原来 `23:59:59.999Z` 留下的 1 ms 空档。3.7 Flash 已不在页面上，到期后不续。Gemini 4 Carbon/Neon/Hydrogen、3.6 Flash、3.1 Flash-Lite 改为 exact，倍率为 Batch/Flex 0.5、Priority 1.8（输入、输出、缓存三项比例一致）。3-flash-preview 与 2.5-flash-lite 的 Batch/Flex 缓存价与 Standard 相同，只写 priority 1.8；3.5-flash-lite 的缓存价不随其他价格同比变化，不写倍率。音频输入单价不单独建模。Omni 系列的视频输出另有单价，也没有缓存价，继续保留临时规则。
- OpenAI：gpt-6.2-astra（8/0.4/10/40，长档 16/0.8/20/60）与 gpt-6.2-sol（2/0.1/2.5/10，长档 4/0.2/5/15）按模型页写明的 272K 阈值录入为 exact，倍率为 standard 1 / priority 2 / batch 0.5。没有 Flex 档；Ultrafast（2027-02-28 前 3 倍，之后 6 倍）、12h 缓存写入和区域 +10% 不建模。`observedFrom` 取首次出现在采集报告中的时间（2026-11-17 21:58 UTC）。gpt-5.6-sol 涨到 5/0.5/6.25/30（长档 10/1/12.5/45），官方没写生效日期。历史报告显示，涨价最早出现在 2026-12-01 03:19 到 21:39 UTC 之间，按惯例不追溯，取首次观测时间 `2026-12-01T21:39:58Z` 切换。
- OpenRouter：35 个大幅变动候选逐个查询 `/models/{id}/endpoints`，28 个的新报价与某个在线 Provider 端点完全一致，按观测规则写入。暂缓 7 个：5 个 `~` 路由别名（没有端点接口），以及 `deepseek/deepseek-v4-flash-0731:batch`、`openai/gpt-oss-120b:batch`（没有直接对应的端点）。
- 目录 `2026101873 → 2026101874`（1165 条），经 `sign_reviewed_catalog` 签名。`tests/pricing.test.js` 新增本轮的回归用例；原来的到期测试改用 3.7 Flash（3.8 Flash 现在有后续规则）。

### 2026-12-10 采集器修正：Gemini 价格页迁移

目录版本不变（`2026101872`）：

- 11 月起 `ai.google.dev/gemini-api/docs/pricing` 跨域跳到 `aistudio.google.com`，`get()` 按设计拒绝（`source-redirect`）。发布条件要求 `failures` 为空，所以这一处失败挡住了全部自动发布，此后每轮都积压 OpenRouter 漂移和新模型（12-10 的报告有 97 项变更）。
- 采集地址改为 `https://aistudio.google.com/docs/pricing?hl=en`。新地址直接返回 Markdoc 源码：标题带 `{% id="gemini-…" %}`，价格在 `{% tab title="Standard" %}` 下的 `{% table %}` 中，行用 `---` 分隔，单元格以 `* ` 开头，续行接在上一格。解析器两种格式都支持，旧 HTML 测试保留。
- 单元格里的“自某日起”价格（`$1.50 starting January 1, 2027.`）现在会被识别，按 UTC 零点生成「Review scheduled official price change」候选；生效日对应的目录规则费率一致后，候选自动消失。按小时计的存储价不算 token 费率，不参与识别。新模型如果有分档价格（`prompts <= 200k`）或已公布调价，只进候选，不再按首档价自动发布。
- Anthropic 表里退役说明带嵌套括号（`(retired, except on Claude Models on Google Cloud (Google managed) and Bedrock)`），旧解析把 Opus 4.1 识别成 `claude-opus-4-1-and-bedrock`，现在去掉整段括号。
- 用 2026-12-10 的线上页面 dry-run：`failures: []`，101 项变更，46 个候选。自动接入 Fable 5.2、Gemini 4 Carbon/Neon/Hydrogen、Gemini Omni 1.2 Flash；Gemini 3.8 Flash 与 3.6 Flash 自 2027-01-01 起调为 1.50/0.15/7.50，已进入候选，等下一轮复核处理。

### 2026-12-10 目录 2026101872：DeepSeek 2027 节假日与官方页基线

- DeepSeek 官方价格页自 11 月起 hash 变化（`65bcf660…` → `6ec757f2…`），采集每轮都生成「Review changed official DeepSeek rates…」候选并让工作流失败。2026-12-10 逐项核对：Flash 峰/谷 2/1 元（缓存命中 0.04/0.02、输出 8/4），Pro 9/4.5 元（0.30/0.15、27/13.5），峰时规则与模型名单均未变。变化来自模型版本（`deepseek-flash` 改由 DeepSeek-V4.1-Flash-1017 提供，旧名 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 仍按 Flash 计费，目录已有这两个别名）、服务端联网搜索自 2026-11-18 12:00 起不再按次计费，以及搜索/抓取、文件解析、语音的按次价格；这些不按 token 计价，不进入目录。`deepseek-observation.json` 更新为新基线，费率不变。
- 三条 DeepSeek 分时规则的节假日日历只覆盖到 2026-12-31，2027 年起工作日峰时都会标成日历估算，落在工作日的元旦、春节等假日会按峰时计价。按《国务院办公厅关于2027年部分节假日安排的通知》（国办发明电〔2026〕10号，2026-11-05）补齐 29 个放假日：元旦 1/1–1/3、春节 2/5–2/13、清明 4/3–4/5、劳动节 5/1–5/5、端午 6/9、中秋 9/15、国庆 10/1–10/7。调休上班日（1/31、2/14、5/8、9/26、10/9）都在周末，按 DeepSeek「周末全天为空闲时段」仍为谷时，不需要列出。日历延至 2027-12-31，`sourceUrl` 改为 2027 年通知（2026 年日期沿用 2025-11 的通知），活跃规则的 `retrievedAt` 更新为 2026-12-10。目录 `2026101871 → 2026101872`，经 `sign_reviewed_catalog` 签名。

### 2026-10-28 目录 2026101851 与刷新韧性（0.5.2）

- 新增 `gpt-6.1-terra`（exact）：官方价格页 Standard 短上下文 input/cache-read/cache-write(30m)/output 为 1/0.05/1.25/5 USD 每百万 token，长上下文 2/0.1/2.5/7.5；模型页写明「>272K 输入按 2 倍输入与缓存费率、1.5 倍输出计费」。该行此前每轮都进「待审核阈值」候选，因为 11 列表格不再标注 `(<272K context length)`；模型页给出阈值后转为 exact 规则，服务档倍率按 sol 取 standard 1 / priority 2 / batch 0.5 / flex 0.5，12h 缓存写入与区域加价不建模。目录 `2026101850 → 2026101851`（979 条），经 `sign_reviewed_catalog` 签名。
- 刷新流程（0.5.2）：首次检查延后 15–25 秒；单次检查对瞬时失败重试（自动 4 次：3/10/30 秒带 ±20% 抖动，手动 2 次：2 秒），单次超时 12 → 20 秒；签名不符、版本回退/冲突、容量超限、未来版本与 408/429 之外的 4xx 不重试。失败后 `nextCheckAt` 按 5/15/30 分钟推进（成功复位 1 小时），一分钟节拍负责触发。
- 诊断：`pricing` 结果新增 `errorDetail`/`errorAt`/`attempts`/`consecutiveFailures`/`nextCheckAt` 五个可选字段，抽屉显示错误码、底层原因、尝试次数与下次重试时间。
- 复盘：2026-10-28 一次桌面端启动后首检失败显示 `pricing-update-failed`，但目录已在 05:02 成功写入 `2026101851`，失败来自启动瞬间的连接抖动；此前的通用错误码无法区分 DNS、超时与解析失败，故本次把底层原因保留下来。

2026-09-28，目录 2026092504（390 条规则），签名后发布：

- OpenAI：按官方价格页 Standard 表新增 31 个模型（含解析器此前漏掉的 `gpt-5.5`、`gpt-5.5-pro`、`gpt-5.4-pro`）。Batch/Flex/Fast 只在所有价格字段同一比例时写入倍率，其余服务档保持待计价。官方页未列缓存写入价时沿用 `cacheWritePriceUnknown`（按输入价估算）。
- `gpt-5.4` 长上下文输出由 30 改为官方 22.5，`gpt-5.4-mini` 去掉官方未列的长上下文档，均从 2026-09-28 起生效，此前区间保留。旧值早于本流程录入（`b32b0ab`，2026-08-27，无来源说明），未找到当时的官方依据；经确认不追溯修正，2026-09-28 之前的用量仍按旧值计。
- `gpt-5.6-*` 补上官方服务档倍率；`gpt-6-sol`/`gpt-6-luna` 的 272K 阈值按模型页说明。
- OpenRouter 列表价是其代表 Provider 的价格，不是最低价；"大幅变化"多为代表 Provider 更换。写入 10 条新价格与某个在线 Provider 端点完全一致的候选。暂缓 3 条：两个 `~deepseek/*-latest` 路由别名（无端点接口）和 `openai/gpt-oss-120b:batch`（无直接对应端点），保留原规则。
- 收集器同时修正：识别 `(<NNNK context length)` 标注，并按 `cacheWritePriceUnknown` 约定比较，复核后 dry-run 不再有 OpenAI 候选。

### 2026-10-21 解析器修正

目录版本不变（仍为 `2026101817`，876 条规则）：

- OpenAI 官方价格页的 Standard 区改成两张表：主流模型 11 列（输出列移到第二列，缓存写入拆成 30m 和 12h），旧模型 4 列。原来的 9 列位置映射会跳过每一行，10-20 起连续四轮采集在 `OpenAI pricing table incomplete` 处按设计停住，目录不再前进。
- 解析器改为按表头名称映射列，不再依赖列顺序；11 列表取 30m 写入作为 `cacheWrite`，12h 写入不建模。用 2026-10-21 的官方页面 dry-run：36 行全部解析（11 行带长上下文），OpenAI 侧没有候选。
- 新增两条回归测试：重排列顺序后价格仍落在正确字段；缺少可识别表头时失败关闭。
