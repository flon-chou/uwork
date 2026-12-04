# Git 工作流规约

> 提交格式机械门＝scripts/hooks/commit-msg（GUARDRAIL-01）；`make bootstrap` 启用钩子。

## 提交

- Conventional Commits：`feat/fix/docs/test/refactor/perf/build/ci/chore/revert`，作用域小写，首行 ≤100 字符——钩子按**字节**计数（中文 3 字节），中文标题实际约 30 字即触顶。
- 提交前跑 `make guardrails`＋所改子项目测试；gate 红先归因再修，禁 `--no-verify`。
- 只入本批：提交前复核并行会话写入（status/mtime 归因），hunk 手术只 stage 自己的改动；不裹挟他人暂存。
- 未经用户授权不提交、不 push；force push 到 main 禁止；破坏性命令（reset --hard／checkout 覆盖／clean）未经批准不用。

## 并行战役

- 多泳道用 Qoder 新会话＋`.worktrees/` 双隔离；所有权边界明确，越界即停。
- main 脏时走集成支，零重叠才直合 main；解冲突后逐文件重读＋精确 add。
- 跨战役阻塞交用户裁定；登记空洞先登记再实现。

## 数据库与环境的破坏性操作

- 重建库先授权：停对应进程→整目录备份＋SHA-256→移动旧目录；失败从备份完整恢复。
- dev 库双要素确认（Makefile 口径）；普通迁移拒绝破坏性 V5 类守卫迁移。