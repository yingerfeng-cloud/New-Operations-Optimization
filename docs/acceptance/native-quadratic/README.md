# OptiForge 原生二次目标验收

分支为 `codex/native-qp-miqp`，基线为 `9922704f24925d637eef0f82eadcf0fd6555a9c0`。两期都从空白通用模型开始，在 Chromium 录入业务变量、约束和目标，运行后端公式编译、保存草稿、试算和发布。随后从求解任务页面新建正式任务，打开“优化结果”。每一步都连接本地实际 FastAPI 和求解器。

| 阶段 | 可单独检出的提交 | 页面试算 | 页面正式任务 | 求解结果 |
|---|---|---|---|---|
| 一期 QP | `a4c0fb6f60cdf18a54688f6ffeeeed6e728491b8` | `OPT-A299150BBD` | `OPT-F50CCEEA4A` | HiGHS 1.15.1，optimal |
| 二期 MIQP | `5f49ed20071adfefaa532b38fd24fedaf14273fb` | `OPT-420891746C` | `OPT-63947BB30D` | SCIP 10.0.2，feasible，gaplimit |

## 一期 · 连续凸 QP

公式编译器保留平方、交叉项、线性项和常数。服务端根据绑定参数后的 Pyomo 模型核对变量域、线性约束和曲率。连续凸最小化和凹最大化使用 `pyomo.highs`。LP 和 MILP 仍使用 `appsi_highs`，两种入口共用锁和调度器重置。[实现与依赖说明](../../solver-capabilities.md)

| 实测 | 输入与结果 |
|---|---|
| 页面试算和正式运行 | 两个连续变量取值范围均为 [0,4]。最小化 `(x+y−4)²+(y−1)²`，受 `x+y≤4` 约束。页面中 x 为出力、y 为备用。两次均得 x≈3、y≈1，原目标为 3.2499992543946436×10⁻¹⁴，最大约束残差为 0。 |
| 约束改变最优点 | `min (x−1.3)²+7` 加 `x≤1`，任务 `OPT-27F8914258` 得 x=1、原目标 7.09。 |
| 最大化与常数 | `max 7−(x−1.3)²` 加相同约束，任务 `OPT-85F89D5DC8` 得 x=1、原目标 6.91。 |
| 曲率与不可行 | 最小化和最大化分别把二次系数的符号反转，均返回 `QUADRATIC_MODEL_INVALID`。把上限改为 −1 与非负下界冲突，得到 `INFEASIBLE`。 |
| 选项和后端 | 显式选 `appsi_highs` 返回 `SOLVER_UNSUPPORTED_PROBLEM_TYPE`，传入 `max_iter` 返回 `SOLVER_OPTION_INCOMPATIBLE`。一期向真实 API 提交整数二次试算，也返回明确拒绝。 |

[建模](qp/01-model.png) · [试算](qp/02-trial.png) · [已发布模型](qp/03-published.png) · [正式结果](qp/04-result.png)

[页面回执与发布内容哈希](qp/ui.json) · [原式与逐约束回算](qp/result-evidence.json) · [正反 API 回执](qp/api.json) · [一期 MIQP 拒绝记录](qp/miqp-reserved.json)

## 二期 · 凸 MIQP

SCIP 保留普通整数、0/1 和连续变量。求解器侧仅引入一个连续辅助变量，在最小化时使用上图约束，在最大化时使用下图约束。业务输出按原目标重新计算，记录原变量、原约束、整数偏差、界、原生 gap、终止原因及耗时。

| 实测 | 输入与结果 |
|---|---|
| 页面默认 gap 目标 0.001 | `min (p−1.3)²+0.05u`，`0≤p≤3`，`p≤1+u`，u 为二进制。试算和正式运行都得到 u=1、p≈1.3、原目标 0.05，约束和整数性残差均为 0。令 u=0 时 p 的最优值为 1，对应 0.09。 |
| 正式任务的最优性 | SCIP 返回 `gaplimit`，最优界为 0.04999998211860657，原生相对 gap 为 3.4056977025209924×10⁻⁷，即约 0.00003406%。结果页显示“有可行解，未证明最优”。 |
| 混合最小化和最大化 | 将 gap 目标设为 0，真实 API 任务 `OPT-68AB25927D` 得原目标 0.05，`OPT-FA00593F76` 得最大值 6.95，两者均由 SCIP 返回 `optimal`。 |
| 普通整数 | 最小化 `(x−1.3)²`，x∈{0,1,2,3}，任务 `OPT-630EA520DC` 得 x=1、原目标 0.09000000000000002，整数偏差为 0。 |
| 负例 | 绑定参数后曲率反转被拒绝，负上限得到 `INFEASIBLE`，显式选 HiGHS 被拒绝。二次约束在公式编译处返回错误。把普通整数误标为连续 QP，任务 `OPT-F38325D6A6` 返回 `PROBLEM_TYPE_MISMATCH`，实际类型为 MIQP。 |
| 缺少可选依赖 | HiGHS 独立环境中的 MIQP 试算返回 `SOLVER_UNAVAILABLE`，携带安装提示、空推荐值及空目标值。 |
| 限时有解与无解 | 可控测试给真实 SCIP 设零搜索时间。有预置可行方案时为 `feasible / timelimit`，原目标为 1.69。无方案时为 `TIMEOUT / timelimit`，原目标为空。两种情况下均验证了未知界和 gap 为 `null`。 |

[建模](miqp/01-model.png) · [试算](miqp/02-trial.png) · [已发布模型](miqp/03-published.png) · [正式结果](miqp/04-result.png)

