---
name: release
description: >-
  Velo 版本发布全流程指南，涵盖发版前文档收口（RELEASE_NOTES、ROADMAP、DECISIONS、testing 快照）、
  本地全量 CI 检查、release-please 自动发版及多平台构建。当用户要求准备发版、整理发版文档或处理 release PR 时使用。
---

# Velo 版本发布流程

## 1. 发版前文档收口

在 merge release PR 之前手动完成以下收口，提交并推到 `master`（release-please 会自动纳入当前 release PR）：

1. **`docs/RELEASE_NOTES.md`**：
   - 先读文件头部「维护规范」。
   - 从 `git log` / commit message / `docs/ROADMAP.md` 提取用户可感知变更，新增 `[X.Y.Z] — YYYY-MM-DD` 章节（中文）。
   - 纯内部重构（无用户可见影响）与设计取舍不进 `RELEASE_NOTES.md`。
2. **`docs/ROADMAP.md` 与 `docs/research/`**：
   - 删掉本版本已完成（`[x]`）的条目。
   - 随版本发布一并删除已完成功能对应的 `docs/research/*.md` 调研文档。
3. **`docs/DECISIONS.md`**：
   - 先读文件头部「维护规范」（含四项入库判定条件）。
   - 仅在发版时整批追加本版本的重大架构决策 / 重大重构 ADR；已被新方案覆盖的旧 ADR 同步删除。
4. **`docs/architecture/testing.md`**：
   - 更新该文件的测试现状快照章节。

### 版本日志双轨制

| 文件 | 维护方式 | 语言 | 内容 | 用途 |
| --- | --- | --- | --- | --- |
| `CHANGELOG.md` | release-please 自动生成 | 英文（取自 commit summary） | 每条 commit 一行 + hash 链接 | GitHub Release 页面 |
| `docs/RELEASE_NOTES.md` | 手动维护 | 中文 | 用户可见变更的详细描述 | 面向用户的版本日志 |

## 2. 本地全量检查

发版前在本地运行与 CI 完全一致的全量检查：

```bash
npm run ci
```

等价于依次执行：`type-check` → `lint:deps` → `lint:console` → `lint:design-tokens` → `knip` → `eslint --quiet` → `test` → `build`。

## 3. release-please 自动化与多平台构建

1. release-please 根据 Conventional Commits 自动推算 semver（`feat` → minor / `fix` → patch / `BREAKING CHANGE` → major）。
2. push 到 `master` 后，release-please bot 自动维护一个长期存在的 release PR：
   - 自动 bump 版本号（`package.json` / `package-lock.json` / `src-tauri/Cargo.toml` / `src-tauri/tauri.conf.json`）
   - 自动生成根目录 `CHANGELOG.md`
3. 人工 review release PR → merge → release-please 自动创建 tag（`vX.Y.Z`）+ GitHub Release。
4. tag push 自动触发 `ci.yml`（CI 全量检查）与 `build.yml`（workflow 名 **Build**），CI 通过后**同时构建 Windows + macOS ARM64 + Linux x64（deb）** 并上传到该 Release。
5. 其他平台（如 `macos-x64`）或单平台验证可通过 GitHub Actions `workflow_dispatch` 手动触发：选择目标平台。
6. 手动构建**不创建 Release**，仅产出 build artifact（避免 `tauri-action` 自动创建新 Release 条目）；Release 统一由 release-please 的 tag push 路径接管。

## 相关配置文件

- `.github/workflows/release-please.yml` — push 到 `master` 触发，管理版本号 + release PR
- `.github/workflows/build.yml` — tag push 自动构建 Windows + macOS ARM64 + Linux x64 (deb) 上传到 Release；支持 `workflow_dispatch`
- `.github/workflows/ci.yml` — `workflow_dispatch` 手动触发 + tag push（`v*`）自动触发
- `release-please-config.json` — release-type / extra-files 配置
- `.release-please-manifest.json` — 版本起点
