# Deployment

## Native

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Native defaults:

- API: `http://localhost:8000`
- data: `data/`
- runtime store: `data/runtime_store.json`

Optional environment variables:

```bash
OPTIFORGE_DATA_DIR=data
OPTIFORGE_RUNTIME_STORE=data/runtime_store.json
RUNTIME_STORE_PATH=data/runtime_store.json
OPTIFORGE_SOLVER_MODE=native
```

Check solver availability:

```bash
python scripts/check_nlp_solver.py || true
```

## 模型服务与真实 API 验证

Agent、参数提取、结果解释和设置页的连接测试默认使用 OpenAI 官方 API。默认模型为 `gpt-4.1-mini`，可用 `OPENAI_MODEL` 指定账户支持的其他模型。把 `OPENAI_API_KEY` 注入服务进程或 Docker Compose 的运行环境后，服务自动启用官方连接。`LLM_ENABLED=false` 可用于离线求解。旧版默认的方舟设置在新版本启动时切换为 OpenAI，原方舟密钥只用于显式选择的方舟连接。

在项目根目录运行 `python scripts/check_openai.py` 可用一条合成请求检验官方模型是否实际发出工具调用。失败返回非零退出码。CI 使用仓库配置的同名 Actions secret，缺少密钥时在运行摘要中标记此次外部测试未验证。回环服务与单元测试继续覆盖超时、断网和拒绝授权的情况。

## Docker Compose

Docker Compose is the standard delivery environment for real NLP acceptance:

```bash
docker compose build
docker compose up -d
docker compose exec backend python scripts/check_nlp_solver.py
docker compose exec backend bash scripts/run_nlp_tests.sh
```

Docker defaults:

- API: `http://localhost:18000`
- container API port: `8000`
- host data directory: `docker-data/`
- container data directory: `/app/data`
- generated Agent Skill packages: `docker-data/agent_skills/`

Docker seeds the built-in Agent Skill packages into the persistent data directory on first start. Newly generated packages and their enabled/disabled state therefore survive container recreation without overwriting existing local packages. Docker uses the same `app/`, `frontend/`, and `tests/` code paths. It does not introduce a second backend or a separate Ipopt service.

The Dockerfile uses separate frontend build and runtime stages. Node.js 22 and
the npm dependencies are installed only in `frontend-build`; the final image
receives the compiled `frontend/dist` assets and the package manifests for
dependency inspection. It contains no Node.js, npm, frontend source tree, or
`node_modules`. Python, HiGHS, Ipopt, and the existing backend acceptance scripts
and tests remain available in the runtime image.

The build context excludes all `frontend/playwright-report-*` variants, exported
documents under `docs/exports/`, local agent configuration, caches, and runtime
data. Updating application code or the dependency manifests requires rebuilding
the image; clearing local caches does not require changing the Dockerfile.

## Acceptance Commands

Native ordinary environment:

```bash
python -m compileall -q app tests
python scripts/check_nlp_solver.py || true
python -m pytest tests/test_nlp_environment.py tests/test_nlp_adapter.py tests/test_nonlinear_hydro_power_demo.py -q -s
python -m pytest tests/test_solver_status.py -q -s
```

Docker NLP environment:

```bash
docker compose exec backend python scripts/check_nlp_solver.py
docker compose exec backend bash scripts/run_nlp_tests.sh
```

Full checks:

```bash
python -m pytest -q
cd frontend
npm ci
npm run typecheck
npm run build
npm run test:unit
```

## Common Issues

- `ipopt_path: None`: install Ipopt and ensure the executable is on `PATH`, or use Docker Compose.
- `pyomo_ipopt_available: false`: Pyomo cannot invoke the executable; check PATH and executable permissions.
- NLP publish blocked: install Ipopt or linearize the nonlinear expression.
- MINLP blocked: remove integer variables from the nonlinear model or use McCormick/PWL linearization.
