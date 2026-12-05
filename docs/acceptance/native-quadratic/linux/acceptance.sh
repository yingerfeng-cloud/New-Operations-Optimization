#!/usr/bin/env bash
set -euo pipefail
export PATH=/opt/conda/bin:$PATH
mkdir -p /tmp/optiforge-check
cd /tmp/optiforge-check
tar xf /snapshot.tar
unset OPTIFORGE_RUNTIME_STORE RUNTIME_STORE_PATH OPTIFORGE_DATA_DIR
python -c "import platform,pyomo,highspy; print(platform.platform(), platform.python_version(), pyomo.__version__, highspy.Highs().version())"
ipopt -v

start_api() {
  export OPTIFORGE_RUNTIME_STORE="/tmp/optiforge-check/$1/runtime.json"
  export RUNTIME_STORE_PATH="$OPTIFORGE_RUNTIME_STORE"
  mkdir -p "$(dirname "$OPTIFORGE_RUNTIME_STORE")"
  python -m uvicorn app.main:app --host 127.0.0.1 --port 18379 >"/tmp/$1-uvicorn.log" 2>&1 &
  api_pid=$!
  python - <<'PY'
import time, urllib.request
for _ in range(150):
    try:
        urllib.request.urlopen("http://127.0.0.1:18379/health", timeout=2).read()
        break
    except OSError:
        time.sleep(.2)
else:
    raise RuntimeError("Local API did not start")
PY
}
stop_api() {
  kill -TERM "$api_pid"
  wait "$api_pid" || test "$?" -eq 143
  unset OPTIFORGE_RUNTIME_STORE RUNTIME_STORE_PATH
}
verify_api() {
  python scripts/verify_quadratic_api.py --url http://127.0.0.1:18379 --phase "$1" --output "/evidence/$2.json"
}

python -c "from importlib.util import find_spec; assert find_spec('pyscipopt') is None"
start_api highs-only
verify_api missing-scip missing-scip
stop_api

python -m pip --disable-pip-version-check install --no-deps --no-index --find-links /wheels --target /tmp/scip -r requirements-scip.txt
export PYTHONPATH=/tmp/scip
python -c "import pyscipopt; from app.solvers.scip_adapter import scip_version; print('PySCIPOpt', pyscipopt.__version__, 'SCIP', scip_version()); assert scip_version()"
python -m pytest -n0 -q -rs tests/test_native_miqp.py tests/test_native_quadratic.py tests/test_highs_thread_switch.py tests/test_nlp_adapter.py tests/test_nonlinear_hydro_power_demo.py tests/test_review_math_contracts.py
start_api with-scip
verify_api qp qp
verify_api miqp miqp
verify_api existing existing
stop_api
