FROM ghcr.io/mamba-org/micromamba:2.8.1@sha256:fb18405d6004af757a38ec498a078240b4fd5549146990a484c28bb7e78aace4 AS base

WORKDIR /app

RUN micromamba config set download_threads 1 \
    && micromamba config set remote_connect_timeout_secs 60 \
    && micromamba config set remote_max_retries 10 \
    && micromamba config set remote_backoff_factor 2

FROM base AS frontend-build

RUN micromamba install -y -n base -c conda-forge nodejs=22 \
    && micromamba clean -a -y

COPY --chown=$MAMBA_USER:$MAMBA_USER frontend/package.json frontend/package-lock.json /app/frontend/
RUN micromamba run -n base npm ci --prefix /app/frontend --no-audit --no-fund

COPY --chown=$MAMBA_USER:$MAMBA_USER frontend/ /app/frontend/
COPY --chown=$MAMBA_USER:$MAMBA_USER tests/fixtures/ /app/tests/fixtures/
RUN micromamba run -n base npm run build --prefix /app/frontend

FROM base AS runtime

COPY --chown=$MAMBA_USER:$MAMBA_USER requirements.txt requirements-scip.txt /app/

RUN micromamba install -y -n base -c conda-forge \
    python=3.12 \
    ipopt \
    pyomo \
    highspy \
    fastapi \
    uvicorn \
    httpx \
    pytest \
    && micromamba clean -a -y

RUN micromamba run -n base python -m pip install --no-cache-dir -r /app/requirements.txt

ARG INSTALL_SCIP=false
RUN if [ "$INSTALL_SCIP" = true ]; then micromamba run -n base python -m pip install --no-cache-dir -r /app/requirements-scip.txt; fi

COPY --chown=$MAMBA_USER:$MAMBA_USER app/ /app/app/
COPY --chown=$MAMBA_USER:$MAMBA_USER agent_skills/ /app/agent_skills/
COPY --chown=$MAMBA_USER:$MAMBA_USER explanation_profiles/ /app/explanation_profiles/
COPY --chown=$MAMBA_USER:$MAMBA_USER config/ /app/config/
COPY --chown=$MAMBA_USER:$MAMBA_USER data/examples/ /app/examples/
COPY --chown=$MAMBA_USER:$MAMBA_USER scripts/ /app/scripts/
COPY --chown=$MAMBA_USER:$MAMBA_USER tests/ /app/tests/
COPY --chown=$MAMBA_USER:$MAMBA_USER docs/ /app/docs/
COPY --chown=$MAMBA_USER:$MAMBA_USER README.md OPERATION_MANUAL.md PRD.md pytest.ini server.py solver_adapter.py /app/
COPY --chown=$MAMBA_USER:$MAMBA_USER frontend/package.json frontend/package-lock.json /app/frontend/
COPY --from=frontend-build --chown=$MAMBA_USER:$MAMBA_USER /app/frontend/dist/ /app/frontend/dist/

USER root
RUN mkdir -p /app/data /app/reports \
    && chown -R $MAMBA_USER:$MAMBA_USER /app/data /app/reports
USER $MAMBA_USER

ENV OPTIFORGE_DATA_DIR=/app/data \
    OPTIFORGE_RUNTIME_STORE=/app/data/runtime_store.json \
    RUNTIME_STORE_PATH=/app/data/runtime_store.json \
    OPTIFORGE_AGENT_SKILLS_DIR=/app/data/agent_skills \
    PATH=/opt/conda/bin:$PATH \
    OPTIFORGE_SOLVER_MODE=docker \
    SERVICE_MODE=combined \
    OPTIMIZATION_PLATFORM_BASE_URL=http://127.0.0.1:8000 \
    AGENT_PLATFORM_ACCESS_MODE=in_process \
    AGENT_ALLOW_IN_PROCESS_PLATFORM_FALLBACK=false \
    PYTHONUNBUFFERED=1

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=45s --retries=5 \
    CMD ["/opt/conda/bin/python", "/app/scripts/docker_healthcheck.py"]

CMD ["bash", "/app/scripts/docker_start.sh"]
