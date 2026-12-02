#!/usr/bin/env bash
set -euo pipefail
solver_env="${RUNNER_TEMP:?}/optiforge-ipopt"
solver_bin="${RUNNER_TEMP}/optiforge-solver-bin"
"${CONDA:?}/bin/conda" create --yes --prefix "$solver_env" --override-channels -c conda-forge 'ipopt=3.14.20'
mkdir -p "$solver_bin"
ln -s "$solver_env/bin/ipopt" "$solver_bin/ipopt"
"$solver_bin/ipopt" -v
echo "$solver_bin" >> "$GITHUB_PATH"
echo 'REQUIRE_IPOPT=1' >> "$GITHUB_ENV"
