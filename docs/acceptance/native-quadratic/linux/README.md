# Linux ARM64 实装与求解

在 Apple M4 上的本地 Linux ARM64 容器中执行。容器底座为项目已有镜像 `optiforge-acceptance-20261202:512f2c3a71`，镜像 ID 为 `sha256:1800642de5e70f3b1c53cc9904f951ad6db1f1a5fc973526f80e1a64c9981a25`。内核为 Linux 7.0.14-linuxkit，glibc 2.41，Python 3.12.16，Pyomo 6.11.0，HiGHS 1.16.0，Ipopt 3.14.20。

一期容器从提交 `a4c0fb6f60cdf18a54688f6ffeeeed6e728491b8` 的 Git 归档解包，执行原生 QP、线程切换、Ipopt 非线性水电示例及 PWL 合同测试，29 项全部通过。[一期日志](../regression/qp-linux.txt)

二期容器从提交 `5f49ed20071adfefaa532b38fd24fedaf14273fb` 的 Git 归档解包。宿主机通过 `git get-tar-commit-id` 核对源文件提交。归档内没有 .git，服务如实将运行时提交字段记为 `unknown`。先在初始环境启动 FastAPI，提交 MIQP 试算，收到安装提示。随后结束该进程，在同一个离线容器里安装从 PyPI 下载的 `pyscipopt-6.3.0-cp312-cp312-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl`。wheel 的 SHA-256 为 `470b449d6fe0e1746a86789d17ce2df9a3357136a0522ea6c214c1b19b4c29a4`。

安装后加载到 SCIP 10.0.2，35 项测试全部通过。重新启动 FastAPI 后，以普通 HTTP 客户端完成 7 条 QP 接口检查、8 条 MIQP 与拒绝边界检查，以及 5 条既有任务回归。普通整数目标为 0.09，混合最小化为 0.05，凹最大化为 6.95。既有经济调度四次得到 160300，日前机组组合得到 161100。[执行日志](execution.txt) · [QP API](qp.json) · [MIQP API](miqp.json) · [缺少 SCIP](missing-scip.json) · [既有任务](existing.json)

可复用 [容器内执行脚本](acceptance.sh)。把相应提交的 `git archive` 产物只读挂载为 `/snapshot.tar`，将 wheel 目录只读挂载为 `/wheels`，提供可写的 `/evidence` 目录，在底座容器内用 Bash 执行脚本。记录覆盖此 Linux ARM64 环境，Windows 安装与执行未验证。
