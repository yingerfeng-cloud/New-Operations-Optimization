from typing import Any


INTEGER_DOMAINS = {"binary", "bool", "boolean", "integer", "integers", "int", "nonnegativeintegers", "positiveintegers", "nonpositiveintegers", "negativeintegers"}


def variable_type(variable: dict[str, Any]) -> str:
    value = variable.get("variableType") or variable.get("variable_type") or variable.get("domain") or variable.get("type") or "continuous"
    return str(value).replace("_", "").strip().lower()


def is_integer_variable(variable: dict[str, Any]) -> bool:
    return variable_type(variable) in INTEGER_DOMAINS
