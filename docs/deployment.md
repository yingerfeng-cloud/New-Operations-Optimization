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
