# 原生二次目标与求解器

| 问题 | 求解入口 | 支持范围 |
|---|---|---|
| LP / MILP | HiGHS · Pyomo appsi_highs | 线性目标、线性约束 |
| QP | HiGHS · Pyomo highs | 连续变量，凸最小化或凹最大化，线性约束 |
| 连续 NLP | Ipopt | 原有非线性路径，依赖原生程序，结果可能为局部最优 |
| MIQP | SCIP · PySCIPOpt（可选） | 二次目标，连续、普通整数和 0/1 变量，线性约束 |
| 生产 MINLP | 未开放 | 诊断保留实际类型 |
| PWL / McCormick | 显式转换 | 保留现有模板和分段、松弛的语义 |

在通用建模入口新建业务变量，在数学展开中填写平方、交叉项、线性项和常数。例如最小化
`(power + reserve - 4)**2 + (reserve - 1)**2`，约束 `power + reserve <= 4`。
依次编译公式与模型、保存、测试运行、发布，再到求解任务提交正式运行。
结果中的 `solution_evidence` 给出原目标、变量和每行约束残差。

安装 `python -m pip install -r requirements.txt`。macOS ARM64、Python 3.12 上，
仓库依赖下界 Pyomo 6.10.0 / highspy 1.8.0 和常用组合 6.10.1 / 1.15.1 都通过带交叉项的 QP。
`GET /api/solvers/status` 的 `highs.qp_available` 来自真实 QP 探测。两个 HiGHS 接口共用求解锁，每次求解前都重置原生线程调度器。

每次求解都在参数绑定后构造标准二次表示。对 `a*x²`，Hessian 对角线增加 `2a`，对 `b*x*y`，两个对称位置各增加 `b`。
最大化先反号。限 1024 个出现在二次项中的变量。非有限系数、负对角、特征值计算失败，或最小特征值减去数值误差预算低于 −1e−10 均拒绝。
误差预算为机器精度乘以二次变量数及矩阵无穷范数。不能通过曲率校验的模型返回 `QUADRATIC_MODEL_INVALID`。
非线性约束继续按原 NLP / MINLP 边界处理。

## 整数二次模型

在基础依赖上执行 `python -m pip install -r requirements-scip.txt`，重启后查看
`GET /api/solvers/status` 的 `scip.available` 和版本。Docker 构建可传 `--build-arg INSTALL_SCIP=true`。
校验发布页识别出 MIQP 后可点击“使用 SCIP”。普通整数和二进制变量原样进入 SCIP。
最小化引入连续变量 t 和 t ≥ f(x)，最大化使用 t ≤ f(x)。结果只列出原变量，并用原 Pyomo 表达式复算目标、线性约束、原变量边界和整数偏差。复核残差上限为 1e−6。

任务 `SUCCESS` 表示保存了可用解。请查看 `solver_status`、`termination_condition`、
`best_bound` 和 `mip_gap`。SCIP 返回 optimal 表示在数值容差内最优，gaplimit 或限时有解表示有可行解、未证明最优。
有界和间隙时报告 SCIP 对等价模型返回的原生数值；不可得时为 null。
限时无解记为 TIMEOUT。MIQP 的试算、正式任务和模型服务在线调试都可以填写“目标相对间隙（mip_gap）”。留空使用默认值 0.001（0.1%），填 0 时 SCIP 会继续尝试证明最优。试算结果会显示最优性、最优界、实际 gap 和停止原因。该设置随单次运行提交。

调用 API 时，可向 `POST /api/tasks` 提交 `{"model_id":"…","mip_gap":0}`，或向 `POST /api/models/{id}/invoke` 提交 `{"options":{"mode":"sync","mip_gap":0}}`。时间等其他停止条件仍然生效。

两个入口使用相同的求解配置。`/invoke` 也接受任务接口的顶层求解字段。两处同时提供时，`options` 中的同名字段优先，`solver_config` 按键合并，其中的具体设置优先于标量选项。可从结果的 `execution_environment.identity.effective_settings["limits/gap"]` 核对实际配置，从 `mip_gap` 和 `termination_condition` 核对最终间隙和停止原因。
可选依赖版本固定为 PySCIPOpt 6.3.0。[两期页面、API、平台及机组组合实测记录](acceptance/native-quadratic/README.md)

## 重跑

用已构建前端的独立本地实例复验。浏览器脚本从空白模型录入，截图和结果写入 `artifacts/qp-ui`。

```sh
npm ci --prefix frontend
npm --prefix frontend run build
python -m uvicorn app.main:app --host 127.0.0.1 --port 18371
# 在另一终端执行
node scripts/verify_quadratic_ui.cjs
python scripts/verify_quadratic_api.py --url http://127.0.0.1:18371 --output artifacts/qp-ui/api.json
OPTIFORGE_EVIDENCE_DIR=artifacts/miqp-ui node scripts/verify_quadratic_ui.cjs miqp
python scripts/verify_quadratic_api.py --url http://127.0.0.1:18371 --phase miqp --output artifacts/miqp-ui/api.json
python -m scripts.compare_quadratic_commitment --output artifacts/miqp-ui/commitment.json
```
