from __future__ import annotations

import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]

REQUIRED_UNIT_COVERAGE = {
    "workspace modes": ["ModelWorkspaceMode.test.ts", "ModelCreationPage.test.tsx"],
    "routing": ["ModelCenterPage.test.tsx"],
    "runtime parameters": ["Step4RuntimeParams.test.tsx", "TaskCreateContracts.test.ts"],
    "scenario safety": ["ScenarioLibraryPage.test.tsx"],
    "problem type": ["ModelBuildSummaryBar.test.tsx", "modelCreationStore.test.ts"],
    "runtime workspace": ["RuntimeWorkspaceComponents.test.tsx", "RuntimeParameterHistory.test.ts", "RuntimeParameterGroups.test.ts"],
    "model interaction": ["FocusEditor.test.tsx", "ModelFocusLifecycle.test.tsx", "ModelNavigationCommand.test.ts"],
}

REQUIRED_BACKEND_COVERAGE = {
    "incremental binding and rank contracts": ["test_iteration_component_bindings.py", "test_iteration_parameter_rank.py", "test_iteration_provenance_comparison.py", "test_review_20261020_rules.py", "test_review_20261020_recovery.py", "test_review_math_contracts.py", "test_review_execution_contracts.py"],
    "persistence and active version resolver": ["test_runtime_persistence_and_active_versions.py"],
    "horizon": ["test_model_time_dimension_contract.py", "test_runtime_horizon_policy.py"],
    "dimension contracts": ["test_model_dimension_normalization.py", "test_model_set_reference_validation.py"],
    "hydro": ["test_hydro_p0_closure.py", "test_cascade_hydro_dispatch_v1.py", "test_component_based_hydro_model.py"],
    "PWL": ["test_hydro_pwl2d_performance.py", "test_piecewise_2d_function_assets.py", "test_piecewise_curve_components.py"],
}

REQUIRED_E2E_COVERAGE = {
    "workspace flow": ["model_creation_workbench_flow.spec.ts", "scenario_to_model_creation.spec.ts"],
    "mock production": ["p1-business-experience.spec.ts", "p2-production-quality.spec.ts"],
    "responsive": ["responsive-shell.spec.ts"],
    "real backend": ["real_backend_smoke.spec.ts", "real_production_gate.spec.ts", "formula_real_backend_gate.spec.ts", "formula_ui_real_solver_closure.spec.ts"],
}

REAL_E2E_SPECS = {
    "fixed_market_time.spec.ts",
    "native_template_publish.spec.ts",
    "real_backend_smoke.spec.ts",
    "real_production_gate.spec.ts",
    "formula_real_backend_gate.spec.ts",
    "formula_ui_real_solver_closure.spec.ts",
}

REQUIRED_DELIVERY_FILES = [
    ".github/workflows/ci.yml",
    ".github/workflows/e2e-real.yml",
    ".github/workflows/nightly-stability.yml",
    "package.ps1",
    "start.sh",
    "stop.sh",
    "server.py",
    "frontend/package.json",
    "frontend/src/main.tsx",
    "docs/visual-acceptance/porcelain-final-2026-10-25/README.md",
]


def require_files(base: Path, groups: dict[str, list[str]], failures: list[str]) -> None:
    for label, names in groups.items():
        missing = [name for name in names if not (base / name).is_file()]
        if missing:
            failures.append(f"{label} missing: {', '.join(missing)}")


def require_snippets(path: Path, snippets: list[str], failures: list[str]) -> None:
    if not path.is_file():
        failures.append(f"missing file: {path.relative_to(ROOT)}")
        return
    text = path.read_text(encoding="utf-8")
    missing = [snippet for snippet in snippets if snippet not in text]
    if missing:
        failures.append(f"{path.relative_to(ROOT)} missing contracts: {', '.join(missing)}")


