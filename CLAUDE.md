# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 仓库概览

LearnEnglish：Electron 划词查词 + 间隔重复背单词桌面应用（Windows / Linux x64）。用户交流、提交信息、注释一律用中文。

## 常用命令

```bash
pnpm dev         # 开发模式（主进程热重启 + 渲染层 HMR）
pnpm typecheck   # 类型检查（node + web 两个 tsconfig）——改完代码必须先跑这个再谈"完成"
pnpm test        # 使用 Electron 的 Node 运行时，测试数据与用户词库隔离
pnpm build       # 构建
pnpm dist        # 打包：Windows 出 NSIS，Linux 出 AppImage（输出 dist/）
```

自动化回归使用 `node:test`；涉及界面和系统集成时还需在目标平台实测。

## 架构大图

四层结构（electron-vite）：

- `src/main/` — 主进程。**lookup.ts 是核心编排器**：快捷键触发 → 抓词/截图 OCR → 弹窗 → AI 流式讲解 → 落库。会话存在 `sessions` Map（lookupId → 消息/上下文/状态，上限 30 个防泄漏）
- `src/renderer/src/popup/` — 查词弹窗 UI；`main-app/` — 主窗口（生词本/复习/设置）；`overlay/` — 截图框选层
- `src/preload/` — 唯一的 IPC 桥，类型定义在 `src/shared/api.ts` 的 `Api` 接口
- `src/shared/` — channels.ts（IPC 通道名）、types.ts、api.ts、prompt-cards.ts（默认提示词要求卡）

关键链路与约定：

- **弹窗是单例 BrowserWindow**（windows.ts）：关闭/失焦只是 `hide()`，内容留在渲染层；每次查询 `LOOKUP_START` 重置渲染层 UI——"只记一个、新查询顶替旧内容"就是靠单例天然实现的，Alt+W 找回 = 重新 show
- **嵌套查询**（弹窗内双击单词）：`createNestedLookup` 建独立会话，渲染层以卡片追加不重置弹窗；带 `context`（原句）时走「句中释义」
- **提示词**（prompts.ts）：用户可编辑的要求卡（设置页，存 settings）+ 程序强制追加的 `AI_DATA` JSON 输出约定拼成 system prompt。解析靠 `extractAiData`，结构化数据经 `sanitizeStructured` 清洗后落库
- **词/句类型**判定：`isZhContent` / `isZhShort`（shared/text、prompts.ts）。词条文本被修改时必须重算类型
- **数据库**（db.ts，better-sqlite3）：entries + review（FSRS，旧卡在下次正式作答时迁移）+ entry_chats。`upsertLookup` 按文本去重并 +1 次数

## 业务语义（用户定过的规则，不要"顺手优化"掉）

- **首答/追问判定**：按"会话里是否已有 assistant 回答"，**不能按消息条数**——句中释义会多带一条 context 系统消息，按条数会把首答误判成追问（这是修过的 bug）
- **追问要换系统提示，不能只在首答提示词后面补一句话**：首答卡片提示词含"无论用户发来什么都当作要讲解的词条"+ AI_DATA + 强制小节结构，留着会让模型把追问当成重新查词、答得和上文无关。追问轮次用 `buildFollowupSystem`（README: 自由交流模式）+ 完整对话历史
- **缓存命中会话没有首答消息**：它的第一次追问要把 `session.cachedMarkdown` 作为 assistant 历史补进去，否则模型看不到已有讲解；同理这类追问不算首答，不覆盖缓存
- **生词本「追问 AI」要带最近几轮问答**：每次只发"词条+本次问题"会变成孤立问答，用户感受就是"没上下文"
- **句中释义正文不写词条缓存**：它针对特定句子，同词在另一句要重新生成；通用结构化释义照常落库
- **重新生成 = 一次真实查询**：查询次数 +1
- **熟记是用户手动标记**（entries.mastered，生词本详情可取消）：标记后退出所有复习队列与统计范围（不写排期、不动 updated_at）；与 stats 里按间隔≥21 天推算的 mastered 是两个概念，别混用
- **缓存命中不调 API**：同文本重复查询直接显示上次讲解（标"⚡ 缓存"）
- **`updated_at` 只随真实 AI 查询更新**：划重点/暂停/改文本等操作不动时间戳
- **Windows 专属能力**（user32 抓词、GDI 抓屏）不可移植：Linux 划词降级为弹窗手动输入，截图查询禁用（`process.platform !== 'win32'` 分支）

## 工作模式（与用户协作的固定流程）

1. **先弄清意图再动手**：用户常先描述现象（"是不是 bug？"）——先排查给结论，不要上来就改代码。改 UI 交互前有歧义就问一次（如"双击句中单词用什么触发新模式"）
2. **改完必须 `pnpm typecheck`**，通过后才报告完成；实测由用户做，等用户确认（"没问题"）再提交
3. **不主动 commit**：等用户明确说"提交"。提交信息格式沿用 git log：`feat:|fix:|docs:|chore:|refactor: 中文标题`，正文说明动机与关键行为（为什么 + 是什么），不写空话
4. **发版流程**（用户说"发版/发布 x.y.z"时）：
   - `npm version x.y.z --no-git-tag-version` 升 [package.json](package.json)，同步改 README 顶部版本徽章
   - 提交 `chore: bump version x.y.z`
   - `git tag -a vX.Y.Z`，**说明里写全自上个 tag 以来的所有更新**（新功能/修复/文档分类列出）
   - 默认只创建草稿。仅当用户明确要求公开发布正式版时，在附注标签末尾追加独立段落 `Release: publish`。标签首行是发布标题，空行后的正文是更新说明，最后的指令不会出现在发布页。
   - push master + push tag。CI（.github/workflows/release.yml）在双平台检查、测试、打包并上传到草稿。只有带上述指令且版本、主分支归属和五个发布文件均通过校验时，才自动发布正式版。发布后核对 GitHub Latest 和两份更新清单。
5. **文档同步**：README 有「详细使用说明」一节，改用户可感知的行为（快捷键/交互/缓存语义）要同步更新；顶部快捷键表也要加
6. **主进程能做的不进渲染层**：结构化清洗、类型判定、落库时机都在 main；preload 只透传
7. **渲染层禁止 `window.confirm/alert/prompt`**：Electron 的原生模态弹完后，同窗口的输入框会失去聚焦（表现：搜索框打不了字、只能重开窗口才恢复）。一律用 `window.api.confirm/alert`（当前窗口的 `Dialogs` 组件负责队列和焦点恢复）。