[页面回执与发布内容哈希](miqp/ui.json) · [变量域和逐约束回算](miqp/result-evidence.json) · [正反 API 回执](miqp/api.json) · [缺少 SCIP 的 API 回执](miqp/missing-scip.json) · [限时与组件建模测试](regression/miqp-limits-and-components.txt)

## 同一机组组合的原成本

Apple M4，10 核、24 GiB，macOS 26.6.2 ARM64，Python 3.12.14，Pyomo 6.10.1，HiGHS 1.15.1，PySCIPOpt 6.3.0 / SCIP 10.0.2。两台机组、四个一小时时段，负荷为 42、64、78、54，备用比例 15%。共用原机组组合构建器、初始状态、爬坡和启停约束。每次限时 10 秒、单线程、目标 gap 为 0。

| 求解方式 | 结果 | 求解器目标 | 用原二次式复算的成本 | 原生 gap | 含适配器的墙钟耗时 |
|---|---|---:|---:|---:|---:|
| 每台机组四段 `segment_binary`，HiGHS MILP | optimal | 2660.584375 | 2641.28875 | 0 | 0.02229 秒 |
| 原生整数二次目标，SCIP MIQP | optimal | 2630.97999994 | 2630.97999994 | 0 | 0.02586 秒 |

在这个算例中，按同一原式核算，MIQP 方案比四段 MILP 方案少 10.30875。MIQP 最大约束偏差约 1.04×10⁻⁹，最大整数偏差为 0。单算例计时只对应本机这一次运行。现有机组组合模板继续使用原有路由。[完整输入、启停与出力、原目标和计时](miqp/commitment.json) · [对比脚本](../../../scripts/compare_quadratic_commitment.py)

## 环境与回归

| 环境 | 已执行的检查 |
|---|---|
| macOS ARM64，一期 | 仓库依赖下界 Pyomo 6.10.0 / highspy 1.8.0 和常用组合 6.10.1 / 1.15.1 均实际求解交叉项 QP。默认后端套件 791 通过、5 跳过。前端单测 610 通过。 |
| macOS ARM64，二期仅 HiGHS | 默认后端套件 792 通过、10 跳过。其中 5 项需要 SCIP，5 项需要 Ipopt。 |
| macOS ARM64，二期安装 SCIP | 默认后端套件 797 通过、5 个需要 Ipopt 的用例跳过。前端类型检查和生产构建通过，96 个文件的 610 个前端单测、56 个模拟浏览器用例及 3 个连接真实服务的既有浏览器回归通过。 |
| Linux ARM64 容器 | 一期 29 项通过。二期实装 PySCIPOpt 6.3.0 / SCIP 10.0.2，35 项通过，含真实 Ipopt 3.14.20、PWL、线程切换和两种限时状态。另起 FastAPI 进程完成 QP、MIQP 和既有任务的 HTTP 正反用例。 |
| Windows 打包 | **未验证。** 已添加 Windows CI 的解包、安装和求解步骤，本次无 Windows 执行环境。托管 CI 未触发。 |

两期分别通过真实任务 API 重跑经济调度，依次使用默认、1、2、默认线程，四次最优目标均为 160300。既有日前机组组合仍走 HiGHS MILP，目标 161100，整数偏差及原约束残差为 0。二期两种 macOS 依赖环境的后端全量输出对应 `dabc52a` 的应用代码，其后至交付 SHA 只有浏览器断言定位器发生变化。新建模型、试算、发布、正式运行和正反 API 回执对应上表的完整交付 SHA。

[一期既有任务](qp/existing.json) · [二期既有任务](miqp/existing.json) · [依赖下界实测](qp/minimum-dependencies.json) · [回归日志](regression/) · [Linux 服务与 wheel 实测](linux/README.md)

## 自行复验

在独立目录检出相应阶段的 SHA。使用 Python 3.12 和 Node 22 或项目已验证的 Node 环境。下列命令在创建的新虚拟环境里运行。二期启用整数二次求解时安装可选依赖。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
# 二期启用 SCIP 时运行
python -m pip install -r requirements-scip.txt
npm ci --prefix frontend
npm --prefix frontend run build
(cd frontend && npx playwright install chromium)
mkdir -p artifacts/recheck
OPTIFORGE_RUNTIME_STORE="$PWD/artifacts/recheck/runtime.json" \
RUNTIME_STORE_PATH="$PWD/artifacts/recheck/runtime.json" \
python -m uvicorn app.main:app --host 127.0.0.1 --port 18371
```

在第二个终端激活同一虚拟环境。以下命令针对二期 SHA，一期单独检出时运行前两条即可。浏览器脚本从空白创建新模型，每次复验会产生新的模型号和任务号。

```sh
node scripts/verify_quadratic_ui.cjs
python scripts/verify_quadratic_api.py --url http://127.0.0.1:18371 --output artifacts/recheck/qp-api.json
OPTIFORGE_EVIDENCE_DIR=artifacts/recheck/miqp node scripts/verify_quadratic_ui.cjs miqp
python scripts/verify_quadratic_api.py --phase miqp --url http://127.0.0.1:18371 --output artifacts/recheck/miqp-api.json
python -m scripts.compare_quadratic_commitment --output artifacts/recheck/commitment.json
```

支持范围为线性约束和方向相容的二次目标。曲率检查上限为 1024 个实际出现在二次项中的变量，按方向归一化 Hessian，使用绝对容差 10⁻¹⁰ 及舍入误差预算。超限、非有限数或无法确认半正定时返回错误。整数变量始终保留其域。一般 MINLP 继续保留诊断，已有连续 NLP 由 Ipopt 处理。