def main() -> int:
    failures: list[str] = []
    unit_dir = ROOT / "frontend" / "src" / "tests" / "unit"
    e2e_dir = ROOT / "frontend" / "src" / "tests" / "e2e"
    backend_dir = ROOT / "tests"

    unit_files = sorted([*unit_dir.glob("*.test.ts"), *unit_dir.glob("*.test.tsx")])
    e2e_files = sorted(e2e_dir.glob("*.spec.ts"))
    backend_files = sorted(backend_dir.glob("test_*.py"))
    dedicated_live_specs = {
        spec.name for spec in e2e_files
        if spec.name.startswith('cloud_review_')
        or spec.name in {'review_incremental.spec.ts', 'review_recovery.spec.ts'}
    }
    visual_dir = ROOT / "docs" / "visual-acceptance" / "porcelain-final-2026-10-25"
    if not unit_files or not e2e_files or not backend_files:
        failures.append("one or more test suites are empty")

    require_files(unit_dir, REQUIRED_UNIT_COVERAGE, failures)
    require_files(e2e_dir, REQUIRED_E2E_COVERAGE, failures)
    require_files(backend_dir, REQUIRED_BACKEND_COVERAGE, failures)

    missing_delivery = [name for name in REQUIRED_DELIVERY_FILES if not (ROOT / name).is_file()]
    if missing_delivery:
        failures.append(f"delivery files missing: {', '.join(missing_delivery)}")

    required_visuals = {
        "template-dialog-official.png", "real-solve-success.png", "real-result-report.png",
        "service-debug-success.png", "task-runtime-1626.png",
        *{f"formula-dialog-{width}.png" for width in (1280, 1626)},
        *{f"{page}-{width}.png" for page in (
            "home", "scenarios", "models", "model-create", "tasks", "results",
            "components", "functions", "services", "skills", "runtime", "settings", "agents",
        ) for width in (1280, 1626)},
    }
    missing_visuals = sorted(name for name in required_visuals if not (visual_dir / name).is_file())
    if missing_visuals:
        failures.append(f"visual evidence missing: {', '.join(missing_visuals)}")

    package_json = json.loads((ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    scripts = package_json.get("scripts", {})
    for name in ["typecheck", "build", "test:unit", "test:e2e:mock", "test:e2e:real"]:
        if name not in scripts:
            failures.append(f"frontend package script missing: {name}")
    if "src/tests/unit" not in scripts.get("test:unit", ""):
        failures.append("test:unit must execute the complete unit-test directory")

    for spec in e2e_files:
        tagged_real = "@real" in spec.read_text(encoding="utf-8")
        if spec.name in REAL_E2E_SPECS and not tagged_real:
            failures.append(f"real E2E spec is missing @real classification: {spec.name}")
        if spec.name not in REAL_E2E_SPECS | dedicated_live_specs and tagged_real:
            failures.append(f"mock E2E spec unexpectedly contains @real: {spec.name}")
    require_snippets(ROOT / "frontend" / "playwright.frontend-mock.config.ts", ["grepInvert: /@real/"], failures)
    require_snippets(ROOT / "frontend" / "playwright.real-backend.config.ts", ["grep: /@real/"], failures)
    require_snippets(ROOT / "frontend" / "playwright.frontend-mock.config.ts",
                     ['**/cloud_review_*.spec.ts', '**/review_incremental.spec.ts', '**/review_recovery.spec.ts'], failures)
    require_snippets(ROOT / "frontend" / "playwright.cloud-review.config.ts", ["cloud_review_*.spec.ts"], failures)
    require_snippets(ROOT / "frontend" / "playwright.review.config.ts", ['review_incremental.spec.ts', 'review_recovery.spec.ts'], failures)
    require_snippets(ROOT / "tests" / "test_reverification_component_lifecycle.py", [
        "test_rv01_component_apply_then_ordinary_version_survives_repeated_stale_saves",
        "test_rv01_real_formal_switch_still_rejects_stale_candidate_after_editor_save",
        "test_rv02_revoked_model_can_select_safe_revision_test_and_publish",
        "test_rv02_retained_indirect_revocation_and_incomplete_replacement_cannot_run",
        "test_rv02_repair_inspection_does_not_accept_corrupt_or_client_owned_history",
    ], failures)
    require_snippets(ROOT / "frontend" / "src" / "tests" / "e2e" / "cloud_review_iteration.spec.ts",
                     ["RV-01 merge blocker", "iteration RV-02:", "max_constraint_violation"], failures)

    require_snippets(
        ROOT / ".github" / "workflows" / "ci.yml",
        ["npm run typecheck", "npm run build", "npm run test:unit", "run: python -m pytest -q\n", "cloud_review_iteration.spec.ts", "Iteration API Solver Browser", "audit_frontend_dependencies.mjs", "npm run test:e2e:mock", "package.ps1", "cancel-in-progress: true"],
        failures,
    )
    require_snippets(
        ROOT / ".github" / "workflows" / "nightly-stability.yml",
        ["schedule:", "workflow_dispatch:", "for run in 1 2 3", "python -m pytest -q -m slow", "npm run test:e2e:real", "cancel-in-progress: true"],
        failures,
    )
    require_snippets(
        ROOT / ".github" / "workflows" / "e2e-real.yml",
        ["npm run test:e2e:real", "verify_e2e_environment.py"],
        failures,
    )
    require_snippets(
        ROOT / "package.ps1",
        [".github", "RequiredPackageItems", "LauncherScripts", "PACKAGE_SELF_CHECK_OK"],
        failures,
    )

    frontend_test_text = "\n".join(path.read_text(encoding="utf-8") for path in [*unit_files, *e2e_files])
    forbidden = re.findall(r"\.(?:only|skip)\s*\(", frontend_test_text)
    if forbidden:
        failures.append("frontend tests contain .only() or .skip()")

    if failures:
        print("TEST_MATRIX_FAILED")
        for failure in failures:
            print(f"- {failure}")
        return 1

    print("TEST_MATRIX_OK")
    print(f"- complete frontend unit suite: {len(unit_files)} files")
    print(f"- classified E2E inventory: {len(e2e_files) - len(REAL_E2E_SPECS) - len(dedicated_live_specs)} mock / {len(REAL_E2E_SPECS)} controlled real / {len(dedicated_live_specs)} dedicated live specs")
    print(f"- complete backend pytest inventory: {len(backend_files)} files")
    print(f"- visual evidence: {len(list(visual_dir.glob('*.png')))} screenshots + README")
    print("- covered gates: runtime workspace, model interaction, persistence, horizon, hydro, PWL, Mock/Real E2E, CI, packaging")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
