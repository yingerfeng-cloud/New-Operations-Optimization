from __future__ import annotations

from typing import Any

from app.builders.component_model_builder import ComponentModelBuilder
from app.builders.generic_linear_builder import GenericLinearBuilder
from app.builders.nonlinear_hydro_power_builder import NonlinearHydroPowerDemoBuilder
from app.builders.power_template_builder import PowerTemplateBuilder
from app.builders.unit_commitment_builder import build_unit_commitment_model


def build_native_template(model_code: str | None, template: dict, parameters: dict) -> tuple[Any, dict] | None:
    if model_code == "nonlinear_hydro_power_demo":
        return NonlinearHydroPowerDemoBuilder().build(template, parameters)
    if model_code == "unit_commitment_day_ahead":
        return build_unit_commitment_model(parameters)
    if model_code in {"economic_dispatch", "storage_dispatch", "renewable_storage_dispatch", "chp_dispatch"}:
        return PowerTemplateBuilder().build(model_code, parameters)
    return None


class PyomoModelBuilder:
    def build(self, model_template: dict[str, Any], runtime_parameters: dict[str, Any]) -> tuple[Any, dict[str, Any]]:
        model_code = model_template.get("model_code") or model_template.get("code") or runtime_parameters.get("model_code")
        build_mode = (
            model_template.get("build_mode")
            or runtime_parameters.get("build_mode")
            or model_template.get("semantic_spec", {}).get("build_mode")
        )
        if build_mode in {None, "template_based", "domain_builder"} and model_template.get("template_code"):
            model_code = model_template["template_code"]
        # An explicit mode owns execution. A clone may retain its template code
        # for provenance, which must never override the user's compiled formulas.
        if build_mode == "generic_linear":
            spec = runtime_parameters.get("generic_spec") or model_template.get("generic_spec")
            if not spec:
                raise RuntimeError("generic_linear model is missing its compiled generic_spec")
            return GenericLinearBuilder().build(spec)
        if build_mode == "component_based" and model_code != "nonlinear_hydro_power_demo":
            component_spec = model_template.get("component_spec") or runtime_parameters.get("component_spec") or model_template
            return ComponentModelBuilder().build(component_spec, runtime_parameters)
        native = build_native_template(model_code, model_template, runtime_parameters)
        if native is not None:
            return native
        if runtime_parameters.get("generic_spec"):
            return GenericLinearBuilder().build(runtime_parameters["generic_spec"])
        raise RuntimeError(f"Unsupported model template for Pyomo build: {model_code}")
